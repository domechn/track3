//! macOS keychain item for the sync root key (docs/sync-biometric-unlock.md).
//!
//! This file compiles only for macOS. Native prompt behavior needs the signed-Mac manual checks
//! in the document; the Linux development host cannot run them.
//!
//! There are two modes, and the keychain decides which one a build gets (`mode`):
//!
//! - Strong: a generic password in the data protection keychain, never iCloud (`kSecAttrSynchronizable`
//!   is false), `kSecAttrAccessibleWhenUnlockedThisDeviceOnly` behind a user-presence access control. The
//!   system asks for Touch ID, or the login password as its own fallback, before any process gets the key.
//!   That keychain needs an application identifier entitlement, so only a properly signed build has it.
//! - App-gated: a build without the entitlement (the ad-hoc signed release, `tauri dev`) gets
//!   errSecMissingEntitlement there. It keeps the key as a generic password in the login keychain instead
//!   and asks for Touch ID itself, with `LAContext`, before every read. The keychain does not enforce that
//!   check: other software running as the same user can ask the login keychain for the item. This is the
//!   weaker variant and the settings row says so.
//!
//! The two items have different service names, so an item is only ever read by the mode that wrote it.
//! A build that has the strong mode never reads or writes the login keychain item unless a strong
//! operation proves this build lacks the entitlement. It otherwise only deletes the login item.
//!
//! The framework symbols are declared by hand so that no dependency is added. The one symbol newer
//! than the oldest macOS the app starts on is looked up at run time instead of being linked.

use crate::sync_biometric::{
    app_gated_read_result, cleanup_delete_result, keychain_result, probe_mode, prompt_result,
    store_delete_result, strong_op_fallback, supported, wait_for_prompt, BiometricError,
    BiometricStep, KeychainMode, ERR_SEC_DECODE, ERR_SEC_ITEM_NOT_FOUND,
    ERR_SEC_MISSING_ENTITLEMENT, ERR_SEC_NOT_AVAILABLE, ERR_SEC_PARAM, LA_BIOMETRY_NOT_AVAILABLE,
    ROOT_KEY_LENGTH, TASK_FAILED,
};
use std::ffi::{c_char, c_void, CStr};
use std::sync::{mpsc, OnceLock};
use std::time::Duration;
use std::{mem, ptr};

type Ref = *const c_void;

const SERVICE: &str = "dev.track3.sync.biometric";
// The app-gated item. `security find-generic-password -s dev.track3.sync.biometric.login` shows it.
const LOGIN_SERVICE: &str = "dev.track3.sync.biometric.login";
const ACCOUNT: &str = "sync-root-key";
const PROBE_ACCOUNT: &str = "entitlement-probe";
const UTF8: u32 = 0x0800_0100;
// kSecAccessControlUserPresence: biometrics or the device password, and it survives a fingerprint change.
const USER_PRESENCE: usize = 1 << 0;
// LAPolicyDeviceOwnerAuthenticationWithBiometrics
const BIOMETRIC_POLICY: isize = 1;
// LAPolicyDeviceOwnerAuthentication: biometrics, or the login password as the system's own fallback. It
// accepts what kSecAccessControlUserPresence accepts, so both modes ask the user for the same thing.
const OWNER_POLICY: isize = 2;
// errSecInteractionNotAllowed: the keychain is locked and the query may not show a dialog.
const ERR_SEC_INTERACTION_NOT_ALLOWED: i32 = -25308;
const PROMPT_TIMEOUT: Duration = Duration::from_secs(120);
static LOCAL_AUTHENTICATION: OnceLock<usize> = OnceLock::new();
// Block ABI: the descriptor carries a type signature.
const BLOCK_HAS_SIGNATURE: i32 = 1 << 30;
// The Objective-C type encoding of `void (^)(BOOL, NSError *)`. BOOL is `bool` on arm64 and `signed char` on x86_64.
#[cfg(target_arch = "aarch64")]
const REPLY_SIGNATURE: &CStr = c"v20@?0B8@12";
#[cfg(not(target_arch = "aarch64"))]
const REPLY_SIGNATURE: &CStr = c"v20@?0c8@12";

