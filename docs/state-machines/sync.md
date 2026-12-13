# Sync state machines

Sync has five machines worth knowing before you change it: the scheduler (rounds and retries), the runtime (mode), the badge (what every surface shows), biometric unlock and the per-setting config conflict. Each section gives the states, the events, the one place that changes the state, and what a test can read. Protocol and bucket layout are in [`docs/sync.md`](../sync.md).

## What a test can read

| attribute | element | values |
|---|---|---|
| `data-mode` | root of the sync settings page (`.sync-settings-page`) | `loading`, `disabled`, `locked`, `ready`, `unreadable` |
| `data-busy` | same element | empty when idle, else the running action: `test`, `save`, `unlock`, `now`, `disable`, `forget`, `rename-<device id>`, `conflict-<config id>-<local or remote>` |
| `data-sync-state` | top bar sync button (`.t3-topbar-sync-button`) | `off`, `offline`, `error`, `conflict`, `partial`, `locked`, `syncing`, `synced`, `ready` |
| `data-sync-retry` | same button, only when the state is `error` | `scheduled`, `stopped`, `blocked` |
| `data-state` | biometric unlock block (`.sync-biometric`), present only on macOS and iOS/iPadOS | `off`, `storing`, `ready`, `prompting`, `failed` |
| `data-biometric` | same block | `on` while a keychain item should exist, else `off` |
| `data-reason` | same block, only when the state is `failed` | `cancelled`, `lockout`, `not-enrolled`, `unavailable`, `unreadable`, `missing`, `mismatch`, `connection`, `locked`, `failed` |
| `data-keychain` | the switch block on the settings page | `strong` (the system keychain enforces the check), `app-gated` (macOS login keychain, Track3 asks itself; the block then shows the weaker-storage note) |

The top bar also holds a `role="status"` `aria-live="polite"` line with the same state in words. Wait for `data-busy=""` instead of sleeping after an action.

## Scheduler: rounds and retries

`SyncScheduler` in `src/middlelayers/sync/scheduler.ts`. Every status change goes through `setStatus` (`src/middlelayers/sync/scheduler.ts:83`); the fields behind it are private.

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Debounce: trigger(start, refresh, focus)
  Debounce --> Running: timer (refresh waits 60 s from last end)
  Idle --> Running: syncNow()
  Running --> Idle: round ok, or parked objects skipped
  Running --> PartialBackoff: errors with progress
  Running --> Backoff: soft error, or errors without progress
  Running --> Paused: 6th thrown soft failure, or repeated pull-side errors
  Running --> Blocked: hard error
  PartialBackoff --> Running: retry timer, syncNow()
  Backoff --> Running: retry timer, syncNow()
  Paused --> Running: syncNow()
  Blocked --> Running: syncNow()
  Idle --> Stopped: stop()
  Running --> Stopped: stop()
  Backoff --> Stopped: stop()
  Stopped --> [*]
