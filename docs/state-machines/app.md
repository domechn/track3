# App domain state machines

Updater, Pro checkout, encryption key rotation dialog, share image dialog, sources auto-save, the Others fiat question, alert rules and background auto backup. The iOS startup gate is in [startup.md](startup.md). The general conventions are in [README.md](README.md).

## Conventions for UI machines

- App TSX uses the project Radix Select instead of native `<select>`; any required exception needs a same-line `// native-select-ok: <reason>` comment.

- **The code is the source of truth.** A table here documents the transitions a component performs. Where the code exports the same table (for example `updateTransitions` in `src/components/auto-updater-state.ts`), a test keeps the two in step.
- **Expose the phase in the DOM.** Put `data-state="<phase>"` on the element that represents the machine. The value is the literal phase from the TypeScript union, never translated copy.
- **Add `data-testid` only when there is no accessible role** to query by, such as a hidden marker element.
- **A hidden marker is allowed** when a machine has no single visible element: `<span hidden data-testid="..." data-state={phase} />`.
- **A failed step is its own state.** It must be distinguishable from "empty" and from "finished", and the reason shown or logged goes through `redactSecrets`.
- **Tests wait on the marker**, with fake timers or controlled promises. They do not sleep and do not match translated copy to learn the phase.

Each section gives where the state lives, the diagram, the events table, where the state is exposed in the DOM, and the tests that pin it.

## Tiny transactions review

State: `state` in `src/components/tiny-transactions-review.tsx`. Opening the dialog loads recorded transactions for the selected asset. Closing it cancels updates from that load.

```mermaid
stateDiagram-v2
  [*] --> loading: open
  loading --> ready: load succeeds
  loading --> failed: load fails
  ready --> loading: reopen
  failed --> loading: reopen
```

| event | from | to |
|---|---|---|
| open or reopen | loading, ready, failed | loading |
| transaction load succeeds | loading | ready |
| transaction load fails | loading | failed |

- DOM: an inner wrapper of `DialogContent` carries `data-state="loading|ready|failed"`. `DialogContent` retains Radix's `data-state="open|closed"` and the `coin-tiny-transactions-dialog` test ID.
- Tests: `src/components/coin-fidelity-view.test.tsx` and `src/mobile/components/coin-analytics.test.tsx`.

## Auto updater

State: `updateReducer` in `src/components/auto-updater-state.ts`, driven by `src/components/auto-updater.tsx`. Timers held by the component: 30 s auto-download after `available` (only when Settings → About → "Install updates automatically" is on, the default; `getUpdateInstallMode()` in `src/middlelayers/privacy-preferences.ts`. In manual mode `available` stays until the user acts, and switching to manual clears a running countdown), 20 s first-byte watchdog, 30 s progress watchdog, retry after 2 s, 5 s and 15 s.

```mermaid
stateDiagram-v2
  state "restart-required" as restart_required
  [*] --> none
  none --> checking: check
  checking --> available: available
  checking --> none: none
  available --> notes: notes
  notes --> available: available
  available --> none: none
  notes --> none: none
  available --> connecting: connect
  notes --> connecting: connect
  connecting --> downloading: started
  downloading --> downloading: progress
  downloading --> verifying: verify
  verifying --> installing: install
  installing --> restart_required: ready
  connecting --> failed: fail
  downloading --> failed: fail
  verifying --> failed: fail
  installing --> failed: fail
  connecting --> cancelled: cancel
  downloading --> cancelled: cancel
  failed --> connecting: connect
  cancelled --> connecting: connect
  failed --> none: none
  cancelled --> none: none
```

