//! Pure parts of biometric sync unlock: the typed error, native status mapping, the keychain mode, root key
//! encoding and the prompt text. The keychain code is in `ios_native.rs` and `macos_biometric.rs`; Linux and Windows have none.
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
// LocalAuthentication LAError values returned by the availability check and by the app-level prompt.
const LA_AUTHENTICATION_FAILED: i32 = -1;
const LA_USER_CANCEL: i32 = -2;
const LA_SYSTEM_CANCEL: i32 = -4;
const LA_APP_CANCEL: i32 = -9;
const LA_PASSCODE_NOT_SET: i32 = -5;
pub const LA_BIOMETRY_NOT_AVAILABLE: i32 = -6;
const LA_BIOMETRY_NOT_ENROLLED: i32 = -7;
const LA_BIOMETRY_LOCKOUT: i32 = -8;
/// The blocking task that ran the native call did not finish.
pub const TASK_FAILED: i32 = -1;
/// App-gated mode: the user passed the prompt and macOS still did not hand the key over. Not an OSStatus.
pub const KEY_UNREADABLE: i32 = i32::MAX;

/// Who enforces the user check before the key is read. `Strong`: the system keychain does (iOS, and macOS
/// in a build with the keychain entitlement). `AppGated`: the key is in the macOS login keychain and Track3
/// asks for Touch ID itself, which other software of the same user does not have to do.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum KeychainMode {
    Strong,
    AppGated,
}

