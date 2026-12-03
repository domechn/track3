import Foundation
import Darwin
import LocalAuthentication
import Security
import UIKit
import UniformTypeIdentifiers
import UserNotifications

private final class Track3PrivacyLock: NSObject {
    static let shared = Track3PrivacyLock()
    private let setting = "track3.ios.appLockEnabled"
    private let overlayTag = 0x74A3
    private var installed = false
    private var authenticating = false
    private var needsUnlock = false
    private var unlockGeneration = 0

    var enabled: Bool { UserDefaults.standard.bool(forKey: setting) }

    func autoRetryAllowed() -> Bool {
        let check = { !self.needsUnlock && UIApplication.shared.applicationState == .active }
        return Thread.isMainThread ? check() : DispatchQueue.main.sync(execute: check)
    }

    func install() {
        guard !installed else { return }
        installed = true
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(privacyCover), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(background), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(foreground), name: UIApplication.didBecomeActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(windowVisible), name: UIWindow.didBecomeVisibleNotification, object: nil)
        if enabled {
            needsUnlock = true
            cover()
            if !windows.isEmpty && UIApplication.shared.applicationState == .active { authenticateForeground() }
        }
    }

    func setEnabled(_ value: Bool) {
        UserDefaults.standard.set(value, forKey: setting)
        if !value { DispatchQueue.main.async {
            self.needsUnlock = false
            if UIApplication.shared.applicationState == .active { self.uncover() }
        } }
    }

    private var windows: [UIWindow] {
        UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap { $0.windows }
            .filter { !$0.isHidden }
    }

    private func cover() {
        for window in windows where window.viewWithTag(overlayTag) == nil {
            let cover = UIView(frame: window.bounds)
            cover.tag = overlayTag
            cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            cover.backgroundColor = .systemBackground
            let stack = UIStackView()
            stack.axis = .vertical
            stack.alignment = .center
            stack.spacing = 18
            stack.translatesAutoresizingMaskIntoConstraints = false
            let title = UILabel()
            let chinese = Locale.preferredLanguages.first?.hasPrefix("zh") == true
            title.text = chinese ? "Track3 已锁定" : "Track3 is locked"
            title.font = .preferredFont(forTextStyle: .title2)
            let button = UIButton(type: .system)
            button.setTitle(chinese ? "解锁" : "Unlock", for: .normal)
            button.addTarget(self, action: #selector(retry), for: .touchUpInside)
            button.contentEdgeInsets = UIEdgeInsets(top: 12, left: 24, bottom: 12, right: 24)
            stack.addArrangedSubview(title)
            stack.addArrangedSubview(button)
            cover.addSubview(stack)
            NSLayoutConstraint.activate([
                stack.centerXAnchor.constraint(equalTo: cover.centerXAnchor),
                stack.centerYAnchor.constraint(equalTo: cover.centerYAnchor),
            ])
            window.addSubview(cover)
        }
    }

    private func uncover() {
        for window in windows { window.viewWithTag(overlayTag)?.removeFromSuperview() }
    }

    @objc private func privacyCover() { cover() }

    @objc private func background() {
        if enabled { unlockGeneration &+= 1; needsUnlock = true; cover() }
    }

    @objc private func foreground() {
        if enabled && needsUnlock { cover(); authenticateForeground() }
        else { uncover() }
    }

    @objc private func windowVisible() {
        if enabled && needsUnlock {
            cover()
            if UIApplication.shared.applicationState == .active { authenticateForeground() }
        } else if UIApplication.shared.applicationState != .active {
            cover()
        }
    }

    @objc private func retry() { authenticateForeground() }

    private func authenticateForeground() {
        guard enabled && !authenticating && !windows.isEmpty else { return }
        authenticating = true
        let generation = unlockGeneration
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
            authenticating = false
            setEnabled(false)
            showUnavailableAlert()
            return
        }
        let chinese = Locale.preferredLanguages.first?.hasPrefix("zh") == true
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: chinese ? "解锁 Track3" : "Unlock Track3") { success, _ in
            DispatchQueue.main.async {
                self.authenticating = false
                if success && self.enabled && generation == self.unlockGeneration {
                    self.needsUnlock = false
                    self.uncover()
                } else if self.enabled && generation != self.unlockGeneration && UIApplication.shared.applicationState == .active {
                    self.authenticateForeground()
                }
            }
        }
    }

    private func showUnavailableAlert() {
        let chinese = Locale.preferredLanguages.first?.hasPrefix("zh") == true
        let alert = UIAlertController(
            title: chinese ? "设备锁定不可用" : "Device lock unavailable",
            message: chinese ? "请在 iOS 设置中启用设备密码，然后重新开启 Track3 锁定。" : "Set a device passcode in iOS Settings, then turn Track3 lock on again.",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: chinese ? "好" : "OK", style: .default))
        DispatchQueue.main.async {
            guard let root = self.windows.first(where: { $0.isKeyWindow })?.rootViewController else { return }
            root.present(alert, animated: true)
        }
    }
}