#[repr(C)]
struct CallBacks {
    _opaque: [u8; 0],
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFTypeDictionaryKeyCallBacks: CallBacks;
    static kCFTypeDictionaryValueCallBacks: CallBacks;
    static kCFBooleanTrue: Ref;
    static kCFBooleanFalse: Ref;
    fn CFDictionaryCreateMutable(
        allocator: Ref,
        capacity: isize,
        keys: *const CallBacks,
        values: *const CallBacks,
    ) -> *mut c_void;
    fn CFDictionarySetValue(dictionary: *mut c_void, key: Ref, value: Ref);
    fn CFStringCreateWithBytes(
        allocator: Ref,
        bytes: *const u8,
        length: isize,
        encoding: u32,
        external: u8,
    ) -> Ref;
    fn CFDataCreate(allocator: Ref, bytes: *const u8, length: isize) -> Ref;
    fn CFDataGetLength(data: Ref) -> isize;
    fn CFDataGetBytePtr(data: Ref) -> *const u8;
    fn CFDataGetTypeID() -> usize;
    fn CFGetTypeID(value: Ref) -> usize;
    fn CFRelease(value: Ref);
}

#[link(name = "Security", kind = "framework")]
extern "C" {
    static kSecClass: Ref;
    static kSecClassGenericPassword: Ref;
    static kSecAttrService: Ref;
    static kSecAttrAccount: Ref;
    static kSecAttrSynchronizable: Ref;
    static kSecAttrAccessControl: Ref;
    static kSecAttrAccessibleWhenUnlockedThisDeviceOnly: Ref;
    static kSecUseAuthenticationContext: Ref;
    static kSecUseAuthenticationUI: Ref;
    static kSecUseAuthenticationUISkip: Ref;
    static kSecValueData: Ref;
    static kSecReturnData: Ref;
    static kSecMatchLimit: Ref;
    static kSecMatchLimitOne: Ref;
    fn SecAccessControlCreateWithFlags(
        allocator: Ref,
        protection: Ref,
        flags: usize,
        error: *mut Ref,
    ) -> Ref;
    fn SecItemAdd(attributes: Ref, result: *mut Ref) -> i32;
    fn SecItemCopyMatching(query: Ref, result: *mut Ref) -> i32;
    fn SecItemDelete(query: Ref) -> i32;
}

extern "C" {
    // The class of a block that lives on the stack; libSystem exports it and the callee copies the block.
    static _NSConcreteStackBlock: [Ref; 32];
}

#[link(name = "objc")]
extern "C" {
    fn objc_getClass(name: *const c_char) -> Ref;
    fn sel_registerName(name: *const c_char) -> Ref;
    fn objc_msgSend();
    fn objc_autoreleasePoolPush() -> Ref;
    fn objc_autoreleasePoolPop(pool: Ref);
}

/// A Core Foundation object this code owns one reference to.
struct Owned(Ref);

impl Drop for Owned {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CFRelease(self.0) };
        }
    }
}

unsafe fn string(text: &str) -> Owned {
    Owned(CFStringCreateWithBytes(
        ptr::null(),
        text.as_ptr(),
        text.len() as isize,
        UTF8,
        0,
    ))
}

/// The dictionary that names the item. Each operation adds its own keys.
struct Query(Owned);

impl Query {
    /// The item of one mode. `None` for the strong item on a macOS without the data protection keychain
    /// (before 10.15). Without `kSecUseDataProtectionKeychain` the query goes to the login keychain.
    unsafe fn item(mode: KeychainMode) -> Option<Self> {
        Self::named_item(mode, ACCOUNT)
    }