/// What `sync_biometric_available` answers.
#[derive(Debug, serde::Serialize)]
pub struct BiometricStatus {
    pub available: bool,
    pub mode: KeychainMode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BiometricStep {
    Status,
    Store,
    Load,
    Prompt,
    Delete,
}

impl BiometricStep {
    fn code(self) -> &'static str {
        match self {
            Self::Status => "status",
            Self::Store => "store",
            Self::Load => "load",
            Self::Prompt => "prompt",
            Self::Delete => "delete",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BiometricError {
    NotAvailable,
    NotEnrolled,
    UserCancelled,
    Lockout,
    ItemMissing,
    Unreadable,
    Failed(i32),
    At {
        kind: &'static str,
        step: BiometricStep,
        status: i32,
    },
}

impl BiometricError {
    /// The only text that crosses IPC: a fixed kind, a fixed step and a numeric native status.
    pub fn code(self) -> String {
        match self {
            Self::NotAvailable => "not_available".into(),
            Self::NotEnrolled => "not_enrolled".into(),
            Self::UserCancelled => "user_cancelled".into(),
            Self::Lockout => "lockout".into(),
            Self::ItemMissing => "item_missing".into(),
            Self::Unreadable => "unreadable".into(),
            Self::Failed(status) => format!("failed:{status}"),
            Self::At {
                kind: "failed",
                step,
                status,
            } => format!("failed:{status}:{}", step.code()),
            Self::At { kind, step, status } => format!("{kind}:{}:{status}", step.code()),
        }
    }

    pub fn at(self, step: BiometricStep, status: i32) -> Self {
        if matches!(self, Self::At { .. }) {
            return self;
        }
        let kind = match self {
            Self::NotAvailable => "not_available",
            Self::NotEnrolled => "not_enrolled",
            Self::UserCancelled => "user_cancelled",
            Self::Lockout => "lockout",
            Self::ItemMissing => "item_missing",
            Self::Unreadable => "unreadable",
            Self::Failed(_) => "failed",
            Self::At { kind, .. } => kind,
        };
        Self::At { kind, step, status }
    }
}

#[cfg(any(test, target_os = "macos"))]
pub(crate) fn wait_for_prompt(
    receiver: &std::sync::mpsc::Receiver<i32>,
    timeout: std::time::Duration,
) -> Result<i32, BiometricError> {
    match receiver.recv_timeout(timeout) {
        Ok(status) => Ok(status),
        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => Err(BiometricError::Failed(TASK_FAILED)),
        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
            Err(BiometricError::Failed(TASK_FAILED))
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
        LA_BIOMETRY_NOT_ENROLLED | LA_PASSCODE_NOT_SET => BiometricError::NotEnrolled,
        KEY_UNREADABLE => BiometricError::Unreadable,
        ERR_SEC_MISSING_ENTITLEMENT
        | ERR_SEC_NOT_AVAILABLE
        | ERR_SEC_UNIMPLEMENTED
        | LA_BIOMETRY_NOT_AVAILABLE => BiometricError::NotAvailable,
        other => BiometricError::Failed(other),
    })
}

/// App-gated mode: LAError values are mapped directly so an unknown code cannot be mistaken for OSStatus.
pub fn prompt_result(la_error: i32) -> Result<(), BiometricError> {
    match la_error {
        0 => Ok(()),
        LA_USER_CANCEL | LA_SYSTEM_CANCEL | LA_APP_CANCEL => Err(BiometricError::UserCancelled),
        LA_AUTHENTICATION_FAILED | LA_BIOMETRY_LOCKOUT => Err(BiometricError::Lockout),
        LA_BIOMETRY_NOT_AVAILABLE => Err(BiometricError::NotAvailable),
        LA_BIOMETRY_NOT_ENROLLED | LA_PASSCODE_NOT_SET => Err(BiometricError::NotEnrolled),
        other => Err(BiometricError::Failed(other)),
    }
}

/// After a passed prompt, known login-keychain access failures keep the old "unreadable" reason.
/// Unknown statuses still expose their raw code as a generic failure; neither kind deletes the item.
pub fn app_gated_read_result(status: i32) -> Result<(), BiometricError> {
    match status {
        0 => Ok(()),
        ERR_SEC_ITEM_NOT_FOUND => Err(BiometricError::ItemMissing),
        ERR_SEC_USER_CANCELED
        | ERR_SEC_AUTH_FAILED
        | -25308
        | ERR_SEC_DECODE
        | ERR_SEC_MISSING_ENTITLEMENT
        | ERR_SEC_NOT_AVAILABLE
        | ERR_SEC_UNIMPLEMENTED => Err(BiometricError::Unreadable),
        other => Err(BiometricError::Failed(other)),
    }
}

/// Maps the backend availability status: 0 or a biometric lockout means biometrics are set up; no passcode
/// or no enrolled biometrics means the user has to set them up first; anything else hides the feature.
pub fn availability(status: i32) -> Result<(), BiometricError> {
    match status {
        0 | LA_BIOMETRY_LOCKOUT => Ok(()),
        LA_BIOMETRY_NOT_ENROLLED | LA_PASSCODE_NOT_SET => Err(BiometricError::NotEnrolled),
        LA_BIOMETRY_NOT_AVAILABLE
        | ERR_SEC_MISSING_ENTITLEMENT
        | ERR_SEC_NOT_AVAILABLE
        | ERR_SEC_UNIMPLEMENTED => Err(BiometricError::NotAvailable),
        other => Err(BiometricError::Failed(other)),
    }
}

/// The setting is shown when the device has biometric hardware, even before a finger or face is enrolled.
pub fn supported(status: i32) -> bool {
    matches!(
        availability(status),
        Ok(()) | Err(BiometricError::NotEnrolled)
    )
}

/// A denied data-protection delete probe selects the login keychain. A locked keychain (-25308)
/// cannot prove write access, so it does not select strong mode.
pub fn probe_mode(status: i32) -> Result<KeychainMode, i32> {
    match status {
        ERR_SEC_MISSING_ENTITLEMENT => Ok(KeychainMode::AppGated),
        0 | ERR_SEC_ITEM_NOT_FOUND => Ok(KeychainMode::Strong),
        other => Err(other),
    }
}

/// Retry only an entitlement failure in strong mode, never a failure of the app-gated attempt.
pub fn strong_op_fallback(mode: KeychainMode, status: i32) -> Option<KeychainMode> {
    (mode == KeychainMode::Strong && status == ERR_SEC_MISSING_ENTITLEMENT)
        .then_some(KeychainMode::AppGated)
}

/// Store requires replacing its own item. A failed cleanup of the other mode cannot prevent that.
pub fn store_delete_result(active: i32, _other: i32) -> Result<(), i32> {
    if active == 0 {
        Ok(())
    } else {
        Err(active)
    }
}

/// Switching off reports only a failure to delete the active item.
pub fn delete_result(active: i32, _inactive: i32) -> i32 {
    active
}

/// Cleanup attempts both items before this decides which status to report.
pub fn cleanup_delete_result(probe: Result<KeychainMode, i32>, strong: i32, app_gated: i32) -> i32 {
    let mode = match probe {
        Ok(mode) => mode,
        Err(code) => return code,
    };
    let active = match mode {
        KeychainMode::Strong if strong_op_fallback(mode, strong).is_some() => app_gated,
        KeychainMode::Strong => strong,
        KeychainMode::AppGated => app_gated,
    };
    let active = match active {
        ERR_SEC_MISSING_ENTITLEMENT | ERR_SEC_ITEM_NOT_FOUND => 0,
        code => code,
    };
    delete_result(active, 0)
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
            BiometricError::Unreadable,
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
                "unreadable",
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
    fn unanswered_native_prompt_returns_a_typed_timeout() {
        let (_sender, receiver) = std::sync::mpsc::channel();
        assert_eq!(
            super::wait_for_prompt(&receiver, std::time::Duration::from_millis(1)),
            Err(BiometricError::Failed(super::TASK_FAILED))
        );
    }

    #[test]
    fn every_native_failure_keeps_its_step_and_numeric_code() {
        assert_eq!(
            keychain_result(ERR_SEC_NOT_AVAILABLE)
                .unwrap_err()
                .at(BiometricStep::Store, ERR_SEC_NOT_AVAILABLE)
                .code(),
            "not_available:store:-25291"
        );
        assert_eq!(
            keychain_result(ERR_SEC_PARAM)
                .unwrap_err()
                .at(BiometricStep::Delete, ERR_SEC_PARAM)
                .code(),
            "failed:-50:delete"
        );
        assert_eq!(
            availability(12345)
                .unwrap_err()
                .at(BiometricStep::Status, 12345)
                .code(),
            "failed:12345:status"
        );
        let decoded = RootKey::decode("invalid").err().unwrap();
        assert_eq!(
            decoded.at(BiometricStep::Store, ERR_SEC_PARAM).code(),
            "failed:-50:store"
        );
        let contextual = decoded.at(BiometricStep::Store, ERR_SEC_PARAM);
        assert_eq!(contextual.at(BiometricStep::Load, TASK_FAILED), contextual);
    }

    #[test]
    fn an_other_mode_delete_failure_does_not_abort_store() {
        for status in [
            ERR_SEC_MISSING_ENTITLEMENT,
            ERR_SEC_NOT_AVAILABLE,
            ERR_SEC_PARAM,
        ] {
            assert!(store_delete_result(0, status).is_ok());
            assert_eq!(store_delete_result(status, 0), Err(status));
        }
    }

    #[test]
    fn a_denied_login_keychain_read_keeps_the_raw_code_with_unreadable() {
        assert_eq!(
            app_gated_read_result(-25293)
                .unwrap_err()
                .at(BiometricStep::Load, -25293)
                .code(),
            "unreadable:load:-25293"
        );
        assert_eq!(
            app_gated_read_result(12345),
            Err(BiometricError::Failed(12345))
        );
    }

    #[test]
    fn a_write_probe_selects_only_a_proven_keychain_mode() {
        for (status, expected) in [
            (ERR_SEC_MISSING_ENTITLEMENT, Ok(KeychainMode::AppGated)),
            (ERR_SEC_ITEM_NOT_FOUND, Ok(KeychainMode::Strong)),
            (0, Ok(KeychainMode::Strong)),
            (ERR_SEC_PARAM, Err(ERR_SEC_PARAM)),
            (ERR_SEC_NOT_AVAILABLE, Err(ERR_SEC_NOT_AVAILABLE)),
            (-25308, Err(-25308)),
        ] {
            assert_eq!(probe_mode(status), expected, "probe status {status}");
        }
    }

    #[test]
    fn a_missing_strong_entitlement_retries_in_app_gated_mode_once() {
        assert_eq!(
            strong_op_fallback(KeychainMode::Strong, ERR_SEC_MISSING_ENTITLEMENT),
            Some(KeychainMode::AppGated)
        );
        assert_eq!(
            strong_op_fallback(KeychainMode::AppGated, ERR_SEC_MISSING_ENTITLEMENT),
            None
        );
        assert_eq!(
            strong_op_fallback(KeychainMode::Strong, ERR_SEC_PARAM),
            None
        );
    }

    #[test]
    fn deleting_the_inactive_mode_cannot_block_switch_off() {
        for code in [
            ERR_SEC_MISSING_ENTITLEMENT,
            ERR_SEC_PARAM,
            ERR_SEC_NOT_AVAILABLE,
        ] {
            assert_eq!(delete_result(0, code), 0);
            assert_eq!(delete_result(code, 0), code);
        }
    }

    #[test]
    fn cleanup_returns_the_probe_error_after_both_deletes_succeed() {
        for code in [-25308, ERR_SEC_PARAM, ERR_SEC_NOT_AVAILABLE] {
            assert_eq!(cleanup_delete_result(Err(code), 0, 0), code);
        }
    }

    #[test]
    fn cleanup_keeps_the_probe_error_when_both_deletes_fail() {
        assert_eq!(
            cleanup_delete_result(Err(-25308), ERR_SEC_PARAM, ERR_SEC_NOT_AVAILABLE),
            -25308
        );
    }

    #[test]
    fn cleanup_ignores_a_failed_inactive_delete() {
        assert_eq!(
            cleanup_delete_result(Ok(KeychainMode::Strong), 0, ERR_SEC_PARAM),
            0
        );
        assert_eq!(
            cleanup_delete_result(Ok(KeychainMode::AppGated), ERR_SEC_PARAM, 0),
            0
        );
    }

    #[test]
    fn cleanup_reports_the_active_delete_failure() {
        assert_eq!(
            cleanup_delete_result(Ok(KeychainMode::Strong), ERR_SEC_PARAM, 0),
            ERR_SEC_PARAM
        );
        assert_eq!(
            cleanup_delete_result(Ok(KeychainMode::AppGated), 0, ERR_SEC_NOT_AVAILABLE),
            ERR_SEC_NOT_AVAILABLE
        );
    }

    #[test]
    fn cleanup_ignores_missing_entitlement_and_missing_items_for_both_modes() {
        for mode in [KeychainMode::Strong, KeychainMode::AppGated] {
            for strong in [0, ERR_SEC_MISSING_ENTITLEMENT, ERR_SEC_ITEM_NOT_FOUND] {
                for app_gated in [0, ERR_SEC_MISSING_ENTITLEMENT, ERR_SEC_ITEM_NOT_FOUND] {
                    assert_eq!(cleanup_delete_result(Ok(mode), strong, app_gated), 0);
                }
            }
        }
    }

    #[test]
    fn cleanup_reports_the_active_mode_when_both_deletes_fail() {
        assert_eq!(
            cleanup_delete_result(
                Ok(KeychainMode::Strong),
                ERR_SEC_PARAM,
                ERR_SEC_NOT_AVAILABLE
            ),
            ERR_SEC_PARAM
        );
        assert_eq!(
            cleanup_delete_result(
                Ok(KeychainMode::AppGated),
                ERR_SEC_PARAM,
                ERR_SEC_NOT_AVAILABLE
            ),
            ERR_SEC_NOT_AVAILABLE
        );
    }

    #[test]
    fn cleanup_uses_the_single_app_gated_fallback_after_an_entitlement_failure() {
        assert_eq!(
            cleanup_delete_result(
                Ok(KeychainMode::Strong),
                ERR_SEC_MISSING_ENTITLEMENT,
                ERR_SEC_PARAM
            ),
            ERR_SEC_PARAM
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
    fn the_app_level_prompt_passes_only_on_success_and_maps_known_la_codes() {
        assert_eq!(prompt_result(0), Ok(()));
        // User, system and app cancel.
        for cancelled in [-2, -4, -9] {
            assert_eq!(prompt_result(cancelled), Err(BiometricError::UserCancelled));
        }
        // Authentication failed, biometric lockout.
        for refused in [-1, -8] {
            assert_eq!(prompt_result(refused), Err(BiometricError::Lockout));
        }
        assert_eq!(prompt_result(-6), Err(BiometricError::NotAvailable));
        for not_enrolled in [-5, -7] {
            assert_eq!(
                prompt_result(not_enrolled),
                Err(BiometricError::NotEnrolled)
            );
        }
        // Unknown LA values must retain their original number and cannot become "unavailable".
        for other in [-3, -10, -1004, 1, -25300, KEY_UNREADABLE, i32::MIN] {
            assert_eq!(prompt_result(other), Err(BiometricError::Failed(other)));
        }
    }

    #[test]
    fn a_login_keychain_read_that_fails_after_the_prompt_is_unreadable_and_never_missing() {
        assert_eq!(app_gated_read_result(0), Ok(()));
        assert_eq!(
            app_gated_read_result(-25300),
            Err(BiometricError::ItemMissing)
        );
        // Denied or cancelled keychain dialog, no interaction allowed, bad data, missing entitlement, anything.
        for blocked in [-25293, -128, -25308, -26275, -34018, -25291, -4] {
            assert_eq!(
                app_gated_read_result(blocked),
                Err(BiometricError::Unreadable)
            );
        }
        for unknown in [-50, 1, i32::MIN] {
            assert_eq!(
                app_gated_read_result(unknown),
                Err(BiometricError::Failed(unknown))
            );
        }
        assert_eq!(
            keychain_result(KEY_UNREADABLE),
            Err(BiometricError::Unreadable)
        );
        assert_eq!(BiometricError::Unreadable.code(), "unreadable");
        assert_eq!(
            serde_json::to_string(&BiometricError::Unreadable).unwrap(),
            "\"unreadable\""
        );
    }

    #[test]
    fn the_status_names_the_keychain_mode() {
        let status =
            |available, mode| serde_json::to_string(&BiometricStatus { available, mode }).unwrap();
        assert_eq!(
            status(true, KeychainMode::Strong),
            r#"{"available":true,"mode":"strong"}"#
        );
        assert_eq!(
            status(true, KeychainMode::AppGated),
            r#"{"available":true,"mode":"app-gated"}"#
        );
        assert_eq!(
            status(false, KeychainMode::Strong),
            r#"{"available":false,"mode":"strong"}"#
        );
    }

    #[test]
    fn availability_separates_set_up_from_not_enrolled_from_unsupported() {
        assert_eq!(availability(0), Ok(()));
        assert_eq!(availability(-8), Ok(()));
        assert_eq!(availability(-7), Err(BiometricError::NotEnrolled));
        assert_eq!(availability(-5), Err(BiometricError::NotEnrolled));
        for unsupported in [-6, -34018, -25291, -4] {
            assert_eq!(availability(unsupported), Err(BiometricError::NotAvailable));
            assert!(!supported(unsupported));
        }
        for unknown in [-11, -12, -1, 1, -25300, -50] {
            assert_eq!(availability(unknown), Err(BiometricError::Failed(unknown)));
            assert!(!supported(unknown));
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