private enum Track3Keychain {
    static let service = "dev.track3.ios.encryption"
    static let account = "master-key"

    #if targetEnvironment(simulator)
    static var simulatorKeyURL: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent(".track3-simulator-key")
    }

    static func readSimulatorKey() -> Data? {
        try? Data(contentsOf: simulatorKeyURL)
    }

    static func writeSimulatorKey(_ data: Data) -> Bool {
        let url = simulatorKeyURL
        var staged = url.deletingLastPathComponent().appendingPathComponent(UUID().uuidString)
        do {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: staged, options: .atomic)
            try FileManager.default.setAttributes(
                [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
                ofItemAtPath: staged.path
            )
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try staged.setResourceValues(values)
            let status = staged.path.withCString { old in
                url.path.withCString { new in rename(old, new) }
            }
            guard status == 0 else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }
            return true
        } catch {
            try? FileManager.default.removeItem(at: staged)
            return false
        }
    }
    #endif

    static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }
}

@_cdecl("track3_ios_keychain_read")
public func track3IOSKeychainRead(_ output: UnsafeMutablePointer<UInt8>?, _ capacity: Int32) -> Int32 {
    guard let output, capacity > 0 else { return -2 }
    #if targetEnvironment(simulator)
    if FileManager.default.fileExists(atPath: Track3Keychain.simulatorKeyURL.path) {
        guard let data = Track3Keychain.readSimulatorKey() else { return Int32(errSecInteractionNotAllowed) }
        guard data.count <= Int(capacity) else { return -2 }
        for (index, byte) in data.enumerated() { output[index] = byte }
        return Int32(data.count)
    }
    #endif
    var query = Track3Keychain.query
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    #if targetEnvironment(simulator)
    if status == errSecMissingEntitlement { return -1 }
    #endif
    if status == errSecItemNotFound { return -1 }
    guard status == errSecSuccess else { return Int32(status) }
    guard let data = result as? Data, data.count <= Int(capacity) else { return -2 }
    for (index, byte) in data.enumerated() { output[index] = byte }
    return Int32(data.count)
}

@_cdecl("track3_ios_keychain_write")
public func track3IOSKeychainWrite(_ input: UnsafePointer<UInt8>?, _ length: Int32) -> Int32 {
    guard let input, length > 0 else { return -2 }
    let data = Data(bytes: input, count: Int(length))
    #if targetEnvironment(simulator)
    if FileManager.default.fileExists(atPath: Track3Keychain.simulatorKeyURL.path) {
        return Track3Keychain.writeSimulatorKey(data) ? 0 : Int32(errSecMissingEntitlement)
    }
    #endif
    let status = SecItemUpdate(Track3Keychain.query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
    if status == errSecSuccess { return Int32(errSecSuccess) }
    #if targetEnvironment(simulator)
    if status == errSecMissingEntitlement {
        return Track3Keychain.writeSimulatorKey(data) ? 0 : Int32(status)
    }
    #endif
    guard status == errSecItemNotFound else { return Int32(status) }
    var query = Track3Keychain.query
    query[kSecValueData as String] = data
    query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let addStatus = SecItemAdd(query as CFDictionary, nil)
    #if targetEnvironment(simulator)
    if addStatus == errSecMissingEntitlement {
        return Track3Keychain.writeSimulatorKey(data) ? 0 : Int32(addStatus)
    }
    #endif
    return Int32(addStatus)
}

@_cdecl("track3_ios_keychain_delete")
public func track3IOSKeychainDelete() -> Bool {
    #if targetEnvironment(simulator)
    if FileManager.default.fileExists(atPath: Track3Keychain.simulatorKeyURL.path) {
        do {
            try FileManager.default.removeItem(at: Track3Keychain.simulatorKeyURL)
            return true
        } catch { return false }
    }
    #endif
    let status = SecItemDelete(Track3Keychain.query as CFDictionary)
    return status == errSecSuccess || status == errSecItemNotFound
}

// Biometric sync unlock (docs/sync-biometric-unlock.md). The sync root key is a separate keychain item:
// this device only, never iCloud, readable only while unlocked and after Face ID, Touch ID or the device
// passcode. There is no simulator file fallback: without the keychain the feature reports "not available".
private enum Track3SyncKey {
    static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "dev.track3.ios.sync-biometric",
         kSecAttrAccount as String: "sync-root-key",
         kSecAttrSynchronizable as String: false]
    }
}