```

| state | how the code encodes it |
|---|---|
| Idle | `phase: "idle"`, no timer, no current run. `partial: true` when the round skipped objects or had non-fatal errors |
| Debounce | timer set, 400 ms for start and focus; automatic refresh waits until at least 60 s after the last round ended |
| Running | current run and abort controller set, `phase: "syncing"`; `pending` when another round was asked for |
| PartialBackoff | `phase: "idle"`, `partial: true`, `failures` 1 to 5, timer set, `nextRetryAt`; repeated errors use the next delay, capped at 30 min |
| Backoff | `phase: "error"`, soft error, timer set, `nextRetryAt`, `failures` 1 to 5 |
| Paused | `phase: "error"`, `retryStopped: true`, no timer |
| Blocked | `phase: "error"`, a hard error (`isHardSyncError`: `header`, `passphrase`, `access`, `configuration`), no timer |
| Zombie | the round timed out but its promise has not settled; overlaps Backoff |
| Stopped | terminal. The status keeps its last value and nothing runs again |

| event | from | to |
|---|---|---|
| `trigger(start or refresh)` | Idle, Debounce | Debounce (refresh cannot run until 60 s after the last round ended) |
| `trigger(*)` | Running | Running, `pending` set |
| `trigger(*)` | PartialBackoff, Backoff, Paused, Blocked, Stopped | ignored |
| `trigger(focus)` | any | as above, at most once per 60 s |
| `syncNow()` | any but Running, Zombie, Stopped | failure count reset, Running |
| `syncNow()` | Running | joins the current round |
| `syncNow()` | Zombie | `pending` set, returns at once |
| round ok, or only parked objects skipped | Running | Idle; the saved retry state is cleared; a pending refresh waits for the 60 s minimum |
| errors with progress | Running | PartialBackoff; identical normalized errors advance the retry ladder through 30 min; a changed set keeps the reached step without stopping local pushes |
| push-side errors without progress, including `Failed to apply …` and `Failed to read local …` | Running | Backoff; retries continue every 30 min at the cap so later local data can be pushed; two identical rounds do not stop retries |
| pull-side errors without progress, or a deferred config decision without progress | Running | Backoff; Paused when the errors equal the previous round's and this error set has never made progress |
| deferred config decision with progress elsewhere | Running | Backoff; retries continue at the 30 min cap |
| throw, soft (`network`, `timeout`, `bucket`, `conditions`) | Running | Backoff after 5 s, 30 s, 2 min, 10 min, 30 min (each ±20 %); Paused on the 6th |
| throw, hard | Running | Blocked |
| watchdog: 3 min without activity, or 6 h in total | Running | abort, Backoff with `timeout`, Zombie until the run settles |
| stale run settles | Zombie | Running immediately for pending Sync now; a pending refresh observes the 60 s minimum |
| `stop()` | any | Stopped; resolves `false` when the run has not settled within 5 s |
| constructor with a saved retry state | start | Backoff (remaining wait), Paused (recent), or Idle with one probe round left |

Only Sync now, a settings change or a successful round ends Paused and Blocked. Nothing wakes the scheduler on `online` or `visibilitychange`.

### Pull object back-off

The engine stores each failed token in `failedPulls` and `failedPullInfo`.
Malformed bytes and deterministic import failures keep the existing one-day,
then seven-day park. A missing remote object or 404 has reason
`read-failed:missing` and also keeps the one-day, then seven-day park.
A transient read failure moves the token to a
5-minute, 30-minute, 2-hour, then 6-hour park, capped at 6 hours. A parked
token is skipped in the fetch queue and in the apply loop; config tokens
still defer config decisions. **Sync now** may bypass a transient or missing-object
park once per token per 10 minutes, while import-failed manual retries keep their
existing behavior. A successful pull clears both records.

## Runtime: mode

`SyncRuntime` in `src/middlelayers/sync/runtime.ts`. The published snapshot changes only in `publish` (`src/middlelayers/sync/runtime.ts:98`). `stall` (`src/middlelayers/sync/runtime.ts:104`) is the one place that enters the stalled state.

```mermaid
stateDiagram-v2
  [*] --> loading
  loading --> locked: initialize() ok, sync enabled
  loading --> disabled: initialize() ok, sync off
  loading --> unreadable: initialize() throws
  locked --> ready: unlock, recovery file or biometric unlock ok
  locked --> ready: configure ok
  disabled --> ready: configure ok
  unreadable --> ready: configure ok
  state ready {
    [*] --> running
    running --> stalled: old round did not stop in 5 s, or the save failed after the stop
    stalled --> running: syncNow(), configure ok, unlock ok
  }
  ready --> disabled: disable(), forgetRemote()
  locked --> disabled: disable()
