use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
use aes::Aes256;
use aes_gcm_siv::aead::{Aead, KeyInit};
use aes_gcm_siv::{Aes256GcmSiv, Nonce};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use ring::{
    pbkdf2,
    rand::{SecureRandom, SystemRandom},
};
use sha2::{Digest as _, Sha256};
use std::{
    num::NonZeroU32,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};
use zeroize::Zeroizing;

pub const RECOVERY_REQUIRED_MESSAGE: &str =
    "Encryption key recovery is required. Restart Track3 before making further changes.";

const ENT_V2_PREFIX: &str = "!ent:v2:";
const ENT_V3_PREFIX: &str = "!ent:v3:";
const ENT_V4_PREFIX: &str = "!ent:v4:";
const SALT_LEN: usize = 16;
const EXPORT_KDF_ITERATIONS: u32 = 600_000;
const LEGACY_IV_LEN: usize = 16;
const NONCE_LEN: usize = 12;

type LegacyAes256CbcDec = cbc::Decryptor<Aes256>;

#[derive(Clone, Copy)]
enum SaltedVersion {
    ExportV3,
    LocalV4,
}

impl SaltedVersion {
    fn prefix(self) -> &'static str {
        match self {
            Self::ExportV3 => ENT_V3_PREFIX,
            Self::LocalV4 => ENT_V4_PREFIX,
        }
    }

    fn key(self, passphrase: &str, salt: &[u8]) -> Result<[u8; 32], Box<dyn std::error::Error>> {
        let mut key = [0u8; 32];
        match self {
            Self::ExportV3 => pbkdf2::derive(
                pbkdf2::PBKDF2_HMAC_SHA256,
                NonZeroU32::new(EXPORT_KDF_ITERATIONS).unwrap(),
                salt,
                passphrase.as_bytes(),
                &mut key,
            ),
            Self::LocalV4 => {
                let params = Params::new(19 * 1024, 2, 1, Some(32))
                    .map_err(|_| "invalid local key parameters")?;
                Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
                    .hash_password_into(passphrase.as_bytes(), salt, &mut key)
                    .map_err(|_| "key derivation failed")?
            }
        }
        Ok(key)
    }
}

pub struct Ent {
    salt: String,
    ent_prefix: String,
    key: Mutex<Option<Zeroizing<String>>>,
    // Set while a key rotation journal is pending; see docs/state-machines/key-rotation.md.
    writes_blocked: AtomicBool,
}

impl Ent {
    pub fn new() -> Self {
        Self {
            salt: String::from_utf8(vec![
                46, 51, 115, 116, 98, 101, 105, 64, 104, 107, 99, 97, 44, 116, 114, 33, 35,
            ])
            .unwrap(),
            ent_prefix: String::from("!ent:"),
            key: Mutex::new(None),
            writes_blocked: AtomicBool::new(false),
        }
    }

    /// Refuse `encrypt` until `unblock_writes`. Decryption and the
    /// explicit-key helpers keep working so rotation recovery can finish.
    pub fn block_writes(&self) {
        self.writes_blocked.store(true, Ordering::SeqCst);
    }

    pub fn unblock_writes(&self) {
        self.writes_blocked.store(false, Ordering::SeqCst);
    }

    pub fn writes_blocked(&self) -> bool {
        self.writes_blocked.load(Ordering::SeqCst)
    }

    /// Set the encryption key (first-time initialisation).  Returns an error
    /// if the key has already been set.  Must be called before any
    /// encrypt/decrypt operation.
    pub fn set_key(&self, key: String) -> Result<(), String> {
        let mut lock = self.key.lock().map_err(|_| "lock error".to_string())?;
        if lock.is_some() {
            return Err("encryption key already initialized".to_string());
        }
        *lock = Some(Zeroizing::new(key));
        Ok(())
    }

    /// Replace the encryption key and return the old value.  Any subsequent
    /// encrypt/decrypt call uses the new key.  Returns an error when no key
    /// has been set yet.
    pub fn change_key(&self, new_key: String) -> Result<String, String> {
        let mut lock = self.key.lock().map_err(|_| "lock error".to_string())?;
        lock.replace(Zeroizing::new(new_key))
            .map(|old| old.to_string())
            .ok_or("encryption key not set".to_string())
    }

    pub(crate) fn current_key(&self) -> Result<String, String> {
        let lock = self.key.lock().map_err(|_| "mutex poisoned".to_string())?;
        lock.as_ref()
            .map(|key| key.to_string())
            .ok_or_else(|| "encryption key not set at startup".to_string())
    }

