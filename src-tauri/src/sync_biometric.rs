//! Pure parts of biometric sync unlock: the typed error, native status mapping, root key encoding and the
//! prompt text. The keychain code is in `ios_native.rs` and `macos_biometric.rs`; Linux and Windows have none.
//! See docs/sync-biometric-unlock.md. Nothing here may print, log or return key bytes inside an error.

use base64::{engine::general_purpose::STANDARD, Engine as _};

pub const ROOT_KEY_LENGTH: usize = 32;

// Security framework OSStatus values.
pub const ERR_SEC_PARAM: i32 = -50;
const ERR_SEC_USER_CANCELED: i32 = -128;
const ERR_SEC_UNIMPLEMENTED: i32 = -4;
pub const ERR_SEC_NOT_AVAILABLE: i32 = -25291;
const ERR_SEC_AUTH_FAILED: i32 = -25293;
pub const ERR_SEC_ITEM_NOT_FOUND: i32 = -25300;
pub const ERR_SEC_DECODE: i32 = -26275;
pub const ERR_SEC_MISSING_ENTITLEMENT: i32 = -34018;
// LocalAuthentication LAError values returned by the availability check.
const LA_PASSCODE_NOT_SET: i32 = -5;
pub const LA_BIOMETRY_NOT_AVAILABLE: i32 = -6;
const LA_BIOMETRY_NOT_ENROLLED: i32 = -7;
const LA_BIOMETRY_LOCKOUT: i32 = -8;
/// The blocking task that ran the native call did not finish.
pub const TASK_FAILED: i32 = -1;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BiometricError {
    NotAvailable,
    NotEnrolled,
    UserCancelled,
    Lockout,
    ItemMissing,
    Failed(i32),
}

impl BiometricError {
    /// The only text that crosses IPC for an error: a fixed word, or `failed:` and the native status.
    pub fn code(self) -> String {
        match self {
            Self::NotAvailable => "not_available".into(),
            Self::NotEnrolled => "not_enrolled".into(),
            Self::UserCancelled => "user_cancelled".into(),
            Self::Lockout => "lockout".into(),
            Self::ItemMissing => "item_missing".into(),
            Self::Failed(status) => format!("failed:{status}"),
        }
    }
}

impl serde::Serialize for BiometricError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.code())
    }
}

/// Maps a keychain OSStatus to the typed result. `errSecAuthFailed` is what the keychain returns when the
/// system gives up on authentication (failed attempts or a biometric lockout), so it reads as a lockout.
pub fn keychain_result(status: i32) -> Result<(), BiometricError> {
    Err(match status {
        0 => return Ok(()),
        ERR_SEC_ITEM_NOT_FOUND => BiometricError::ItemMissing,
        ERR_SEC_USER_CANCELED => BiometricError::UserCancelled,
        ERR_SEC_AUTH_FAILED => BiometricError::Lockout,
        ERR_SEC_MISSING_ENTITLEMENT | ERR_SEC_NOT_AVAILABLE | ERR_SEC_UNIMPLEMENTED => {
            BiometricError::NotAvailable
        }
        other => BiometricError::Failed(other),
    })
}

/// Maps the backend availability status: 0 or a biometric lockout means biometrics are set up; no passcode
/// or no enrolled biometrics means the user has to set them up first; anything else hides the feature.
pub fn availability(status: i32) -> Result<(), BiometricError> {
    match status {
        0 | LA_BIOMETRY_LOCKOUT => Ok(()),
        LA_BIOMETRY_NOT_ENROLLED | LA_PASSCODE_NOT_SET => Err(BiometricError::NotEnrolled),
        _ => Err(BiometricError::NotAvailable),
    }
}

/// The setting is shown when the device has biometric hardware, even before a finger or face is enrolled.
pub fn supported(status: i32) -> bool {
    availability(status) != Err(BiometricError::NotAvailable)
}

/// Overwrites the bytes with volatile writes so the compiler keeps the wipe.
pub fn wipe(bytes: &mut [u8]) {
    for byte in bytes.iter_mut() {
        unsafe { std::ptr::write_volatile(byte, 0) };
    }
    std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
}

pub fn wipe_string(text: &mut String) {
    // Zero bytes are valid UTF-8.
    wipe(unsafe { text.as_bytes_mut() });
    text.clear();
}

/// The 32-byte sync root key on the heap, wiped when dropped. It has no `Debug`, `Clone` or `Serialize`.
pub struct RootKey(Box<[u8; ROOT_KEY_LENGTH]>);

impl RootKey {
    pub fn empty() -> Self {
        Self(Box::new([0; ROOT_KEY_LENGTH]))
    }

    /// Accepts only canonical padded base64 of exactly 32 bytes. The error never repeats the input.
    pub fn decode(encoded: &str) -> Result<Self, BiometricError> {
        // 44 characters decode to 32 bytes; the crate asks for room for 33.
        let mut buffer = [0u8; 36];
        let mut key = Self::empty();
        let decoded = if encoded.len() == 44 {
            STANDARD.decode_slice(encoded, &mut buffer)
        } else {
            Ok(0)
        };
        let valid = decoded == Ok(ROOT_KEY_LENGTH);
        if valid {
            key.0.copy_from_slice(&buffer[..ROOT_KEY_LENGTH]);
        }
        wipe(&mut buffer);
        if valid {
            Ok(key)
        } else {
            Err(BiometricError::Failed(ERR_SEC_PARAM))
        }
    }

    pub fn encode(&self) -> String {
        STANDARD.encode(self.0.as_slice())
    }