```

| event | from | to |
|---|---|---|
| `initialize()` ok | loading | locked (enabled) or disabled; the native biometric availability check has finished before `locked` is published |
| `initialize()` superseded by configure or disable | loading | ignored; the newer runtime mode stays active |
| `initialize()` throws | loading | unreadable |
| `skip()` | locked | locked, `skipped: true` |
| `unlock` / `unlockRecoveryFile` ok | locked | ready, new scheduler, `trigger("start")` |
| `tryBiometricUnlock` ok | locked | ready, on the recovery-key path (root key, no passphrase) |
| `tryBiometricUnlock` fails | locked | locked; the biometric state becomes failed and the status indicator opens the passphrase prompt |
| `configure` ok | any | ready |
| `configure` fails before it stops the round | any | unchanged, the result is returned |
| `configure` / `unlock*`: old round not settled in 5 s | ready | ready, stalled: `{ phase: "error", error: "timeout", retryStopped: true }` |
| `configure`: round stopped, then the settings write or state reset throws | ready | ready, stalled: `{ phase: "error", error: <classified>, retryStopped: true }` |
| either of the two rows above while sync is disabled and its last round is still draining | disabled | disabled, the result is returned, nothing is published |
| `syncNow()` | ready, stalled | ready: a new scheduler on the same engine, then a round |
| scheduler status change | ready | ready, republished |
| `disable()` | any | disabled; resolves `false` while the old round is still draining |
| `forgetRemote()` | any | disabled, then remote delete, then local reset |
| `stop()` | any | fields cleared, snapshot untouched (unmount and `beforeunload` only) |

Stalled exists because a stopped scheduler ignores every trigger. `retryStopped: true` makes the surfaces say "Needs attention" and offer Sync now, and Sync now then really restarts sync with the settings that were in use.

Device list (`devices()`): `publish` keeps the last device list it saw in a report, because a round that throws publishes no report.

| event | device list |
|---|---|
| a status whose report has devices is published | replaced |
| round fails by throwing | kept |
| `configure` / `unlock*` ok (new engine) | cleared |
| `disable()` / `forgetRemote()` | cleared |

When startup publishes `locked`, the status indicator claims the automatic prompt once per session. With biometric state `ready`, it starts the system prompt first and keeps the passphrase popover or phone sheet closed. Success enters `ready` without showing that surface; a failed prompt opens it with the reason and the existing retry button when the switch remains on. With biometrics `off` or `unavailable`, or after the biometric claim was already used in this session, the passphrase surface opens immediately. If a late status still reads `idle`, the indicator waits up to 3 seconds before falling back to the passphrase. A user can open the indicator manually at any time.

## Badge: what the surfaces show

`syncBadge` in `src/middlelayers/ui-state/sync-badge.ts` (`src/middlelayers/ui-state/sync-badge.ts:23`) is a pure function of the runtime status and `navigator.onLine`. The top bar button, the wide popover, the phone sheet, the settings status card and the phone status button all take the state and the retry kind from it; they read the raw status only for details such as progress and counts. First matching row wins.

```mermaid
stateDiagram-v2
  state mode <<choice>>
  state phase <<choice>>
  state idle <<choice>>
  [*] --> mode
  mode --> off: mode disabled
  mode --> offline: device offline
  mode --> error: mode unreadable
  mode --> locked: mode locked
  mode --> phase: mode ready
  phase --> syncing: phase syncing
  phase --> error: phase error
  phase --> idle: phase idle
  idle --> conflict: report has conflicts
  idle --> partial: round skipped objects
  idle --> synced: has a last sync
  idle --> ready: never synced
```

| input | badge | `data-sync-retry` | pill |
|---|---|---|---|
| mode `disabled` | `off` | | |
| device offline | `offline` | | |
| mode `unreadable` | `error`, reason `unreadable` | `blocked` | Needs attention |
| mode `locked` | `locked` (`skipped` from the runtime) | | Passphrase needed |
| `syncing` | `syncing` (direction from the progress) | | Downloading / Uploading |
| `error`, `retryStopped` | `error` | `stopped` | Needs attention |
| `error`, hard reason | `error` | `blocked` | Needs attention |
| `error`, otherwise | `error` | `scheduled` | Retrying |
| idle, report has conflicts | `conflict` | | Needs attention |
| idle, `partial` | `partial` | | Needs attention |
| idle, report has errors but no `partial` | `error`, reason `sync` | `scheduled` | Retrying |
| idle with `lastSync` | `synced` | | Synced |
| idle without `lastSync` | `ready` | | Never synced |

Notes:

- "Retrying" is shown only when a retry is really scheduled. `stopped` and `blocked` wait for the user.
- The scheduler never produces the "idle with errors but no `partial`" row; it stays because `src/components/sync-status-model.test.tsx` pins it.
- While offline the button shows `offline`, and the popover keeps describing the last known state.
- The locked badge remains visible during the system biometric prompt. Badge state does not open the passphrase surface; the startup decision above does.
- Two surface rules sit in `src/components/sync-status-indicator.tsx`, next to the pills: the wide popover says "Synced" once it has a report, and the phone sheet keeps the plain synced pill for conflicts because it lists them in its details.
- `syncBadgePhase` maps a badge to the `sync.status.*` catalog suffix; `syncBadgePill` maps it to the pill. Both are exhaustive switches, so a new badge state fails the type check until every surface handles it.

## Recovery file unlock

`SyncRecoveryUnlock` in `src/components/settings/sync-recovery.tsx`.

```mermaid
stateDiagram-v2
  [*] --> closed
  closed --> open: Use recovery file
  open --> chosen: file picked
  chosen --> unlocking: Unlock
  unlocking --> open: ok (fields cleared)
  unlocking --> chosen: failed (alert shows the reason)
  open --> closed: Use recovery file