    fn get_key(&self) -> Result<String, Box<dyn std::error::Error>> {
        self.current_key().map_err(Into::into)
    }

    fn key_hash(key: &str) -> [u8; 32] {
        let mut hasher = Sha256::new();
        hasher.update(key.as_bytes());
        hasher.finalize().into()
    }

    fn get_nonce_bytes(&self) -> Result<[u8; NONCE_LEN], Box<dyn std::error::Error>> {
        let mut bytes = [0u8; NONCE_LEN];
        SystemRandom::new()
            .fill(&mut bytes)
            .map_err(|_| "nonce generation failed")?;
        Ok(bytes)
    }

    pub fn encrypt(&self, data: String) -> Result<String, Box<dyn std::error::Error>> {
        if self.writes_blocked.load(Ordering::SeqCst) {
            return Err(RECOVERY_REQUIRED_MESSAGE.into());
        }
        let key = self.get_key()?;
        self.encrypt_with_key(data, &key)
    }

    pub fn encrypt_with_key(
        &self,
        data: String,
        key: &str,
    ) -> Result<String, Box<dyn std::error::Error>> {
        // A device key is 256 random bits, so the Argon2id stretching of v4
        // adds cost without security; v2 is what iOS uses for its random key.
        if cfg!(target_os = "ios")
            || key == crate::startup_security::LEGACY_ENCRYPTION_KEY
            || crate::startup_security::is_device_key(key)
        {
            self.encrypt_v2_with_key(data, key)
        } else {
            self.encrypt_salted(data, key, SaltedVersion::LocalV4)
        }
    }

    fn encrypt_v2_with_key(
        &self,
        data: String,
        key: &str,
    ) -> Result<String, Box<dyn std::error::Error>> {
        let key = Self::key_hash(key);
        let cipher = Aes256GcmSiv::new_from_slice(&key)?;
        let nonce = self.get_nonce_bytes()?;
        let encrypted = cipher
            .encrypt(Nonce::from_slice(&nonce), data.as_bytes())
            .map_err(|_| "encrypt error")?;

        let mut payload = Vec::with_capacity(NONCE_LEN + encrypted.len());
        payload.extend_from_slice(&nonce);
        payload.extend_from_slice(&encrypted);

        Ok(format!("{ENT_V2_PREFIX}{}", STANDARD.encode(payload)))
    }

    pub fn encrypt_export_with_passphrase(
        &self,
        data: String,
        passphrase: &str,
    ) -> Result<String, Box<dyn std::error::Error>> {
        if passphrase.chars().count() < 8 {
            return Err("export passphrase must be at least 8 characters".into());
        }
        self.encrypt_salted(data, passphrase, SaltedVersion::ExportV3)
    }

    fn encrypt_salted(
        &self,
        data: String,
        passphrase: &str,
        version: SaltedVersion,
    ) -> Result<String, Box<dyn std::error::Error>> {
        if passphrase.is_empty() {
            return Err("passphrase is empty".into());
        }
        let mut salt = [0u8; SALT_LEN];
        SystemRandom::new()
            .fill(&mut salt)
            .map_err(|_| "salt generation failed")?;
        let key = version.key(passphrase, &salt)?;
        let cipher = Aes256GcmSiv::new_from_slice(&key)?;
        let nonce = self.get_nonce_bytes()?;
        let ciphertext = cipher
            .encrypt(Nonce::from_slice(&nonce), data.as_bytes())
            .map_err(|_| "encrypt error")?;
        let mut payload = Vec::with_capacity(SALT_LEN + NONCE_LEN + ciphertext.len());
        payload.extend_from_slice(&salt);
        payload.extend_from_slice(&nonce);
        payload.extend_from_slice(&ciphertext);
        Ok(format!("{}{}", version.prefix(), STANDARD.encode(payload)))
    }

    pub fn decrypt_export_with_passphrase(
        &self,
        data: &str,
        passphrase: &str,
    ) -> Result<String, Box<dyn std::error::Error>> {
        self.decrypt_salted(data, passphrase, SaltedVersion::ExportV3)
    }

