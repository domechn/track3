//! macOS keychain item for the sync root key (docs/sync-biometric-unlock.md).
//!
//! This file compiles only for macOS. It has not been built or run on the Linux development host or on
//! a real Mac; treat it as unverified until the manual checks in the document pass.
//!
//! The item is a generic password in the data protection keychain: never the login keychain file and
//! never iCloud (`kSecAttrSynchronizable` is false). It is `kSecAttrAccessibleWhenUnlockedThisDeviceOnly`
//! behind a user-presence access control, so reading it needs Touch ID, or the login password as the
//! system's own fallback. That keychain needs an application identifier entitlement. A build without
//! one (the ad-hoc signed release, `tauri dev`) gets errSecMissingEntitlement and the setting stays hidden.
//!
//! The framework symbols are declared by hand so that no dependency is added. The one symbol newer
//! than the oldest macOS the app starts on is looked up at run time instead of being linked.

use crate::sync_biometric::{
    supported, ERR_SEC_DECODE, ERR_SEC_ITEM_NOT_FOUND, ERR_SEC_MISSING_ENTITLEMENT,
    ERR_SEC_NOT_AVAILABLE, ERR_SEC_PARAM, LA_BIOMETRY_NOT_AVAILABLE, ROOT_KEY_LENGTH,
};
use std::ffi::{c_char, c_void};
use std::{mem, ptr};

type Ref = *const c_void;

const SERVICE: &str = "dev.track3.sync.biometric";
const ACCOUNT: &str = "sync-root-key";
const UTF8: u32 = 0x0800_0100;
// kSecAccessControlUserPresence: biometrics or the device password, and it survives a fingerprint change.
const USER_PRESENCE: usize = 1 << 0;
// LAPolicyDeviceOwnerAuthenticationWithBiometrics
const BIOMETRIC_POLICY: isize = 1;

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
    /// `None` on a macOS without the data protection keychain (before 10.15).
    unsafe fn item() -> Option<Self> {
        let data_protection = libc::dlsym(
            libc::RTLD_DEFAULT,
            c"kSecUseDataProtectionKeychain".as_ptr(),
        ) as *const Ref;
        if data_protection.is_null() {
            return None;
        }
        let query = Self(Owned(CFDictionaryCreateMutable(
            ptr::null(),
            0,
            ptr::addr_of!(kCFTypeDictionaryKeyCallBacks),
            ptr::addr_of!(kCFTypeDictionaryValueCallBacks),
        ) as Ref));
        let service = string(SERVICE);
        let account = string(ACCOUNT);
        if query.0 .0.is_null() || service.0.is_null() || account.0.is_null() {
            return None;
        }
        query.set(kSecClass, kSecClassGenericPassword);
        query.set(kSecAttrService, service.0);
        query.set(kSecAttrAccount, account.0);
        query.set(kSecAttrSynchronizable, kCFBooleanFalse);
        query.set(*data_protection, kCFBooleanTrue);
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
    libc::dlopen(
        c"/System/Library/Frameworks/LocalAuthentication.framework/LocalAuthentication".as_ptr(),
        libc::RTLD_LAZY,
    );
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

/// Asks the data protection keychain about the item without any prompt, to learn whether this build may use it.
unsafe fn keychain_probe() -> i32 {
    let Some(query) = Query::item() else {
        return ERR_SEC_MISSING_ENTITLEMENT;
    };
    query.set(kSecUseAuthenticationUI, kSecUseAuthenticationUISkip);
    query.set(kSecMatchLimit, kSecMatchLimitOne);
    SecItemCopyMatching(query.dictionary(), ptr::null_mut())
}

pub fn sync_key_status() -> i32 {
    unsafe {
        let status = biometric_status();
        if supported(status) && keychain_probe() == ERR_SEC_MISSING_ENTITLEMENT {
            return ERR_SEC_MISSING_ENTITLEMENT;
        }
        status
    }
}

pub fn sync_key_store(key: &[u8; ROOT_KEY_LENGTH]) -> i32 {
    unsafe {
        let Some(query) = Query::item() else {
            return ERR_SEC_MISSING_ENTITLEMENT;
        };
        // An older item would make SecItemAdd fail as a duplicate.
        let deleted = SecItemDelete(query.dictionary());
        if deleted != 0 && deleted != ERR_SEC_ITEM_NOT_FOUND {
            return deleted;
        }
        let access = Owned(SecAccessControlCreateWithFlags(
            ptr::null(),
            kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            USER_PRESENCE,
            ptr::null_mut(),
        ));
        let data = Owned(CFDataCreate(ptr::null(), key.as_ptr(), key.len() as isize));
        if access.0.is_null() || data.0.is_null() {
            return ERR_SEC_PARAM;
        }
        query.set(kSecAttrAccessControl, access.0);
        query.set(kSecValueData, data.0);
        SecItemAdd(query.dictionary(), ptr::null_mut())
    }
}

/// Blocks until the user answers the system prompt. Call it off the main thread.
pub fn sync_key_load(reason: &str, output: &mut [u8; ROOT_KEY_LENGTH]) -> i32 {
    unsafe {
        let Some(query) = Query::item() else {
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
            query.set(kSecReturnData, kCFBooleanTrue);
            query.set(kSecMatchLimit, kSecMatchLimitOne);
            let mut found: Ref = ptr::null();
            status = SecItemCopyMatching(query.dictionary(), &mut found);
            let found = Owned(found);
            if status == 0 {
                if !found.0.is_null()
                    && CFGetTypeID(found.0) == CFDataGetTypeID()
                    && CFDataGetLength(found.0) == ROOT_KEY_LENGTH as isize
                {
                    ptr::copy_nonoverlapping(
                        CFDataGetBytePtr(found.0),
                        output.as_mut_ptr(),
                        ROOT_KEY_LENGTH,
                    );
                } else {
                    status = ERR_SEC_DECODE;
                }
            }
        }
        if !context.is_null() {
            release(context);
        }
        objc_autoreleasePoolPop(pool);
        status
    }
}

pub fn sync_key_delete() -> i32 {
    unsafe {
        // Without the data protection keychain nothing can have been stored.
        let Some(query) = Query::item() else {
            return 0;
        };
        match SecItemDelete(query.dictionary()) {
            ERR_SEC_ITEM_NOT_FOUND | ERR_SEC_MISSING_ENTITLEMENT => 0,
            status => status,
        }
    }
}