    unsafe fn named_item(mode: KeychainMode, account_name: &str) -> Option<Self> {
        let strong = mode == KeychainMode::Strong;
        let data_protection = libc::dlsym(
            libc::RTLD_DEFAULT,
            c"kSecUseDataProtectionKeychain".as_ptr(),
        ) as *const Ref;
        if strong && data_protection.is_null() {
            return None;
        }
        let query = Self(Owned(CFDictionaryCreateMutable(
            ptr::null(),
            0,
            ptr::addr_of!(kCFTypeDictionaryKeyCallBacks),
            ptr::addr_of!(kCFTypeDictionaryValueCallBacks),
        ) as Ref));
        let service = string(if strong { SERVICE } else { LOGIN_SERVICE });
        let account = string(account_name);
        if query.0 .0.is_null() || service.0.is_null() || account.0.is_null() {
            return None;
        }
        query.set(kSecClass, kSecClassGenericPassword);
        query.set(kSecAttrService, service.0);
        query.set(kSecAttrAccount, account.0);
        if strong {
            query.set(kSecAttrSynchronizable, kCFBooleanFalse);
            query.set(*data_protection, kCFBooleanTrue);
        }
        Some(query)
    }

    unsafe fn set(&self, key: Ref, value: Ref) {
        CFDictionarySetValue(self.0 .0 as *mut c_void, key, value);
    }

    fn dictionary(&self) -> Ref {
        self.0 .0
    }
}

unsafe fn selector(name: &std::ffi::CStr) -> Ref {
    sel_registerName(name.as_ptr())
}

/// `[LAContext new]`, or null when LocalAuthentication cannot be loaded. The caller releases it.
unsafe fn new_context() -> Ref {
    let handle = *LOCAL_AUTHENTICATION.get_or_init(|| unsafe {
        libc::dlopen(
            c"/System/Library/Frameworks/LocalAuthentication.framework/LocalAuthentication"
                .as_ptr(),
            libc::RTLD_LAZY,
        ) as usize
    });
    if handle == 0 {
        return ptr::null();
    }
    let class = objc_getClass(c"LAContext".as_ptr());
    if class.is_null() {
        return ptr::null();
    }
    let send: unsafe extern "C" fn(Ref, Ref) -> Ref =
        mem::transmute(objc_msgSend as unsafe extern "C" fn());
    send(class, selector(c"new"))
}

unsafe fn release(object: Ref) {
    let send: unsafe extern "C" fn(Ref, Ref) =
        mem::transmute(objc_msgSend as unsafe extern "C" fn());
    send(object, selector(c"release"));
}

/// The LAError code from `canEvaluatePolicy:error:` for biometrics, or 0 when they are set up.
unsafe fn biometric_status() -> i32 {
    let pool = objc_autoreleasePoolPush();
    let context = new_context();
    let mut status = LA_BIOMETRY_NOT_AVAILABLE;
    if !context.is_null() {
        let can_evaluate: unsafe extern "C" fn(Ref, Ref, isize, *mut Ref) -> u8 =
            mem::transmute(objc_msgSend as unsafe extern "C" fn());
        let mut error: Ref = ptr::null();
        if can_evaluate(
            context,
            selector(c"canEvaluatePolicy:error:"),
            BIOMETRIC_POLICY,
            &mut error,
        ) != 0
        {
            status = 0;
        } else if !error.is_null() {
            let code: unsafe extern "C" fn(Ref, Ref) -> isize =
                mem::transmute(objc_msgSend as unsafe extern "C" fn());
            status = code(error, selector(c"code")) as i32;
        }
        release(context);
    }
    objc_autoreleasePoolPop(pool);
    status
}

/// A read may report "not found" on an unentitled ad-hoc build, so probe write capability by
/// deleting a separate, normally absent account. The real key item is never named or read here.
unsafe fn keychain_probe() -> i32 {
    let Some(query) = Query::named_item(KeychainMode::Strong, PROBE_ACCOUNT) else {
        return ERR_SEC_MISSING_ENTITLEMENT;
    };
    SecItemDelete(query.dictionary())
}

/// The strong mode whenever this build may use the data protection keychain, else the app-gated one.
unsafe fn mode() -> Result<KeychainMode, i32> {
    probe_mode(keychain_probe())
}

/// Whether the login keychain answers. This runs at every launch, also with the feature off, so the
/// query must not show the "unlock keychain" dialog of a locked login keychain. A locked keychain still
/// counts as answering: the read after Track3's prompt is where macOS may ask for its password.
unsafe fn login_keychain_status() -> i32 {
    let Some(query) = Query::item(KeychainMode::AppGated) else {
        return ERR_SEC_PARAM;
    };
    query.set(kSecUseAuthenticationUI, kSecUseAuthenticationUISkip);
    query.set(kSecMatchLimit, kSecMatchLimitOne);
    SecItemCopyMatching(query.dictionary(), ptr::null_mut())
}