    fn decrypt_salted(
        &self,
        data: &str,
        passphrase: &str,
        version: SaltedVersion,
    ) -> Result<String, Box<dyn std::error::Error>> {
        let encoded = data
            .strip_prefix(version.prefix())
            .ok_or("not a salted payload")?;
        let payload = STANDARD.decode(encoded)?;
        if payload.len() <= SALT_LEN + NONCE_LEN {
            return Err("invalid salted payload".into());
        }
        let (salt, rest) = payload.split_at(SALT_LEN);
        let (nonce, ciphertext) = rest.split_at(NONCE_LEN);
        let key = version.key(passphrase, salt)?;
        let cipher = Aes256GcmSiv::new_from_slice(&key)?;
        let plaintext = cipher
            .decrypt(Nonce::from_slice(nonce), ciphertext)
            .map_err(|_| "decrypt error")?;
        Ok(String::from_utf8(plaintext)?)
    }

    fn decrypt_v2_with_key(
        &self,
        encrypted_data: &str,
        key: &str,
    ) -> Result<String, Box<dyn std::error::Error>> {
        let encoded = encrypted_data
            .strip_prefix(ENT_V2_PREFIX)
            .ok_or("not ent")?;
        let payload = STANDARD.decode(encoded)?;
        if payload.len() <= NONCE_LEN {
            return Err("invalid encrypted payload".into());
        }

        let (nonce, ciphertext) = payload.split_at(NONCE_LEN);
        let key = Self::key_hash(key);
        let cipher = Aes256GcmSiv::new_from_slice(&key)?;
        let decrypted = cipher
            .decrypt(Nonce::from_slice(nonce), ciphertext)
            .map_err(|_| "decrypt error")?;

        Ok(String::from_utf8(decrypted)?)
    }

    /// Legacy AES-256-CBC decryption path (pre-v0.5.0 format with zero IV).
    /// Only active when the payload starts with `!ent:` but not `!ent:v2:`.
    fn decrypt_legacy_with_key(
        &self,
        encrypted_data: String,
        key: &str,
    ) -> Result<String, Box<dyn std::error::Error>> {
        if !self.is_ent(&encrypted_data) {
            return Err("not ent".into());
        }

        let data = encrypted_data
            .strip_prefix(&self.ent_prefix)
            .ok_or("not ent")?;

        if data.len() <= LEGACY_IV_LEN {
            return Err("invalid legacy encrypted payload".into());
        }

        let iv: [u8; LEGACY_IV_LEN] = data.as_bytes()[..LEGACY_IV_LEN].try_into()?;
        let mut encrypted = STANDARD.decode(&data.as_bytes()[LEGACY_IV_LEN..])?;
        let zero_iv = [0u8; LEGACY_IV_LEN];
        let key = Self::key_hash(key);
        let cipher = LegacyAes256CbcDec::new_from_slices(&key, &zero_iv)?;
        let decrypted = cipher
            .decrypt_padded_mut::<Pkcs7>(&mut encrypted)
            .map_err(|_| "legacy decrypt error")?;
        let mut decrypted = String::from_utf8(decrypted.to_vec())?;

        if decrypted.len() < LEGACY_IV_LEN + self.salt.len() {
            return Err("invalid legacy decrypted payload".into());
        }
        let decrypted_iv: [u8; LEGACY_IV_LEN] = decrypted.as_bytes()[..LEGACY_IV_LEN].try_into()?;
        if decrypted_iv != iv {
            return Err("iv not match".into());
        }

        decrypted.replace_range(0..LEGACY_IV_LEN, "");

        let salt_len = self.salt.len();
        let salt = decrypted
            .chars()
            .rev()
            .take(salt_len)
            .collect::<String>()
            .chars()
            .rev()
            .collect::<String>();
        if salt != self.salt {
            return Err("salt not match".into());
        }

        decrypted.replace_range(decrypted.len() - salt_len..decrypted.len(), "");

        Ok(decrypted)
    }

    pub fn decrypt(&self, encrypted_data: String) -> Result<String, Box<dyn std::error::Error>> {
        let key = self.get_key()?;
        self.decrypt_with_key(encrypted_data, &key)
    }

    pub fn decrypt_with_key(
        &self,
        encrypted_data: String,
        key: &str,
    ) -> Result<String, Box<dyn std::error::Error>> {
        if encrypted_data.starts_with(ENT_V4_PREFIX) {
            return self.decrypt_salted(&encrypted_data, key, SaltedVersion::LocalV4);
        }
        if encrypted_data.starts_with(ENT_V3_PREFIX) {
            return self.decrypt_export_with_passphrase(&encrypted_data, key);
        }
        if encrypted_data.starts_with(ENT_V2_PREFIX) {
            return self.decrypt_v2_with_key(&encrypted_data, key);
        }
        self.decrypt_legacy_with_key(encrypted_data, key)
    }