| event (action) | from | to |
|---|---|---|
| mount (`check`) | none | checking |
| check found an update (`available`) | checking | available |
| release notes closed (`available`) | notes | available |
| no update, check rejected, Later, close, Escape (`none`) | checking, available, notes, failed, cancelled | none |
| See notes (`notes`) | available | notes |
| 30 s timer, Download, Try again, retry timer, About page event (`connect`) | none, checking, available, notes, failed, cancelled | connecting |
| first byte (`started`) | connecting | downloading |
| chunk received (`progress`) | downloading | downloading |
| download finished (`verify`) | connecting, downloading | verifying |
| download resolved (`install`) | connecting, downloading, verifying | installing |
| install resolved (`ready`) | installing | restart-required |
| watchdog, download or install rejected (`fail`) | connecting, downloading, verifying, installing | failed |
| Cancel (`cancel`) | connecting, downloading | cancelled |
| Hide, Later (`hide`) | connecting, downloading, verifying, installing, restart-required, failed, cancelled | same phase, `visible=false` |
| pill click, About page event (`show`) | connecting, downloading, verifying, installing, restart-required, failed, cancelled | same phase, `visible=true` |

The same table is exported as `updateTransitions`, with `isExpectedTransition(phase, action)`. The reducer still accepts every action. In a dev build it logs a pair outside the table once (`Unexpected updater transition: <action> from <phase>`).

Failure reasons: `network` (retried after 2 s, 5 s, 15 s), `http`, `signature`, `install`, and `other`. `other` is the component's own "Update is no longer available" error, raised when a later check finds no update. It is not retried.

- DOM: `<span hidden data-testid="update-state" data-state="<phase>" data-visible="true|false">`, always rendered.
- Tests: `src/components/auto-updater-state.test.ts` (table), `src/components/auto-updater-stall.test.tsx` (marker, retry classes), `src/components/auto-updater.test.tsx`.

## Pro checkout

State: `CheckoutFlow` in `src/middlelayers/checkout.ts`, bound to the page in `src/components/system-info.tsx`. It polls every 3 s, backs off to 30 s while status requests fail, and stops after 10 minutes. The pending session is kept for 24 hours.

```mermaid
stateDiagram-v2
  state "timed-out" as timed_out
  [*] --> idle
  idle --> starting: start
  starting --> waiting: page opened
  starting --> error: create or open failed
  waiting --> waiting: poll pending / check again
  waiting --> completed: paid and activated
  waiting --> expired: session expired
  waiting --> error: activation failed
  waiting --> timed_out: 10 minutes
  timed_out --> waiting: check again
  error --> waiting: check again
  completed --> idle: dismiss
  expired --> idle: dismiss
  starting --> idle: cancel
  waiting --> idle: cancel
  timed_out --> idle: cancel
  error --> idle: cancel
  idle --> waiting: resume a pending session
```

| event | from | to |
|---|---|---|
| Subscribe (`start`) | idle, completed, expired, timed-out, error | starting |
| checkout page opened | starting | waiting |
| session could not be created or opened | starting | error |
| poll: pending | waiting | waiting |
| poll: expired | waiting | expired |
| poll: completed, activation ok | waiting | completed |
| poll: completed, activation failed | waiting | error (with the redacted reason) |
| 10 minutes elapsed | waiting | timed-out |
| "I've paid, check again" | waiting, timed-out, error | waiting (or starting when no session is stored) |
| Cancel | starting, waiting, timed-out, error | idle |
| Close (`dismiss`) | completed, expired | idle |
| page mounted with a pending session | idle | waiting |

- DOM: the status card has `data-testid="checkout-status"` and `data-state="<phase>"`. It is rendered for every phase except `idle`, in the narrow layout and above the wide Pro design (1500 px and wider). The wide Subscribe button is disabled in `starting` and `waiting`. The iPhone page (`src/mobile/components/system-info.tsx`) shows the same card without the marker.
- Tests: `src/middlelayers/checkout.test.ts`, `src/components/system-info-subscription.test.tsx` ("checkout state on the wide Pro page"), `tests/e2e/checkout.spec.ts`.

## iOS startup gate