```

| result of the unlock | alert |
|---|---|
| `ok` | none; the file and its passphrase are cleared |
| `passphrase` | the recovery file, passphrase or bucket did not match |
| `network`, `timeout`, `access`, `bucket`, `header`, `configuration`, `conditions` | the matching `sync.connection.*` text |
| the call throws | the generic did-not-match text |

## Biometric unlock

`BiometricState` and `biometricTransition` in `src/middlelayers/sync/biometric-key.ts`. The runtime holds the state and changes it only in `SyncRuntime.biometric` (`src/middlelayers/sync/runtime.ts`); `biometricStatus()` exposes it through the same `subscribe` as the mode. `SyncBiometricSetting` and `SyncBiometricUnlock` in `src/components/settings/sync-biometric.tsx` render it on the settings pages and next to every locked passphrase field. What is stored, and why each failure is handled as it is, is in [`docs/sync-biometric-unlock.md`](../sync-biometric-unlock.md).

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> unavailable: checked, no biometrics on this platform
  idle --> off: checked, switch off
  idle --> ready: checked, switch on
  off --> storing: store
  storing --> ready: stored
  storing --> failed: failed (switch stays off)
  ready --> prompting: prompt
  prompting --> ready: unlocked
  prompting --> ready: reset (a newer unlock or settings change superseded the prompt)
  prompting --> failed: failed
  ready --> failed: failed (the key could not be deleted)
  failed --> prompting: prompt (switch still on)
  failed --> storing: store (switch off)
  failed --> ready: reset (switch still on)
  failed --> off: reset (switch off)
  ready --> off: disabled
  prompting --> off: disabled
  storing --> off: disabled
  failed --> off: disabled
```

| state | meaning |
|---|---|
| `idle` | before `initialize()` has asked the platform |
| `unavailable` | Windows, Linux, a device without biometric hardware, or a build that can use neither keychain; nothing is rendered and no event changes it |
| `off` | available, no keychain item |
| `storing` | the key is being checked against the bucket and written to the keychain |
| `ready` | the switch is on and a keychain item should exist |
| `prompting` | the system prompt is open |
| `failed` | carries `reason`, `enabled` (is the switch still on) and, for a native failure, its `step` and raw numeric `code` |

| event | from | to |
|---|---|---|
| `checked` (`initialize()`) | idle | unavailable, off, or ready when the saved settings have `biometricUnlock` |
| `store` (`enableBiometricUnlock()`, mode `ready` only) | off, failed with the switch off | storing |
| `enableBiometricUnlock()` while the mode is not `ready` | off | failed `locked`, switch off |
| `stored` | storing | ready; `biometricUnlock: true` is saved |
| `prompt` (`tryBiometricUnlock()`, mode `locked` only) | ready, failed with the switch on | prompting |
| `unlocked` | prompting | ready; the runtime mode becomes `ready` |
| `failed` `cancelled`, `lockout`, `not-enrolled`, `unavailable`, `unreadable`, `connection`, `failed` | prompting | failed, switch on, key kept |
| `failed` `missing` | prompting | failed, switch off, `biometricUnlock` cleared |
| `failed` `mismatch` (the bucket header rejects the key) | prompting | failed, switch off, keychain item deleted, `biometricUnlock` cleared |
| `failed` (any reason) | storing | failed, switch off, keychain item deleted |
| `failed` (`disableBiometricUnlock()` could not delete the item) | ready, failed | failed, switch as before |
| `reset` (any successful unlock or configure) | failed | ready or off, by the switch |
| `reset` (a newer unlock or settings change supersedes the prompt) | prompting | ready, key kept |
| `disabled` (`disableBiometricUnlock()` ok, `disable()`, `forgetRemote()`, `configure` with another bucket or a new header) | any but idle, unavailable | off, keychain item deleted |