#[repr(C)]
struct BlockDescriptor {
    reserved: usize,
    size: usize,
    signature: *const c_char,
}

// Read-only, and the signature points at a constant.
unsafe impl Sync for BlockDescriptor {}

/// The reply block of `evaluatePolicy:localizedReason:reply:`, laid out as the block ABI defines it.
/// It has no copy or dispose helper: the one captured value is a plain pointer, to a boxed `Sender`
/// that the reply owns and frees.
#[repr(C)]
struct ReplyBlock {
    isa: Ref,
    flags: i32,
    reserved: i32,
    invoke: unsafe extern "C" fn(*const ReplyBlock, u8, Ref),
    descriptor: *const BlockDescriptor,
    result: *mut mpsc::Sender<i32>,
}

static REPLY_DESCRIPTOR: BlockDescriptor = BlockDescriptor {
    reserved: 0,
    size: mem::size_of::<ReplyBlock>(),
    signature: REPLY_SIGNATURE.as_ptr(),
};

/// Runs on a LocalAuthentication queue. Sends 0 only for a confirmed user, else a non-zero LAError code.
unsafe extern "C" fn prompt_reply(block: *const ReplyBlock, success: u8, error: Ref) {
    let mut status = LA_BIOMETRY_NOT_AVAILABLE;
    if success != 0 {
        status = 0;
    } else if !error.is_null() {
        let code: unsafe extern "C" fn(Ref, Ref) -> isize =
            mem::transmute(objc_msgSend as unsafe extern "C" fn());
        let reported = code(error, selector(c"code")) as i32;
        if reported != 0 {
            status = reported;
        }
    }
    // The reply is called exactly once, so this takes the box back exactly once. The channel stays alive
    // until `send` has returned on this thread, whatever the waiting thread has dropped by then.
    let sender = Box::from_raw((*block).result);
    let _ = sender.send(status);
}

/// Track3's own prompt for the app-gated mode: Touch ID, or the login password as the system's fallback.
/// Waits at most 120 seconds. Returns 0 only when the system confirmed the user.
unsafe fn confirm_user(reason: &str) -> Result<i32, BiometricError> {
    let pool = objc_autoreleasePoolPush();
    let context = new_context();
    let text = string(reason);
    let mut status = LA_BIOMETRY_NOT_AVAILABLE;
    if !context.is_null() && !text.0.is_null() {
        let (sender, receiver) = mpsc::channel();
        let block = ReplyBlock {
            isa: ptr::addr_of!(_NSConcreteStackBlock) as Ref,
            flags: BLOCK_HAS_SIGNATURE,
            reserved: 0,
            invoke: prompt_reply,
            descriptor: &REPLY_DESCRIPTOR,
            result: Box::into_raw(Box::new(sender)),
        };
        let evaluate: unsafe extern "C" fn(Ref, Ref, isize, Ref, *const ReplyBlock) =
            mem::transmute(objc_msgSend as unsafe extern "C" fn());
        evaluate(
            context,
            selector(c"evaluatePolicy:localizedReason:reply:"),
            OWNER_POLICY,
            text.0,
            &block,
        );
        // The reply owns the boxed sender, so nothing on this stack is used by the LocalAuthentication thread.
        let result = wait_for_prompt(&receiver, PROMPT_TIMEOUT);
        if result.is_err() {
            let invalidate: unsafe extern "C" fn(Ref, Ref) =
                mem::transmute(objc_msgSend as unsafe extern "C" fn());
            invalidate(context, selector(c"invalidate"));
        }
        release(context);
        objc_autoreleasePoolPop(pool);
        return result;
    }
    if !context.is_null() {
        release(context);
    }
    objc_autoreleasePoolPop(pool);
    Ok(status)
}