/// 0 when biometrics are set up, an LAError code when they are not, or errSecMissingEntitlement when
/// this build cannot use the keychain (an unsigned simulator build).
@_cdecl("track3_ios_sync_key_status")
public func track3IOSSyncKeyStatus() -> Int32 {
    var error: NSError?
    let ready = LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
    let status = ready ? 0 : Int32(error?.code ?? LAError.Code.biometryNotAvailable.rawValue)
    var probe = Track3SyncKey.query
    probe[kSecMatchLimit as String] = kSecMatchLimitOne
    probe[kSecUseAuthenticationUI as String] = kSecUseAuthenticationUISkip
    if SecItemCopyMatching(probe as CFDictionary, nil) == errSecMissingEntitlement { return Int32(errSecMissingEntitlement) }
    return status
}

@_cdecl("track3_ios_sync_key_store")
public func track3IOSSyncKeyStore(_ input: UnsafePointer<UInt8>?, _ length: Int32) -> Int32 {
    guard let input, length == 32 else { return Int32(errSecParam) }
    // User presence: Face ID, Touch ID or the passcode, and the item survives a change of enrolled biometrics.
    guard let access = SecAccessControlCreateWithFlags(
        nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, .userPresence, nil
    ) else { return Int32(errSecParam) }
    // An older item would make SecItemAdd fail as a duplicate.
    let deleted = SecItemDelete(Track3SyncKey.query as CFDictionary)
    guard deleted == errSecSuccess || deleted == errSecItemNotFound else { return Int32(deleted) }
    var item = Track3SyncKey.query
    item[kSecAttrAccessControl as String] = access
    item[kSecValueData as String] = Data(bytes: input, count: 32)
    return Int32(SecItemAdd(item as CFDictionary, nil))
}

/// Blocks until the user answers the system prompt; Rust calls it off the main thread.
@_cdecl("track3_ios_sync_key_load")
public func track3IOSSyncKeyLoad(_ reason: UnsafePointer<CChar>?, _ output: UnsafeMutablePointer<UInt8>?, _ capacity: Int32) -> Int32 {
    guard let reason, let output, capacity == 32 else { return Int32(errSecParam) }
    let context = LAContext()
    context.localizedReason = String(cString: reason)
    var query = Track3SyncKey.query
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    query[kSecUseAuthenticationContext as String] = context
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    guard status == errSecSuccess else { return Int32(status) }
    guard let data = result as? Data, data.count == 32 else { return Int32(errSecDecode) }
    data.copyBytes(to: output, count: 32)
    return 0
}

@_cdecl("track3_ios_sync_key_delete")
public func track3IOSSyncKeyDelete() -> Int32 {
    let status = SecItemDelete(Track3SyncKey.query as CFDictionary)
    return status == errSecItemNotFound || status == errSecMissingEntitlement ? 0 : Int32(status)
}

@_cdecl("track3_ios_install_native")
public func track3IOSInstallNative() {
    DispatchQueue.main.async { Track3PrivacyLock.shared.install() }
}

@_cdecl("track3_ios_lock_enabled")
public func track3IOSLockEnabled() -> Bool {
    Track3PrivacyLock.shared.enabled
}

@_cdecl("track3_ios_auto_retry_allowed")
public func track3IOSAutoRetryAllowed() -> Bool {
    Track3PrivacyLock.shared.autoRetryAllowed()
}

@_cdecl("track3_ios_set_lock_enabled")
public func track3IOSSetLockEnabled(_ enabled: Bool) {
    Track3PrivacyLock.shared.setEnabled(enabled)
}