    /// Decrypt with the current key, falling back to `fallback_key` for
    /// payloads written before the current key existed (e.g. chat sessions
    /// that were never re-encrypted). Writes always use the current key, so
    /// such payloads heal the next time they are saved or the key is rotated.
    pub fn decrypt_with_fallback(
        &self,
        encrypted_data: String,
        fallback_key: &str,
    ) -> Result<String, Box<dyn std::error::Error>> {
        let key = self.get_key()?;
        match self.decrypt_with_key(encrypted_data.clone(), &key) {
            Ok(plaintext) => Ok(plaintext),
            Err(error) if key != fallback_key => self
                .decrypt_with_key(encrypted_data, fallback_key)
                .map_err(|_| error),
            Err(error) => Err(error),
        }
    }

    fn is_ent(&self, data: &str) -> bool {
        data.starts_with(&self.ent_prefix)
    }
}

#[cfg(test)]
mod tests {
    use aes::cipher::{block_padding::Pkcs7, BlockEncryptMut, KeyIvInit};
    use aes::Aes256;
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use sha2::{Digest as _, Sha256};

    type LegacyAes256CbcEnc = cbc::Encryptor<Aes256>;

    const TEST_KEY: &str = "test-key-for-unit-tests";

    fn make_ent() -> super::Ent {
        let ent = super::Ent::new();
        ent.set_key(TEST_KEY.to_string()).unwrap();
        ent
    }

    fn legacy_encrypt(ent: &super::Ent, data: &str) -> String {
        let iv = "1234567890abcdef";
        let mut plaintext = String::from(iv);
        plaintext.push_str(data);
        plaintext.push_str(ent.salt.as_str());

        let mut key_hasher = Sha256::new();
        key_hasher.update(TEST_KEY.as_bytes());
        let key: [u8; 32] = key_hasher.finalize().into();

        let cipher =
            LegacyAes256CbcEnc::new_from_slices(&key, &[0u8; super::LEGACY_IV_LEN]).unwrap();
        let mut buffer = plaintext.into_bytes();
        let message_len = buffer.len();
        let padded_len = ((message_len / super::LEGACY_IV_LEN) + 1) * super::LEGACY_IV_LEN;
        buffer.resize(padded_len, 0);
        let encrypted = cipher
            .encrypt_padded_mut::<Pkcs7>(&mut buffer, message_len)
            .unwrap();

        format!("{}{}{}", ent.ent_prefix, iv, STANDARD.encode(encrypted))
    }

    #[test]
    fn passphrase_exports_round_trip_with_distinct_salts_and_reject_wrong_passphrase() {
        let ent = make_ent();
        let first = ent
            .encrypt_export_with_passphrase("secret".into(), "export-passphrase")
            .unwrap();
        let second = ent
            .encrypt_export_with_passphrase("secret".into(), "export-passphrase")
            .unwrap();
        assert!(first.starts_with("!ent:v3:"));
        assert_ne!(first, second);
        let first_payload = STANDARD
            .decode(first.strip_prefix("!ent:v3:").unwrap())
            .unwrap();
        let second_payload = STANDARD
            .decode(second.strip_prefix("!ent:v3:").unwrap())
            .unwrap();
        assert_ne!(
            &first_payload[..super::SALT_LEN],
            &second_payload[..super::SALT_LEN]
        );
        assert_eq!(
            ent.decrypt_export_with_passphrase(&first, "export-passphrase")
                .unwrap(),
            "secret"
        );
        assert!(ent
            .decrypt_export_with_passphrase(&first, "wrong-passphrase")
            .is_err());
    }

    #[test]
    fn portable_exports_refuse_short_passphrases() {
        let ent = make_ent();
        assert!(ent
            .encrypt_export_with_passphrase("secret".into(), "short")
            .is_err());
    }

    #[test]
    fn v2_nonce_keeps_the_twelve_byte_payload_prefix() {
        let ent = make_ent();
        let ciphertext = ent.encrypt_v2_with_key("nonce".into(), TEST_KEY).unwrap();
        let payload = STANDARD
            .decode(ciphertext.strip_prefix("!ent:v2:").unwrap())
            .unwrap();
        assert_eq!(payload.len(), 12 + "nonce".len() + 16);
        assert_eq!(ent.decrypt(ciphertext).unwrap(), "nonce");
    }