/// Copies the item's 32 bytes into `output`. The caller has put its authentication keys into the query.
unsafe fn read(query: &Query, output: &mut [u8; ROOT_KEY_LENGTH]) -> i32 {
    query.set(kSecReturnData, kCFBooleanTrue);
    query.set(kSecMatchLimit, kSecMatchLimitOne);
    let mut found: Ref = ptr::null();
    let status = SecItemCopyMatching(query.dictionary(), &mut found);
    let found = Owned(found);
    if status != 0 {
        return status;
    }
    if found.0.is_null()
        || CFGetTypeID(found.0) != CFDataGetTypeID()
        || CFDataGetLength(found.0) != ROOT_KEY_LENGTH as isize
    {
        return ERR_SEC_DECODE;
    }
    ptr::copy_nonoverlapping(
        CFDataGetBytePtr(found.0),
        output.as_mut_ptr(),
        ROOT_KEY_LENGTH,
    );
    0
}

/// Deletes the item of one mode. A missing item is success.
unsafe fn delete(mode: KeychainMode) -> i32 {
    let Some(query) = Query::item(mode) else {
        return 0;
    };
    match SecItemDelete(query.dictionary()) {
        ERR_SEC_ITEM_NOT_FOUND => 0,
        status => status,
    }
}

pub fn sync_key_mode() -> KeychainMode {
    unsafe { mode().unwrap_or(KeychainMode::Strong) }
}

pub fn sync_key_status() -> i32 {
    unsafe {
        let status = biometric_status();
        // With neither keychain usable the setting stays hidden.
        if supported(status) {
            match mode() {
                Err(code) => {
                    eprintln!(
                        "Biometric keychain status step, code {code} (data protection probe)"
                    );
                    return code;
                }
                Ok(KeychainMode::AppGated) => {
                    let login = login_keychain_status();
                    if !matches!(
                        login,
                        0 | ERR_SEC_ITEM_NOT_FOUND | ERR_SEC_INTERACTION_NOT_ALLOWED
                    ) {
                        eprintln!("Biometric keychain status step, code {login} (login keychain)");
                        return login;
                    }
                }
                Ok(KeychainMode::Strong) => {}
            }
        }
        status
    }
}

/// Replaces the item in one mode. The caller may retry once in app-gated mode on -34018.
unsafe fn store_in_mode(
    mode: KeychainMode,
    key: &[u8; ROOT_KEY_LENGTH],
) -> Result<(), (BiometricStep, i32)> {
    // Replace, never update: an older item of this mode would make SecItemAdd fail as a duplicate, an
    // item of the other mode would be a second copy of the key, and a login keychain item written by
    // an earlier build is tied to that build's signature.
    let active = delete(mode);
    if strong_op_fallback(mode, active).is_some() {
        // The login item is the next attempt's active item; delete it there, once.
        return Err((BiometricStep::Delete, active));
    }
    let other = delete(if mode == KeychainMode::Strong {
        KeychainMode::AppGated
    } else {
        KeychainMode::Strong
    });
    if other != 0 {
        eprintln!("Biometric keychain delete step, code {other} (other mode)");
    }
    store_delete_result(active, other).map_err(|code| (BiometricStep::Delete, code))?;
    let Some(query) = Query::item(mode) else {
        return Err((BiometricStep::Store, ERR_SEC_MISSING_ENTITLEMENT));
    };
    let data = Owned(CFDataCreate(ptr::null(), key.as_ptr(), key.len() as isize));
    if data.0.is_null() {
        return Err((BiometricStep::Store, ERR_SEC_PARAM));
    }
    // The access control exists only in the data protection keychain. The login keychain item gets the
    // default access list: this build's own code signature.
    let access = Owned(match mode {
        KeychainMode::Strong => SecAccessControlCreateWithFlags(
            ptr::null(),
            kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            USER_PRESENCE,
            ptr::null_mut(),
        ),
        KeychainMode::AppGated => ptr::null(),
    });
    if mode == KeychainMode::Strong {
        if access.0.is_null() {
            return Err((BiometricStep::Store, ERR_SEC_PARAM));
        }
        query.set(kSecAttrAccessControl, access.0);
    }
    query.set(kSecValueData, data.0);
    let status = SecItemAdd(query.dictionary(), ptr::null_mut());
    if status == 0 {
        Ok(())
    } else {
        Err((BiometricStep::Store, status))
    }
}