@_cdecl("track3_ios_authenticate")
public func track3IOSAuthenticate() -> Bool {
    let context = LAContext()
    var error: NSError?
    guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else { return false }
    let semaphore = DispatchSemaphore(value: 0)
    var approved = false
    let chinese = Locale.preferredLanguages.first?.hasPrefix("zh") == true
    context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: chinese ? "更改 Track3 锁定设置" : "Change Track3 lock settings") { success, _ in
        approved = success
        semaphore.signal()
    }
    guard semaphore.wait(timeout: .now() + 90) == .success else {
        context.invalidate()
        return false
    }
    return approved
}

@_cdecl("track3_ios_haptic")
public func track3IOSHaptic(_ kind: UInt8) {
    DispatchQueue.main.async {
        switch kind {
        case 1: UINotificationFeedbackGenerator().notificationOccurred(.success)
        case 2: UINotificationFeedbackGenerator().notificationOccurred(.error)
        default: UIImpactFeedbackGenerator(style: .light).impactOccurred()
        }
    }
}

@_cdecl("track3_ios_set_badge")
public func track3IOSSetBadge(_ count: Int32) {
    DispatchQueue.main.async {
        let badge = Int(max(0, count))
        if #available(iOS 16.0, *) {
            UNUserNotificationCenter.current().setBadgeCount(badge) { error in
                if let error { NSLog("Track3 badge update failed: %@", error.localizedDescription) }
            }
        } else {
            UIApplication.shared.applicationIconBadgeNumber = badge
        }
    }
}

@_cdecl("track3_ios_share_file")
public func track3IOSShareFile(_ path: UnsafePointer<CChar>) -> Bool {
    let source = URL(fileURLWithPath: String(cString: path))
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    let staged = folder.appendingPathComponent(source.lastPathComponent)
    do {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
        try FileManager.default.copyItem(at: source, to: staged)
    }
    catch {
        try? FileManager.default.removeItem(at: folder)
        return false
    }
    DispatchQueue.main.async {
        guard let window = UIApplication.shared.connectedScenes
            .compactMap({ $0 as? UIWindowScene })
            .flatMap({ $0.windows })
            .first(where: { $0.isKeyWindow }),
              let root = window.rootViewController else {
            try? FileManager.default.removeItem(at: folder)
            return
        }
        let controller = UIActivityViewController(activityItems: [staged], applicationActivities: nil)
        controller.completionWithItemsHandler = { _, _, _, _ in
            try? FileManager.default.removeItem(at: folder)
        }
        var presenter = root
        while let presented = presenter.presentedViewController { presenter = presented }
        if let popover = controller.popoverPresentationController {
            popover.sourceView = presenter.view
            popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 1, height: 1)
            popover.permittedArrowDirections = []
        }
        presenter.present(controller, animated: true)
    }
    return true
}