    #[test]
    fn nonce_bytes_do_not_keep_uuid_version_and_variant_bits() {
        let ent = make_ent();
        let samples = (0..32)
            .map(|_| ent.get_nonce_bytes().unwrap())
            .collect::<Vec<_>>();
        assert!(samples.iter().any(|nonce| nonce[6] >> 4 != 4));
        assert!(samples.iter().any(|nonce| nonce[8] >> 6 != 2));
    }

    #[test]
    fn old_device_key_exports_still_decrypt() {
        let ent = make_ent();
        let old_export = ent
            .encrypt_v2_with_key("old export".into(), TEST_KEY)
            .unwrap();
        assert_eq!(ent.decrypt(old_export).unwrap(), "old export");
    }

    #[test]
    fn shared_default_key_keeps_the_v2_ciphertext_format() {
        let ent = super::Ent::new();
        ent.set_key(crate::startup_security::LEGACY_ENCRYPTION_KEY.to_string())
            .unwrap();
        let encrypted = ent.encrypt("default install".into()).unwrap();
        assert!(encrypted.starts_with("!ent:v2:"));
        assert_eq!(ent.decrypt(encrypted).unwrap(), "default install");
    }

    #[test]
    fn device_key_uses_v2_and_decrypts_with_the_decrypt_rules_of_0_9_29() {
        let key = crate::startup_security::generate_device_key().unwrap();
        let ent = super::Ent::new();
        ent.set_key(key.clone()).unwrap();
        let encrypted = ent.encrypt("exchange secret".into()).unwrap();
        assert!(encrypted.starts_with("!ent:v2:"), "{encrypted}");
        // 0.9.29 reads .ent-key as a custom key and dispatches on the prefix.
        let downgraded = super::Ent::new();
        downgraded.set_key(key.clone()).unwrap();
        assert_eq!(
            downgraded.decrypt(encrypted.clone()).unwrap(),
            "exchange secret"
        );
        assert!(ent
            .decrypt_with_key(encrypted, crate::startup_security::LEGACY_ENCRYPTION_KEY)
            .is_err());
        // A value 0.9.29 writes under the same key (v4) stays readable here.
        let written_by_old_version = ent
            .encrypt_salted("from 0.9.29".into(), &key, super::SaltedVersion::LocalV4)
            .unwrap();
        assert_eq!(ent.decrypt(written_by_old_version).unwrap(), "from 0.9.29");
    }

    #[test]
    fn new_custom_key_ciphertext_uses_salted_v4_and_old_v2_remains_readable() {
        let ent = make_ent();
        let first = ent.encrypt("configuration".into()).unwrap();
        let second = ent.encrypt("configuration".into()).unwrap();
        assert!(first.starts_with("!ent:v4:"));
        let first_salt = STANDARD
            .decode(first.strip_prefix("!ent:v4:").unwrap())
            .unwrap();
        let second_salt = STANDARD
            .decode(second.strip_prefix("!ent:v4:").unwrap())
            .unwrap();
        assert_ne!(
            &first_salt[..super::SALT_LEN],
            &second_salt[..super::SALT_LEN]
        );
        assert_eq!(ent.decrypt(first).unwrap(), "configuration");
        let old = ent
            .encrypt_v2_with_key("older configuration".into(), TEST_KEY)
            .unwrap();
        assert_eq!(ent.decrypt(old).unwrap(), "older configuration");
    }

    #[test]
    fn test_encrypt_and_decrypt() {
        let ent = make_ent();
        let encrypted = ent.encrypt("hello".to_string()).unwrap();
        assert_eq!(ent.is_ent(encrypted.as_str()), true);
        assert!(encrypted.starts_with("!ent:v4:"));

        let decrypted = ent.decrypt(encrypted).unwrap();
        assert_eq!(decrypted, "hello".to_string());
    }

    #[test]
    fn test_encrypt_and_decrypt_large_string() {
        let ent = make_ent();
        let encrypted = ent.encrypt("hello".repeat(10000).to_string()).unwrap();
        assert_eq!(ent.is_ent(encrypted.as_str()), true);

        let decrypted = ent.decrypt(encrypted).unwrap();
        assert_eq!(decrypted, "hello".repeat(10000).to_string());
    }