pub fn sync_key_store(key: &[u8; ROOT_KEY_LENGTH]) -> Result<(), BiometricError> {
    unsafe {
        let mode = mode().map_err(|code| {
            keychain_result(code)
                .err()
                .unwrap_or(BiometricError::Failed(code))
                .at(BiometricStep::Store, code)
        })?;
        let result = store_in_mode(mode, key);
        let result = match result {
            Err((_, code)) if strong_op_fallback(mode, code).is_some() => {
                store_in_mode(KeychainMode::AppGated, key)
            }
            other => other,
        };
        result.map_err(|(step, code)| {
            keychain_result(code)
                .err()
                .unwrap_or(BiometricError::Failed(code))
                .at(step, code)
        })
    }
}

/// The keychain shows the system prompt itself while it reads the item.
unsafe fn load_strong(reason: &str, output: &mut [u8; ROOT_KEY_LENGTH]) -> i32 {
    let Some(query) = Query::item(KeychainMode::Strong) else {
        return ERR_SEC_MISSING_ENTITLEMENT;
    };
    let pool = objc_autoreleasePoolPush();
    let context = new_context();
    let text = string(reason);
    let mut status = ERR_SEC_NOT_AVAILABLE;
    if !context.is_null() && !text.0.is_null() {
        let set_reason: unsafe extern "C" fn(Ref, Ref, Ref) =
            mem::transmute(objc_msgSend as unsafe extern "C" fn());
        set_reason(context, selector(c"setLocalizedReason:"), text.0);
        query.set(kSecUseAuthenticationContext, context);
        status = read(&query, output);
    }
    if !context.is_null() {
        release(context);
    }
    objc_autoreleasePoolPop(pool);
    status
}

/// The login keychain does not ask for the user, so Track3 does, and only then touches the item. A
/// cancelled, failed or locked-out prompt ends here without a keychain call.
unsafe fn load_app_gated(
    reason: &str,
    output: &mut [u8; ROOT_KEY_LENGTH],
) -> Result<(), BiometricError> {
    let raw = confirm_user(reason).map_err(|error| error.at(BiometricStep::Prompt, TASK_FAILED))?;
    prompt_result(raw).map_err(|error| error.at(BiometricStep::Prompt, raw))?;
    let Some(query) = Query::item(KeychainMode::AppGated) else {
        return Err(BiometricError::Unreadable.at(BiometricStep::Load, ERR_SEC_PARAM));
    };
    // After an update macOS may show its own "Track3 wants to use your confidential information" dialog
    // here, or refuse. Whatever fails is reported as unreadable and the item is left alone.
    let status = read(&query, output);
    app_gated_read_result(status).map_err(|error| error.at(BiometricStep::Load, status))
}

/// Blocks until the user answers the system prompt. Call it off the main thread.
pub fn sync_key_load(
    reason: &str,
    output: &mut [u8; ROOT_KEY_LENGTH],
) -> Result<(), BiometricError> {
    unsafe {
        match mode().map_err(|code| {
            keychain_result(code)
                .err()
                .unwrap_or(BiometricError::Failed(code))
                .at(BiometricStep::Load, code)
        })? {
            KeychainMode::AppGated => load_app_gated(reason, output),
            KeychainMode::Strong => {
                let status = load_strong(reason, output);
                if strong_op_fallback(KeychainMode::Strong, status).is_some() {
                    return load_app_gated(reason, output);
                }
                if status == ERR_SEC_ITEM_NOT_FOUND {
                    // An item left by an ad-hoc build is not read by this build. The switch goes off
                    // with "no longer on this device", so the weaker copy must not stay behind.
                    delete(KeychainMode::AppGated);
                }
                keychain_result(status).map_err(|error| error.at(BiometricStep::Load, status))
            }
        }
    }
}

/// Removes the items of both modes, whichever one this build uses.
pub fn sync_key_delete() -> i32 {
    unsafe {
        let probe = mode();
        let strong = delete(KeychainMode::Strong);
        let app_gated = delete(KeychainMode::AppGated);
        cleanup_delete_result(probe, strong, app_gated)
    }
}