private final class Track3BackupFolder: NSObject, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
    static let shared = Track3BackupFolder()
    private var waiting: ((URL?) -> Void)?
    private var presentedPicker: UIDocumentPickerViewController?
    private var active: [Int32: URL] = [:]
    private var cleared: [Int32: URL] = [:]
    private let lock = NSLock()
    private func key(_ kind: Int32) -> String { "track3.ios.backupFolder.\(kind)" }

    func pick(_ kind: Int32) -> (Int32, URL?) {
        let semaphore = DispatchSemaphore(value: 0)
        var selected: URL?
        DispatchQueue.main.async {
            guard self.waiting == nil,
                  let root = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
                    .flatMap({ $0.windows }).first(where: { $0.isKeyWindow })?.rootViewController else {
                semaphore.signal()
                return
            }
            self.waiting = { url in selected = url; semaphore.signal() }
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder], asCopy: false)
            picker.delegate = self
            picker.presentationController?.delegate = self
            self.presentedPicker = picker
            var presenter = root
            while let current = presenter.presentedViewController { presenter = current }
            guard !presenter.isBeingDismissed && presenter.view.window != nil else {
                self.finish(picker, nil)
                return
            }
            presenter.present(picker, animated: true) {
                picker.presentationController?.delegate = self
                if picker.presentingViewController == nil { self.finish(picker, nil) }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
                if picker.presentingViewController == nil { self.finish(picker, nil) }
            }
        }
        semaphore.wait()
        guard let url = selected else { return (-1, nil) }
        if kind == 0 && (url.lastPathComponent == "track3-backup" || url.deletingLastPathComponent().lastPathComponent == "track3-backup") {
            return (-4, nil)
        }
        guard url.startAccessingSecurityScopedResource() else { return (-2, nil) }
        do {
            let bookmark = try url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
            lock.lock()
            defer { lock.unlock() }
            if let old = active[kind] { old.stopAccessingSecurityScopedResource() }
            active[kind] = url
            cleared.removeValue(forKey: kind)
            UserDefaults.standard.set(bookmark, forKey: key(kind))
            return (0, url)
        } catch {
            url.stopAccessingSecurityScopedResource()
            return (-2, nil)
        }
    }

    func restore(_ kind: Int32) -> (Int32, URL?) {
        lock.lock()
        defer { lock.unlock() }
        if let url = active[kind] { return FileManager.default.fileExists(atPath: url.path) ? (0, url) : (-2, nil) }
        guard let bookmark = UserDefaults.standard.data(forKey: key(kind)) else { return (-1, nil) }
        do {
            var stale = false
            let url = try URL(resolvingBookmarkData: bookmark, options: [], relativeTo: nil, bookmarkDataIsStale: &stale)
            guard url.startAccessingSecurityScopedResource() else { return (-2, nil) }
            guard FileManager.default.fileExists(atPath: url.path) else {
                url.stopAccessingSecurityScopedResource()
                return (-2, nil)
            }
            if stale {
                do {
                    UserDefaults.standard.set(try url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil), forKey: key(kind))
                } catch {
                    url.stopAccessingSecurityScopedResource()
                    return (-2, nil)
                }
            }
            active[kind] = url
            return (0, url)
        } catch { return (-2, nil) }
    }

    func clear(_ kind: Int32) {
        _ = restore(kind)
        lock.lock()
        defer { lock.unlock() }
        let url = active.removeValue(forKey: kind)
        url?.stopAccessingSecurityScopedResource()
        cleared[kind] = url
        UserDefaults.standard.removeObject(forKey: key(kind))
    }

    func undoClear(_ kind: Int32) -> (Int32, URL?) {
        lock.lock()
        defer { lock.unlock() }
        guard let url = cleared[kind] else { return (-1, nil) }
        guard FileManager.default.fileExists(atPath: url.path),
              url.startAccessingSecurityScopedResource() else { return (-2, nil) }
        do {
            let bookmark = try url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
            active[kind] = url
            cleared.removeValue(forKey: kind)
            UserDefaults.standard.set(bookmark, forKey: key(kind))
            return (0, url)
        } catch {
            url.stopAccessingSecurityScopedResource()
            return (-2, nil)
        }
    }

    func useImportForAuto() -> Int32 {
        guard let url = restore(1).1 else { return -2 }
        guard url.lastPathComponent != "track3-backup" &&
              url.deletingLastPathComponent().lastPathComponent != "track3-backup" else { return -4 }
        // Auto and import each own one security-scope access until cleared or replaced.
        guard url.startAccessingSecurityScopedResource() else { return -2 }
        do {
            let bookmark = try url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
            lock.lock()
            defer { lock.unlock() }
            active.removeValue(forKey: 0)?.stopAccessingSecurityScopedResource()
            active[0] = url
            cleared.removeValue(forKey: 0)
            UserDefaults.standard.set(bookmark, forKey: key(0))
            return 0
        } catch {
            url.stopAccessingSecurityScopedResource()
            return -2
        }
    }

    private func finish(_ controller: UIDocumentPickerViewController, _ url: URL?) {
        guard presentedPicker === controller else { return }
        presentedPicker = nil
        let complete = waiting
        waiting = nil
        complete?(url)
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        finish(controller, urls.first)
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        finish(controller, nil)
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        guard let picker = presentationController.presentedViewController as? UIDocumentPickerViewController else { return }
        finish(picker, nil)
    }
}

private func track3WritePath(_ url: URL, _ output: UnsafeMutablePointer<UInt8>?, _ capacity: Int32) -> Int32 {
    let bytes = Array(url.path.utf8)
    guard let output, capacity > 0, bytes.count < Int(capacity) else { return -2 }
    for (index, byte) in bytes.enumerated() { output[index] = byte }
    return Int32(bytes.count)
}

@_cdecl("track3_ios_pick_backup_folder")
public func track3IOSPickBackupFolder(_ kind: Int32, _ output: UnsafeMutablePointer<UInt8>?, _ capacity: Int32) -> Int32 {
    let (status, url) = Track3BackupFolder.shared.pick(kind)
    guard let url else { return status }
    return track3WritePath(url, output, capacity)
}