The keychain mode is not part of the machine. `sync_biometric_available` answers `{ available, mode }`; the runtime keeps the mode from `initialize()` and `biometricMode()` returns it (`strong` unless macOS answered `app-gated`). It only decides whether `SyncBiometricSetting` shows the login keychain note. `unreadable` is the app-gated failure after a passed prompt: macOS did not hand the key over, usually after an update.
An enable failure after a successful availability check rechecks native status and stays `failed` with the switch off; it does not become the platform `unavailable` state. The row shows the native step and code and allows another attempt.

The automatic prompt: the always-mounted status indicator calls `claimBiometricPrompt()` once per app session when sync is `locked` and biometric state is `ready`, then calls `tryBiometricUnlock`. `SyncBiometricUnlock` only renders the retry button and failure reason beside passphrase fields; mounting it never starts a system prompt. A second indicator or remount does not prompt again. The iOS app lock gate mounts the app, including this indicator, only after its own unlock finishes, so the two prompts run in order.

| startup biometric state or outcome | passphrase popover or phone sheet |
|---|---|
| `idle`, availability pending | closed for up to 3 seconds |
| `ready`, automatic biometric prompt running | closed; the locked indicator stays available for manual opening |
| biometric unlock succeeds | remains closed; sync becomes ready |
| biometric unlock fails or is cancelled | opens with the reason; retry button remains when the switch is on |
| `off` or `unavailable` | opens immediately |
| `ready` after this session's biometric claim was used | opens without another system prompt |
| `idle` after 3 seconds | opens as a fallback |

Pinned by `biometric-key.test.ts` (transitions), `runtime-biometric.test.ts` (what each event does to the keychain, the settings and the mode), `sync-status-indicator-states.test.tsx` (the startup decision), `sync-biometric.test.tsx` (markers and manual retry) and the browser specs `sync-biometric.spec.ts` / `ios-sync-biometric.spec.ts`.

## Config conflict (per synced setting)

Kept per config id in the local `sync_state` row (never on the wire). All transitions happen inside a sync round in `src/middlelayers/sync/engine.ts`, except the user's choice.

```mermaid
stateDiagram-v2
  [*] --> InSync
  InSync --> LocalPending: local change
  LocalPending --> InSync: pushed
  InSync --> Conflict: first join, local differs from remote
  Conflict --> Resolved: user picks a side
  Conflict --> InSync: remote now equals local, or remote entry gone
  Resolved --> LocalPending: round, choice local
  Resolved --> Applying: round, choice remote
  InSync --> Applying: remote has a newer clock
  Applying --> InSync: applied, or recovered after a crash
```

| state | how the code encodes it |
|---|---|
| InSync | `config[id].hash` equals the local hash |
| LocalPending | `pendingConfig[id]` |
| Conflict | `configConflicts[id] = token` |
| Resolved | `configResolutions[id] = { token, choice }` |
| Applying | `applyingConfig[id]` (write-ahead marker) |
| Deferred | round-local `configDecisionDeferred`: a manifest or config read failed, so the round decides nothing and the scheduler retries |

| event | from | to | code |
|---|---|---|---|
| first join, local differs from remote | none | Conflict | `engine.ts:942-953` |
| user picks a side (`resolveConfigConflict`) | Conflict | Resolved | `engine.ts:388-397` |
| round, choice local | Resolved | LocalPending | `engine.ts:954-960` |
| round, choice remote | Resolved | Applying, then InSync | `engine.ts:1183`, `engine.ts:1202-1230` |
| remote value now equals local, or the remote entry is gone | Conflict | InSync | `engine.ts:928-935` |
| crash during apply | Applying | InSync on the next round | `engine.ts:717-728` |
| remote has a newer clock | InSync | Applying, then InSync | `engine.ts:1194-1203` |
| manifest or config read failed | no marker | Deferred | `engine.ts:937-940`, `engine.ts:1189-1193` |