Documented in [startup.md](startup.md#frontend-gate), with the backend states it mirrors. The gate's `data-state` is `checking`, `locked`, `failed-retryable`, `failed-terminal` or `retrying`.

## Encryption key rotation dialog

State: `encKeySaving`, `keyRotated`, `keyState` (`encryption_key_kind`: `default`, `device` or `custom`, plus `unreadable`) in `src/components/data-management.tsx`, and the dialog's `rotateOpen` in `src/components/security-design.tsx`. The dialog closes on the result of the operation: `onRotate` returns `Promise<boolean>`. The backend journal and the encrypt write gate are in [key-rotation.md](key-rotation.md).

```mermaid
stateDiagram-v2
  state "dialog-open" as dialog_open
  [*] --> idle
  idle --> dialog_open: Rotate button
  rotated --> dialog_open: Rotate button
  dialog_open --> dialog_open: validation failed (toast)
  dialog_open --> saving: confirm, valid
  saving --> rotated: backend ok (dialog closes)
  saving --> dialog_open: backend error (toast)
  dialog_open --> idle: Cancel
```

| event | from | to |
|---|---|---|
| Rotate button | idle, rotated | dialog-open |
| confirm, keys differ, too short, or padded with spaces | dialog-open | dialog-open (toast) |
| confirm, valid | dialog-open | saving |
| backend ok | saving | rotated (dialog closes, inputs cleared, banner shown) |
| backend error | saving | dialog-open (toast with the redacted reason) |
| Cancel | dialog-open | idle, or rotated if a rotation succeeded earlier |

- DOM: the dialog is the `role="alertdialog"` element. Its action button is disabled while saving. There is no `data-state` marker.
- Tests: `src/components/security-design.test.tsx`, `src/components/data-management-blacklist.test.tsx`.

## Share image dialog

Entry points: on desktop and iPad the Share item in the sidebar footer, above Settings (`src/components/sidebar/index.tsx`, `MobileSidebar` in `src/mobile/components/mobile/navigation.tsx`). It is an action, not a route: the desktop `Layout` mounts the controlled `ShareDialog` and the iPad `Layout` mounts `ShareSheetPanel`, so it opens on any page and loads its own data (`useShareData`), never the current page's. The phone keeps the Share button in the Overview header. The sidebar item takes the boot phase as its availability:

| boot phase | sidebar Share item |
|---|---|
| `ready` | enabled, opens the dialog or sheet |
| `booting` | `aria-disabled`, reason `share.unavailable.booting` |
| `empty` | `aria-disabled`, reason `share.unavailable.empty` |
| `failed` | `aria-disabled`, reason `share.unavailable.failed` |

- DOM: the item is `button.t3-share-nav` with `data-state` set to the boot phase and `aria-haspopup="dialog"`. When unavailable it stays focusable; the reason is its accessible description and its tooltip (desktop) or title (iPad).

State: `useShareCard()` in `src/components/share-card/use-share-card.ts` (data phase) and the `action` state in `src/components/share-card/share-dialog.tsx` and `src/mobile/components/share-sheet.tsx`. The options are component state that is mounted only while the dialog or sheet is open, so every opening starts from `defaultShareOptions()` with the money options off and Allocation and Return on. Nothing is persisted.

```mermaid
stateDiagram-v2
  [*] --> loading: dialog opens
  loading --> ready: holdings loaded
  loading --> failed: load rejected
  state ready {
    [*] --> idle
    idle --> working: Copy image / Save PNG / Share image
    working --> copied: clipboard write ok
    working --> exported: file written
    working --> shared: iOS share sheet shown
    working --> idle: save dialog cancelled
    working --> failed: error
    copied --> idle: option changed
    exported --> idle: option changed
    shared --> idle: option changed
    failed --> idle: option changed
  }
```

| event | from | to |
|---|---|---|
| dialog opens | closed | `loading` |
| holdings loaded | `loading` | `ready` |
| load rejected | `loading` | `failed` |
| Copy image, Save PNG or Share image | `idle`, `copied`, `exported`, `shared`, `failed` | `working` |
| clipboard write ok | `working` | `copied` |
| file written | `working` | `exported` |
| iOS share sheet shown | `working` | `shared` |
| save dialog cancelled | `working` | `idle` |
| error | `working` | `failed` |
| option changed | any action state except `working` | `idle` |

- DOM: `.t3-share-layout` carries `data-state` (`loading`, `ready`, `failed`) and `data-action` (`idle`, `working`, `copied`, `exported`, `shared`, `failed`). A range return that is still loading is drawn as "—" with a loading note; it is not a separate dialog state, but while it loads with Return % or P/L on, `useShareCard().exportable` is false and Copy image, Save PNG and Share image are disabled.
- Options are disabled while `data-action` is `working`, so the exported PNG always matches the options shown.
- Money rule: `applyShareOption()` in `model.ts` turns Total value on with Per-coin amount and price, and turns Per-coin amount and price off with Total value. The hint under the money options states what each option reveals in combination.
- Tests: `src/components/share-card/share-dialog.test.tsx`, `src/mobile/components/share-sheet.test.tsx`, `tests/e2e/share-card.spec.ts`, `tests/e2e/share-card-fit.spec.ts`, `tests/e2e/ios-share-card.spec.ts`, `tests/e2e/ios-share-card-fit.spec.ts`.

## Sources configuration auto-save

State: `persist` in `src/components/configuration/index.tsx` and `src/mobile/components/configuration/index.tsx`. A counter of saves in flight decides when `saving` ends, so two quick edits stay `saving` until the last one settles. Writes are ordered by the encryption write gate in `src/middlelayers/configuration.ts`.

```mermaid
stateDiagram-v2
  [*] --> clean
  clean --> saving: edit
  saved --> saving: edit
  error --> saving: edit
  saving --> saving: edit
  saving --> saved: save resolved, none in flight
  saving --> error: save rejected, none in flight
```

| event | from | to |
|---|---|---|
| edit (a save starts) | clean, saving, saved, error | saving |
| save resolved, none in flight | saving | saved |
| save rejected, none in flight | saving | error (destructive toast with the redacted reason) |

In `error` the form still shows the values that were not stored. The next edit saves the whole form again.

- DOM: `data-save-state="<state>"` on the page root. On iPhone the Sources root carries it. The iPhone Currency page has no marker.
- Tests: `src/components/configuration/configuration-save-state.test.tsx`, `src/mobile/components/configuration/configuration-save-state.test.tsx`, `src/components/configuration/rename-save.test.tsx`.

## Others fiat question

State: `useFiatKindQuestion()` in `src/components/configuration/fiat-kind-question.tsx`, used by the desktop Others list and add dialog (`others-section.tsx`), the wide desktop source list and editor (`source-design.tsx`, `source-editor-design.tsx`) and the phone and iPad editor (`src/mobile/components/configuration/mobile-others.tsx`). Sources auto-save writes every edit, so the answer is collected before the row reaches the form.

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> idle: save an entry without a fiat code, or with an answer
  idle --> asking: save an entry whose fiat code has no answer
  idle --> asking: change the answer of a fiat row
  asking --> idle: Yes (saved with kind fiat)
  asking --> idle: No (saved with kind crypto)
  asking --> idle: dismiss (nothing saved)
```

| event | from | to |
|---|---|---|
| add or rename to a symbol in `src/middlelayers/entities/currency.ts` without an answer for that symbol | idle | asking |
| add or rename to any other symbol, or an entry already answered for its symbol | idle | idle (saved at once) |
| "Fiat" row action (change the answer) | idle | asking |
| Yes | asking | idle (row saved with `kind: "fiat"` and `kindSymbol`, symbol upper case, stored price kept) |
| No | asking | idle (row saved with `kind: "crypto"` and `kindSymbol`) |
| Escape, backdrop or close | asking | idle (nothing saved; an add form keeps its values, a list rename shows the old symbol) |

Renaming to another code drops the old answer (`withOtherSymbol()` in `src/middlelayers/others-fiat.ts`), so the new code is asked about once. An answer only counts while `kindSymbol` equals the symbol (`answeredKind()`): 0.9.32 keeps unknown fields when it renames a row, so a rename there leaves a stale answer that this build treats as unanswered (the row gets "Set as fiat" again). "Set as fiat" on an unanswered row and the editor switch on phone and iPad set `kind` directly without the question.

- DOM: `data-state="idle|asking"` and `data-testid="fiat-kind-question"` on the question body. Desktop add dialogs show the body in place of their form; list actions show it in an alert dialog; phone and iPad show it in a bottom sheet over the editor.
- Tests: `src/components/configuration/others-section-fiat.test.tsx`, `src/components/configuration/source-design-fiat.test.tsx`, `src/mobile/components/configuration/mobile-others-fiat.test.tsx`, `tests/e2e/others-fiat.spec.ts`, `tests/e2e/ios-others-fiat.spec.ts`.

## Combined fiat detail

State: `CombinedFiatDetail` in `src/components/combined-fiat-detail.tsx`, which desktop and mobile `coin-analytics.tsx` show for the `fiat:USD` row while "Combine fiat into USD" is on (`docs/group-fiat.md`).

```mermaid
stateDiagram-v2
  [*] --> loading
  loading --> ready: queryCombinedFiatDetail() resolves
  loading --> failed: query rejects
  ready --> loading: range or data changes
  failed --> loading: range or data changes
```

| event | from | to |
|---|---|---|
| mount, date range change, data-changed version change | any | loading |
| per-currency rows loaded (may be empty: "No fiat cash in this snapshot.") | loading | ready |
| query error | loading | failed (total shows 0, no rows) |

- DOM: `data-testid="combined-fiat-detail"` with `data-state="loading|ready|failed"`.
- Tests: `src/components/combined-fiat-detail.test.tsx`, `tests/e2e/group-fiat.spec.ts`, `tests/e2e/ios-group-fiat.spec.ts`.

## Alert rule lifecycle

State: persisted columns `enabled`, `armed`, `last_triggered_at`, `last_value` and `cooldown_seconds` of `alert_rules`, written in `src/middlelayers/alerts.ts`. This section documents the lifecycle; the code has no marker because the state is data, not UI.

```mermaid
stateDiagram-v2
  [*] --> armed: rule created
  armed --> fired: threshold met, cooldown passed, data ready
  fired --> armed: value moved back past the threshold
  armed --> armed: threshold met inside the cooldown
  armed --> disabled: toggle off
  fired --> disabled: toggle off
  disabled --> armed: toggle on (was armed)
  disabled --> fired: toggle on (was fired)
  fired --> armed: rule edited
  disabled --> armed: rule edited and enabled
```

| event | from | to |
|---|---|---|
| evaluation after refresh or at startup: threshold met, cooldown passed, data ready | armed | fired (history row, notification, `armed=0`) |
| value moves back past the threshold by max(0.01, 1 %) | fired | armed |
| threshold met inside the cooldown | armed | armed (no alert) |
| data stale or unavailable | any | unchanged (not evaluated) |
| rule edited and saved | any | armed, cooldown and last value cleared |
| toggle | enabled or disabled | the other one, `armed` kept |

`recordAlerts` re-checks `enabled=1 AND armed=1` and the cooldown in its `UPDATE`, so the startup evaluation and the refresh evaluation cannot fire the same rule twice.

- DOM: none.
- Tests: `src/middlelayers/alerts.test.ts`.

## Background auto import and auto backup

State: `autoBackupStatus` in `src/components/index/index.tsx` and `src/mobile/components/index/index.tsx`, shown by `auto-backup-indicator.tsx`.

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> running: boot finished
  running --> idle: import and backup done, or either failed
  idle --> idle: data changed (forced backup, no status)
```

| event | from | to |
|---|---|---|
| boot finished (desktop: only when the first load succeeded) | idle | running |
| import and backup done | running | idle |
| import or backup failed | running | idle, with `console.error("auto import failed" or "auto backup failed", <redacted reason>)` |
| data changed (forced backup) | idle | idle; a failure logs `forced auto backup failed` without a reason |

There is no `failed` state yet: a failure is only visible in the log and in the "Last backup" date in Settings.

- DOM: `data-state="running"` on the `role="status"` indicator. Nothing is rendered while idle. On iPhone the same element also appears while an iCloud backup folder is being prepared.
- Tests: `src/components/auto-backup-indicator.test.tsx`, `src/mobile/components/auto-backup-indicator.test.tsx`, "background auto backup observability" in both `index-data-changed.test.tsx` files.