@_cdecl("track3_ios_restore_backup_folder")
public func track3IOSRestoreBackupFolder(_ kind: Int32, _ output: UnsafeMutablePointer<UInt8>?, _ capacity: Int32) -> Int32 {
    let (status, url) = Track3BackupFolder.shared.restore(kind)
    guard let url else { return status }
    return track3WritePath(url, output, capacity)
}

@_cdecl("track3_ios_clear_backup_folder")
public func track3IOSClearBackupFolder(_ kind: Int32) {
    Track3BackupFolder.shared.clear(kind)
}

@_cdecl("track3_ios_undo_clear_backup_folder")
public func track3IOSUndoClearBackupFolder(_ kind: Int32, _ output: UnsafeMutablePointer<UInt8>?, _ capacity: Int32) -> Int32 {
    let (status, url) = Track3BackupFolder.shared.undoClear(kind)
    guard let url else { return status }
    return track3WritePath(url, output, capacity)
}

@_cdecl("track3_ios_use_import_backup_folder")
public func track3IOSUseImportBackupFolder() -> Int32 {
    Track3BackupFolder.shared.useImportForAuto()
}

@_cdecl("track3_ios_prepare_backup_folder")
public func track3IOSPrepareBackupFolder(_ path: UnsafePointer<CChar>) -> Int32 {
    let root = URL(fileURLWithPath: String(cString: path), isDirectory: true)
    let manager = FileManager.default
    guard manager.fileExists(atPath: root.path) else { return -2 }
    let deadline = Date().addingTimeInterval(90)
    let keys: Set<URLResourceKey> = [.isDirectoryKey, .isUbiquitousItemKey, .ubiquitousItemDownloadingStatusKey]
    func prepare(_ entry: URL) -> Int32 {
        let name = entry.lastPathComponent
        let placeholder = name.hasPrefix(".") && name.hasSuffix(".icloud")
        let logical = placeholder
            ? entry.deletingLastPathComponent().appendingPathComponent(String(name.dropFirst().dropLast(7))) : entry
        do {
            let values = try entry.resourceValues(forKeys: keys)
            if placeholder || (values.isDirectory != true && values.isUbiquitousItem == true && values.ubiquitousItemDownloadingStatus == .notDownloaded) {
                do {
                    try manager.startDownloadingUbiquitousItem(at: logical)
                } catch {
                    if placeholder { try manager.startDownloadingUbiquitousItem(at: entry) }
                    else { throw error }
                }
                repeat {
                    if Date() >= deadline { return -3 }
                    Thread.sleep(forTimeInterval: 0.25)
                    if !manager.fileExists(atPath: logical.path) { continue }
                    var fresh = URL(fileURLWithPath: logical.path, isDirectory: values.isDirectory == true)
                    fresh.removeAllCachedResourceValues()
                    let current = try fresh.resourceValues(forKeys: keys)
                    if current.ubiquitousItemDownloadingStatus == .current ||
                        current.ubiquitousItemDownloadingStatus == .downloaded ||
                        current.isUbiquitousItem != true { break }
                } while true
            }
            return 0
        } catch { return -2 }
    }
    let tree = root.lastPathComponent == "track3-backup" || root.deletingLastPathComponent().lastPathComponent == "track3-backup"
        ? root : root.appendingPathComponent("track3-backup", isDirectory: true)
    let treePlaceholder = tree.deletingLastPathComponent().appendingPathComponent(".track3-backup.icloud")
    if !manager.fileExists(atPath: tree.path) && manager.fileExists(atPath: treePlaceholder.path) {
        let status = prepare(treePlaceholder)
        if status != 0 { return status }
    }
    if manager.fileExists(atPath: tree.path) {
        let treeStatus = prepare(tree)
        if treeStatus != 0 { return treeStatus }
        guard let entries = manager.enumerator(at: tree, includingPropertiesForKeys: Array(keys)) else { return -2 }
        for case let entry as URL in entries {
            let status = prepare(entry)
            if status != 0 { return status }
        }
    }
    if tree != root {
        let legacy = root.appendingPathComponent("track3-auto-backup.json")
        let placeholder = root.appendingPathComponent(".track3-auto-backup.json.icloud")
        if manager.fileExists(atPath: legacy.path) || manager.fileExists(atPath: placeholder.path) {
            let status = prepare(manager.fileExists(atPath: legacy.path) ? legacy : placeholder)
            if status != 0 { return status }
        }
    }
    return 0
}