    pub fn bytes(&self) -> &[u8; ROOT_KEY_LENGTH] {
        &self.0
    }

    pub fn bytes_mut(&mut self) -> &mut [u8; ROOT_KEY_LENGTH] {
        &mut self.0
    }
}

impl Drop for RootKey {
    fn drop(&mut self) {
        wipe(self.0.as_mut_slice());
    }
}

/// The reason shown in the system prompt. It is fixed here so the webview cannot put its own text into a
/// system authentication dialog. macOS shows it after "Track3 is trying to"; iOS shows it on its own line.
pub fn prompt_reason(locale: &str, sentence_case: bool) -> &'static str {
    match (locale.starts_with("zh"), sentence_case) {
        (true, _) => "解锁此设备上的同步",
        (false, true) => "Unlock sync on this device",
        (false, false) => "unlock sync on this device",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn error_codes_are_fixed_words_or_a_status_number() {
        let codes: Vec<String> = [
            BiometricError::NotAvailable,
            BiometricError::NotEnrolled,
            BiometricError::UserCancelled,
            BiometricError::Lockout,
            BiometricError::ItemMissing,
            BiometricError::Failed(-25308),
        ]
        .iter()
        .map(|error| error.code())
        .collect();
        assert_eq!(
            codes,
            [
                "not_available",
                "not_enrolled",
                "user_cancelled",
                "lockout",
                "item_missing",
                "failed:-25308"
            ]
        );
        assert_eq!(
            serde_json::to_string(&BiometricError::Failed(-50)).unwrap(),
            "\"failed:-50\""
        );
        assert_eq!(
            serde_json::to_string(&BiometricError::UserCancelled).unwrap(),
            "\"user_cancelled\""
        );
    }

    #[test]
    fn keychain_statuses_map_to_typed_errors() {
        assert_eq!(keychain_result(0), Ok(()));
        assert_eq!(keychain_result(-25300), Err(BiometricError::ItemMissing));
        assert_eq!(keychain_result(-128), Err(BiometricError::UserCancelled));
        assert_eq!(keychain_result(-25293), Err(BiometricError::Lockout));
        for unavailable in [-34018, -25291, -4] {
            assert_eq!(
                keychain_result(unavailable),
                Err(BiometricError::NotAvailable)
            );
        }
        // Interaction not allowed, duplicate item, invalid parameter, bad stored data: reported with the status.
        for other in [-25308, -25299, -50, -26275, 1, i32::MIN] {
            assert_eq!(keychain_result(other), Err(BiometricError::Failed(other)));
        }
    }

    #[test]
    fn availability_separates_set_up_from_not_enrolled_from_unsupported() {
        assert_eq!(availability(0), Ok(()));
        assert_eq!(availability(-8), Ok(()));
        assert_eq!(availability(-7), Err(BiometricError::NotEnrolled));
        assert_eq!(availability(-5), Err(BiometricError::NotEnrolled));
        for unsupported in [-6, -34018, -11, -12, -1, 1, -25300] {
            assert_eq!(availability(unsupported), Err(BiometricError::NotAvailable));
            assert!(!supported(unsupported));
        }
        for shown in [0, -8, -7, -5] {
            assert!(supported(shown));
        }
    }

    #[test]
    fn root_key_round_trips_only_as_canonical_base64_of_32_bytes() {
        let bytes: Vec<u8> = (0u8..32).collect();
        let encoded = STANDARD.encode(&bytes);
        let key = RootKey::decode(&encoded).unwrap();
        assert_eq!(key.bytes().as_slice(), bytes.as_slice());
        assert_eq!(key.encode(), encoded);

        let invalid = [
            String::new(),
            STANDARD.encode([7u8; 31]),
            STANDARD.encode([7u8; 33]),
            STANDARD.encode([7u8; 64]),
            encoded.trim_end_matches('=').to_string(),
            format!("{encoded} "),
            format!(" {}", &encoded[1..]),
            encoded.replace('A', "*"),
            // URL-safe alphabet and non-canonical trailing bits are refused.
            STANDARD.encode([0xffu8; 32]).replace('/', "_"),
            format!("{}B=", &encoded[..42]),
            "é".repeat(22),
        ];
        for value in invalid {
            let error = RootKey::decode(&value).err();
            assert_eq!(
                error,
                Some(BiometricError::Failed(ERR_SEC_PARAM)),
                "{}",
                value.len()
            );
            assert!(!error.unwrap().code().contains(&value) || value.is_empty());
        }
    }

    #[test]
    fn wiping_clears_keys_and_strings() {
        let mut bytes = [0xa5u8; 32];
        wipe(&mut bytes);
        assert_eq!(bytes, [0u8; 32]);
        let mut text = String::from("c2VjcmV0IGtleSBtYXRlcmlhbA==");
        let capacity = text.capacity();
        wipe_string(&mut text);
        assert!(text.is_empty());
        assert_eq!(text.capacity(), capacity);
        assert_eq!(RootKey::empty().bytes(), &[0u8; 32]);
    }

    #[test]
    fn prompt_reason_is_fixed_per_locale_and_platform() {
        assert_eq!(prompt_reason("en", false), "unlock sync on this device");
        assert_eq!(prompt_reason("en", true), "Unlock sync on this device");
        assert_eq!(prompt_reason("zh", false), "解锁此设备上的同步");
        assert_eq!(prompt_reason("zh-CN", true), "解锁此设备上的同步");
        assert_eq!(
            prompt_reason("<script>anything else", false),
            "unlock sync on this device"
        );
    }
}
