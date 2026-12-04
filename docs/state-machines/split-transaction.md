# Split transaction dialog

One machine, shared by the desktop dialog (`src/components/split-transaction-dialog.tsx`) and the phone sheet (`src/mobile/components/split-transaction-sheet.tsx`). Both render the same form, `src/components/split-transaction-form.tsx`, which owns the state. The form is mounted when a transaction is chosen for splitting and unmounted when the dialog closes, so every opening starts at `idle`.

The dialog makes one commit: `applyTransactionSplit()` in `src/middlelayers/charts-profit.ts`. The split itself is a single database transaction in `split_transaction()` (`src-tauri/src/edit_log.rs`): the original row is deleted and its parts are inserted, or nothing changes. No intermediate state is visible to the page; the list reloads only after the commit.

Invariant: the part amounts add up to the original amount, compared as exact decimals. It is checked in the form (Apply is disabled, the `Allocated X / Y` line shows the difference), in `planSplit()` (`src/middlelayers/transaction-split.ts`) before the command is invoked, and in the Rust command inside the SQL transaction. The last part is not typed: it is the original minus the other parts.

```mermaid
stateDiagram-v2
  [*] --> idle: open
  idle --> editing: change, parts valid
  idle --> invalid: change, parts not valid
  editing --> invalid: change, parts not valid
  invalid --> editing: change, parts valid
  idle --> submitting: Apply (prefilled suggestion)
  editing --> submitting: Apply
  submitting --> failed: commit rejected
  failed --> editing: change, parts valid
  failed --> invalid: change, parts not valid
  failed --> submitting: Apply
  submitting --> [*]: commit stored (dialog closes, toast, list reload)
  idle --> [*]: Cancel
  editing --> [*]: Cancel
  invalid --> [*]: Cancel
  failed --> [*]: Cancel
```

| event | from | to |
|---|---|---|
| open | (closed) | `idle` |
| change an amount, type or price, add or remove a part, toggle the withdraw box; the parts are valid | `idle`, `invalid`, `failed` | `editing` |
| the same change; the parts are not valid | `idle`, `editing`, `failed` | `invalid` |
| Apply | `idle` (only when a suggestion prefilled valid parts), `editing`, `failed` | `submitting` |
| commit rejected | `submitting` | `failed` (error text, the original transaction is untouched) |
| commit stored | `submitting` | closed (success toast, the coin page reloads) |
| Cancel or close | any but `submitting` | closed |

- "Valid" means `planSplit()` accepts the parts: 2 to 10 parts, every amount a positive plain decimal, every price finite and not negative, every type one of buy, sell, deposit, withdraw, and the amounts add up to the original.
- Apply is enabled exactly when the parts are valid and the state is not `submitting`. In `idle` that is only the case when `suggestTransferSplit()` prefilled the parts.
- If the split is stored but the optional sell-to-withdraw change on the sending wallet fails, the dialog still closes; the toast says the type has to be changed by hand.
- DOM: `data-state` on `form.split-transaction` carries the state name. The allocation line is the `role="status"` element with `data-balanced`. The error is the `role="alert"` element.
- Mutation site: the `state` expression in `SplitTransactionForm`; `touched`, `submitting` and `failed` are its only inputs besides the parts.
- Tests: `src/components/split-transaction-form.test.tsx` pins every state and transition; `tests/e2e/split-transaction.spec.ts` and `tests/e2e/ios-split-transaction.spec.ts` wait on the marker in the real pages.