    #[test]
    fn test_decrypt_legacy_payload() {
        let ent = make_ent();
        let encrypted = legacy_encrypt(&ent, "hello");

        let decrypted = ent.decrypt(encrypted).unwrap();

        assert_eq!(decrypted, "hello".to_string());
    }

    #[test]
    fn explicit_key_helpers_do_not_change_the_current_key() {
        let ent = make_ent();
        let other_key = "another-test-key";

        let encrypted = ent
            .encrypt_with_key("rotated".to_string(), other_key)
            .unwrap();

        assert_eq!(
            ent.decrypt_with_key(encrypted.clone(), other_key).unwrap(),
            "rotated"
        );
        assert!(ent.decrypt(encrypted).is_err());
        assert_eq!(
            ent.decrypt(ent.encrypt("current".to_string()).unwrap())
                .unwrap(),
            "current"
        );
    }

    #[test]
    fn encrypt_succeeds_after_set_key_and_after_change_key() {
        let ent = make_ent();
        let first = ent.encrypt("before".to_string()).unwrap();
        assert_eq!(ent.decrypt(first).unwrap(), "before");

        assert_eq!(
            ent.change_key("another-test-key".to_string()).unwrap(),
            TEST_KEY
        );
        let second = ent.encrypt("after".to_string()).unwrap();
        assert_eq!(
            ent.decrypt_with_key(second, "another-test-key").unwrap(),
            "after"
        );
    }

    #[test]
    fn encrypt_is_refused_while_writes_are_blocked_and_decrypt_still_works() {
        let ent = make_ent();
        let existing = ent.encrypt("existing".to_string()).unwrap();

        ent.block_writes();
        assert_eq!(
            ent.encrypt("blocked".to_string()).unwrap_err().to_string(),
            super::RECOVERY_REQUIRED_MESSAGE
        );
        assert_eq!(ent.decrypt(existing.clone()).unwrap(), "existing");
        assert_eq!(
            ent.decrypt_with_fallback(existing, "unused-fallback-key")
                .unwrap(),
            "existing"
        );
        // Rotation, rollback and recovery re-encrypt through the explicit-key path.
        let rotated = ent
            .encrypt_with_key("rotated".to_string(), "another-test-key")
            .unwrap();
        assert_eq!(
            ent.decrypt_with_key(rotated, "another-test-key").unwrap(),
            "rotated"
        );

        ent.unblock_writes();
        let allowed = ent.encrypt("allowed".to_string()).unwrap();
        assert_eq!(ent.decrypt(allowed).unwrap(), "allowed");
    }

    #[test]
    fn decrypt_with_fallback_reads_payloads_written_under_the_fallback_key() {
        let ent = make_ent();
        let fallback_key = "pre-rotation-key";
        let old_payload = ent
            .encrypt_with_key("old session".to_string(), fallback_key)
            .unwrap();
        let current_payload = ent.encrypt("current".to_string()).unwrap();
        let foreign_payload = ent
            .encrypt_with_key("foreign".to_string(), "some-other-key")
            .unwrap();

        assert_eq!(
            ent.decrypt_with_fallback(old_payload, fallback_key)
                .unwrap(),
            "old session"
        );
        assert_eq!(
            ent.decrypt_with_fallback(current_payload, fallback_key)
                .unwrap(),
            "current"
        );
        assert!(ent
            .decrypt_with_fallback(foreign_payload, fallback_key)
            .is_err());
    }

    #[test]
    fn explicit_key_helper_decrypts_legacy_payload() {
        let ent = make_ent();
        let encrypted = legacy_encrypt(&ent, "legacy");

        assert_eq!(ent.decrypt_with_key(encrypted, TEST_KEY).unwrap(), "legacy");
    }

    #[test]
    fn empty_and_unicode_payloads_round_trip() {
        let ent = make_ent();
        for plaintext in ["", "资产 🔐 café"] {
            let encrypted = ent.encrypt(plaintext.to_string()).unwrap();
            assert_eq!(ent.decrypt(encrypted).unwrap(), plaintext);
        }
    }

    #[test]
    fn wrong_key_and_truncated_payload_are_rejected() {
        let ent = make_ent();
        let encrypted = ent.encrypt("secret".to_string()).unwrap();
        assert!(ent.decrypt_with_key(encrypted, "wrong-key").is_err());
        assert!(ent.decrypt("!ent:v2:AAAA".to_string()).is_err());
    }
}
