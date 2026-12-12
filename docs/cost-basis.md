# Cost basis report

Track3 calculates a **USD estimate** from locally stored transactions. The transaction table records changes between portfolio snapshots, not exchange fills. Its `price` is the snapshot price; it may differ from the execution price. If a holding vanishes and no current price is available, refresh uses the previous positive price and records a `withdraw`, which has unknown disposal treatment rather than an exact sale. The table has no fee, swap, airdrop, transaction hash, or transfer identifier columns. Review the report against exchange and wallet records before using it for tax filing.

On refresh, a holding worth under $1 in both the previous and current snapshot is omitted from the new snapshot, including stablecoins. This does not create a sale or withdrawal, so any open cost-basis lot remains open. A holding that first falls below $1 is saved once to record the move. No migration or deletion changes older snapshots; only the latest snapshot onward drops these rows, and the existing **Show small holdings** filter hides dust in older snapshots by default.

## Accounting rules

- Inventory is grouped by asset type and symbol across the user's wallets. FIFO uses the oldest lot, LIFO the newest, and HIFO the highest cost per unit. Weighted average pools acquisition cost across open lots; it still consumes the oldest dated quantities when determining holding term. Partial sales divide cost, proceeds, and sale fees proportionally.
- A buy adds `quantity × USD price + USD fee` to basis. A sale has `quantity × USD price − USD fee` of net proceeds. Gain or loss is net proceeds less consumed basis. The engine accepts optional nonnegative USD fees, but stored Track3 transactions have no fee field, so the app report cannot include them.
- The pure engine accepts explicit `swap-out` and `swap-in` legs. The outbound leg realizes a disposal and the inbound leg creates a lot at its supplied USD fair value. Stored balance changes are **not** automatically classified as swaps because a snapshot UUID identifies a refresh batch, not a trade.
- The engine accepts explicit `airdrop` events as zero-cost lots. An airdrop's income treatment and fair-value basis depend on jurisdiction; stored deposits cannot be identified as airdrops and are instead flagged with unknown basis.
- Stablecoins are accounted for like other assets, by symbol, using recorded prices. The configured stablecoin list (configuration ID `996`) does not override cost basis or force a $1 peg: a depeg can produce a real gain or loss. No tax exemption is assumed. If the app groups several stablecoin symbols into one, the stored identity may be insufficient to reconstruct original lots.
- Paired opposite changes of the same asset within a snapshot UUID, across different wallets, are treated as transfers when the received quantity is no greater than the sent quantity and the difference is at most 1% of the sent quantity. A unique matching sell/buy pair across consecutive transaction-bearing refreshes for that asset, within seven days, is also treated as a transfer and gets a possible-transfer warning. A matching `withdraw` and `deposit` pair across wallets within seven days is treated as a transfer. The difference is removed from lot inventory as a network fee, without a sale. Transfers retain the acquisition date and remaining basis. These matches are inferences and can confuse unrelated trades; review flagged pairs against actual records. Explicit `transfer-in` and `transfer-out` engine events need matching transfer IDs; unmatched legs are flagged.
- Unpaired stored `deposit` and `withdraw` events have unknown basis or treatment and are flagged. Deposits do not create assumed zero-cost lots. Withdrawals remove quantity and associated basis from open lots without a realized sale. If a later sale exceeds known lots, the uncovered quantity is flagged as a data gap. The engine reports gains only on covered quantity and never creates negative inventory.
- The default 365-day holding setting uses calendar anniversaries: term is `long` only when the UTC sale date is after the UTC acquisition date plus one calendar year. A sale on the anniversary date remains `short`, even later that day; February 29 anniversaries fall on February 28 in a non-leap year. Other `holdingPeriodDays` settings use elapsed UTC days and require more than the selected threshold. Review the term before filing.

The tax year and date range filter select disposals and dated warnings using the user's local calendar dates. Invalid events with no usable date remain visible as warnings in every range. Earlier transactions remain in the ledger to supply their basis. Open lots are calculated as of the filter's end date; unrealized P&L uses the latest locally stored asset price, which can be newer than that date. Missing local prices leave unrealized P&L unavailable for the asset.

CSV exports one row per consumed lot, with asset, acquired date, disposed date, quantity, proceeds, basis, gain/loss, term, and method. CSV quantities are rounded to eight decimal places and USD values to cents. JSON includes the full-precision rows, totals, range, and warnings. Both exports use the displayed date range; the assistant also provides converted display-currency totals. No database migration is required: the selected method uses a separate configuration row, included in configuration exports.

## Move coins between exchanges: how to record it

Track3 only sees balances at each refresh. If you buy more of a coin and move everything to another exchange between two refreshes, one refresh records a `sell` on the old exchange and a single, larger `buy` on the new one. The amounts do not match, so the report cannot pair them: the sell counts as a real disposal with a gain or loss, the buy becomes one new lot at the refresh price, and the original cost basis is lost. The report flags the sell as a possible transfer.

Example: 1 BTC bought on Binance at 60,000. You buy 1 more and move 2 BTC to Bitget; the refresh price is 90,000. Track3 records Binance `sell` 1 and Bitget `buy` 2. Before the fix the report shows a 30,000 gain and one 2 BTC lot at 90,000.

Fix it in two steps, both in one dialog:

1. Open the coin, edit the larger `buy`, and choose **Split**. (From the cost basis page, **Resolve** next to a possible transfer opens the coin with the sell and that buy marked.) Track3 prefills the split when it finds exactly one sell or withdraw in another wallet of the same refresh that is more than 1% smaller: a `deposit` of the transferred amount and a `buy` of the rest. Enter the price you really paid for the new buy.
2. Leave **Also change the sell in (the old exchange) to a withdraw** ticked and choose **Apply**. The `withdraw` on the old exchange and the `deposit` on the new one are in different wallets, have the same amount and are within seven days, so the report pairs them as a transfer.

After that the example has no disposal and no warning: one lot of 1 BTC keeps the 60,000 basis and its original date, and one lot of 1 BTC has the price you entered.

Rules of a split:

- The parts must add up to the original amount exactly. Apply stays disabled until they do, and the last part is always the remainder. Track3 compares the amounts as decimals, not as floating point numbers, in the dialog, before the command is sent, and again inside the database transaction.
- A split has 2 to 10 parts. Each part has its own amount, type and price; it keeps the snapshot, wallet, symbol and time of the original.
- The split is one database transaction: the original row is replaced by its parts, or nothing changes. It is recorded in the snapshot's edit log. There is no merge or undo; to change a part afterwards, edit its type or price.
- When the buy is smaller than the sell in the other wallet, Track3 does not suggest a split of the buy. You can still split by hand.
- With sync on, the split reaches other devices as an ordinary snapshot edit. See the limitation for parts with the same amount in `docs/sync.md`.
