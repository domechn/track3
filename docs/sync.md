# Track3 sync protocol (v1)

## Storage and encryption

Sync objects use an S3 compatible bucket over HTTPS, including custom HTTPS
ports. Local MinIO development can use `http://localhost` or
`http://127.0.0.1` on any port. The Tauri HTTP capability grants these origins;
the sync client itself rejects other plaintext HTTP endpoints. A virtual host
endpoint requires a bucket name that works as a DNS label and a TLS certificate
covering the resulting bucket host. Path style works with MinIO and endpoints
that have a path prefix.

The plaintext `sync-header` object contains format version 1, a random 16 byte
salt, Argon2id settings (64 MiB, 3 iterations, one lane), and an encrypted key
check. A passphrase derives a 32 byte root key with Argon2id. HKDF-SHA-256
with salt `track3-sync-v1` derives an AES-256-GCM key with info
`object-encryption`, an HMAC naming key with info `object-names`, and a
configuration fingerprint key with info `config-fingerprints`.
The key check detects
a wrong passphrase or damaged header. Losing the sync passphrase makes the
synced data unrecoverable. Anyone with the header can attempt offline
passphrase guesses, so the passphrase must be strong.

Each encrypted object is a JSON envelope with version 1, a random 12 byte
AES-GCM nonce, and AES-256-GCM ciphertext with a 128 bit tag. Authenticated
additional data binds the ciphertext to its remote object path and format
version. The lower-level `EncryptedStore` also binds its logical path inside
the ciphertext. An HKDF derived naming key separates object naming from
encryption.

The provider can see the bucket, object classes, object count, sizes,
modification times, request timing, `sync-header` KDF settings, and each
device UUID. It cannot read values, passphrases, logical snapshot IDs, or
message content. The provider can delete objects or replay older valid
ciphertext; AES-GCM detects edits and object swaps but cannot detect rollback
by itself. S3 credentials are sent only in SigV4 authorization headers over
HTTPS or to the explicitly allowed local HTTP endpoints.

The engine checks that the provider rejects `If-None-Match: *` on an existing
object and stale `If-Match` ETags before each write round. Both HTTP 409
`ConditionalRequestConflict` and 412 `PreconditionFailed` mean a conditional
write conflict. Conditional PUTs are never blindly retried after a server
failure because the first attempt may already have succeeded. A provider that
ignores write conditions cannot safely host multi-device sync.

## Device objects

Each installation stores a random device UUID and hybrid logical clock in its
local `sync_state` table. The state also stores the header salt; when the
configured bucket has a different header, the device keeps its UUID, clock,
pending snapshot deletions, tracked chat sessions, and pending chat deletions,
but clears publication markers so it can upload
its local data again without losing unpublished deletions. It writes
only to `devices/<device UUID>/`. A snapshot
object contains one refresh UUID and its `assets_v2`, `asset_prices`, and
`transactions` rows. It is immutable. Remote SQLite row IDs are translated to
new local IDs when importing prices and transactions. A transaction and a
`sync_applied_objects` marker make repeat imports harmless.

Configuration uses one object per changed key and version. The key
classification is in `src/middlelayers/sync/config-keys.ts`. Exchange, wallet, stock
broker, and assistant settings are decrypted from local storage before the
passphrase encryption, then encrypted with the destination's local key after
pull. They are included when the `secrets` category is enabled (the default).
Local sync state stores keyed HMAC fingerprints of config values, including
secrets, rather than plain SHA-256 digests of decrypted keys.
License, app version, machine ID, backup paths, and import bookkeeping stay
local. Rebalance targets use the `rebalance` category. Goals and alert rules
stay on each device; there is no Goals sync switch.

If a joining device already has a different value for the same config key,
sync keeps the local value and records a persistent conflict by key ID. In
Sync settings, **Keep local** publishes that value with a clock newer than
the conflicting remote version; **Use remote** applies the remote value. No
secret value appears in the conflict state or UI. This uses an explicit
choice instead of a local backup: the original value remains in place until
the user chooses. The choice applies to the whole exchange, wallet, stock, or
assistant config row. Snapshot rows remain local when their UUID is unique.

Before applying a remote snapshot deletion, sync reads the local snapshot
even if the revision index reports no change. An unpushed content change or
a newer local edit keeps the snapshot and publishes a newer keep event.
After a store reset, a missing local hash alone does not count as a change:
sync compares available remote content first and rebuilds the baseline used
to publish later edits. Chat deletions similarly retain a newer local session
or unpushed change, and a retained session gets a newer timestamp so other
devices can pull it.

Config LWW compares `(physical milliseconds, counter, device UUID)` from
the HLC. A local value gets its clock when an enabled sync round first detects
that its HMAC fingerprint changed, not when the user saves it. Pending values
keep that clock through retries. Thus the winning value follows detection
time and HLC ordering, not necessarily the time of the user's edit: an older
offline edit detected in a later round can replace a newer edit from another
device. On a device with no prior clock for a key, an existing remote value
wins the initial conflict.

Tombstone objects contain a refresh UUID, an HLC timestamp, and a `deleted`
flag. A deletion masks the snapshot even if another device still has it. Undo
emits a newer event with `deleted: false`, allowing the immutable snapshot to
be imported again. The optimistic snapshot delete toast calls
`recordDeletion` and `recordUndo` through `delete-hook.ts` when sync is active.
Local snapshot changes are detected from the last synced content hash.
SQLite revision triggers identify changed snapshot UUIDs so unchanged history
is not read and hashed on every sync round. After a successful deletion round,
the `sync_state` row drops cached asset and transaction rows for deleted
snapshots and rebuilds them after Undo. Snapshot hashes and edit events remain
for reconciliation. The single JSON row still grows with active snapshot
count and retained history.
Edits and individual asset deletions publish
a versioned snapshot edit; applying an edit replaces that snapshot in one
SQLite transaction. Per-asset deletion events and transaction field events
merge across concurrent edits. A whole
snapshot deletion publishes a tombstone, including when it happened while the
sync engine was unregistered. A snapshot tombstone wins over a concurrent edit.

Splitting a transaction (see `docs/cost-basis.md`) needs no protocol change. The
split deletes one transaction row and inserts its parts locally, the snapshot
hash changes, and the next round publishes an ordinary snapshot edit that
replaces the snapshot on the other devices. Known limitation: a transaction
field event is keyed by asset type, wallet, symbol, amount, `txnCreatedAt` and
`createdAt`, not by row id, and the parts of a split keep both timestamps of the
original. Two parts with the same amount in the same wallet therefore share one
key. The split itself arrives intact, with each part's own price and type. A
later price or type edit on the last of those identical-amount parts is applied
to both of them on the other devices, while the editing device keeps its own
rows, so the devices can disagree on the price or type of those parts until one
is edited again. Amounts are never affected. Parts with different amounts have
different keys. The split dialog shows a hint when two parts have the same
amount; `engine.test.ts` documents the behaviour.

Each chat session revision has its own encrypted object. New messages receive
an ID and append timestamp in the local encrypted session file. Merge takes
the union of messages by ID and orders them by timestamp, then ID. Legacy messages
without IDs receive stable IDs derived from session ID, index, and message
content on export. This preserves old conversations while newly merged
messages retain IDs in the encrypted session file. The local adapter reuses
unchanged sessions in memory based on SQLite metadata, avoiding repeated
file reads and decryption in each round. Session deletions publish
their own tombstones, and the manifest retains only the current session
revision. After a deletion is published, `sync_state` drops the session's
old content hash and tracked-session marker.

A chat's list state travels in the existing `pinned` field: 0 = listed,
1 = pinned, 2 = archived (added after 0.9.34). Archive needs no migration and adds no key
to the row or the sync object. Session metadata merges by `updatedAt`, then by
canonical content, so an archive survives a copy from 0.9.34 that carries the
same timestamp with `pinned` 0. Limits on 0.9.34 and older: an archived chat
shows as a normal chat in the list (it sorts first within its day group,
because SQL orders by `pinned DESC`), and any later write there (a new message,
rename, pin or unpin) stores `pinned` 0 with a newer `updatedAt`, which
unarchives the chat on every device. Payloads above the single-object
plaintext limit are split into
encrypted 8 MiB parts referenced by their encrypted root object; each part
has its own checksum. A published revision supersedes old copies, which are
removed from the device's prefix after the manifest write succeeds. Payloads
are capped at 256 MiB.

The manifest retains only the latest config value and tombstone per key from
each device. Older encrypted config and tombstone objects can remain in the
bucket but are no longer referenced by the manifest. Immutable snapshot
entries still accumulate. A serialized encrypted manifest above 8 MiB or
100,000 entries is rejected on read or write.
The byte cap is expected to bind first, around 30,000–40,000 entries depending
on ID and version lengths. Once reached, new pushes fail until the protocol
supports smaller manifests. A future protocol should shard immutable snapshot
entries, for example by month, and publish an authenticated per-device shard
index last. Existing v1 readers must not mistake a partial sharded view for
the complete history.

Manifests may include a 60 character encrypted device name. Readers accept
older manifests without a name. The current device publishes its name on the
next sync; labels assigned locally to other devices remain local overrides.

V1 does not garbage collect published snapshot tombstones or their underlying
snapshot objects. Removing either without a safe checkpoint could let a
long-offline device republish a deleted snapshot. Tombstone GC needs a
versioned checkpoint acknowledged by every active device, a way to retire
devices that will never return, and a rule that forces retired or stale devices
to rebuild from that checkpoint before they can publish again. Only then can
older tombstones and masked snapshot objects be removed.

## Sync round

1. Validate `sync-header` with the passphrase.
2. List device prefixes with `delimiter=/` at unlock, on **Sync now**, and at
   most every six hours while unlocked. Reuse the local device list between
   listings. Providers that ignore or reject the delimiter use a full listing
   for the rest of the session. Fetch each known device's manifest with
   `If-None-Match` and reuse its locally cached decrypted manifest on 304.
   The per-device manifest is the only publication point for its objects.
3. Download unknown referenced objects with up to four requests in flight,
   then apply them in manifest order. Enforce the 32 MiB encrypted object
   size limit and the 256 MiB multipart payload limit,
   verify SHA-256 of the encrypted bytes, authenticate and decrypt, then import
   snapshots by UUID. Merge configuration with HLC ordering (physical
   milliseconds, counter, device UUID) and sessions by message ID.
   Remote clocks more than 24 hours ahead of the local clock are rejected
   and retried on a later round.
4. Write new local objects with `If-None-Match: *`. Rewrite the encrypted
   local manifest after each batch of 1,000 successful object writes and after
   the final batch. Each rewrite uses `If-Match` against the ETag returned by
   the previous manifest write (`If-None-Match: *` on creation). A failed
   object write leaves an unreferenced object; the next round verifies and
   reuses it.
5. Persist local sync state and notify the app through the soft refresh event.

`SyncEngine.syncOnce({ signal, onProgress, categories })` returns counts,
conflicts, and sanitized errors. `dryRun()` estimates changes without writing
the database or object store. `status()` exposes the local device ID, clock,
and last successful sync time.
Each round also reports in-memory diagnostics: total and phase milliseconds
(header read, key derivation, discover/list, manifest downloads, pull, local
scan, state saves, push, manifest writes, prune); request counts and sent and
received bytes by GET, PUT, LIST, DELETE, and HEAD and by outcome; retry count,
total retry wait, timeouts; the last saved `sync_state` JSON byte size; cached
snapshot hashes, manifest entries, and known token counts; and the five slowest
store calls as method, phase, and milliseconds. The last round also includes
`roundsLastHour` and `requestsLastHour`, counted in a session-only one-hour
ring. A retried S3 call counts every
network attempt, including its 429 or 5xx response. Retry outcomes also appear
in their failure category. LIST received bytes are the XML response size;
failed response bodies count only when the provider reports Content-Length.
State-save time is also included in the active phase, so phase times overlap
and may add up to more than the total.
The status indicator's Details section shows the last round and can copy only
this numeric diagnostic object. It never includes object paths, endpoints,
bucket names, device names, config values, or credentials. Diagnostics are
not written to the database or bucket.
To use the desktop adapter, construct it with `createSqliteSyncEngine`; call
the returned `unregister` when sync is disabled. `SyncRuntime` owns the
desktop adapter, session passphrase, and `SyncScheduler`. The scheduler
debounces triggers, keeps one round in flight, runs automatic refresh rounds
at least 60 seconds apart, throttles focus, and retries
failed rounds after about 5 s, 30 s, 2 min, 10 min, and 30 min (each within
20%). Repeated errors with progress keep the partial warning and use the
same retry ladder for automatic rounds, capped at 30 minutes; **Sync now**
can run immediately. Push-side failures without progress also keep retrying
at the 30-minute cap so new local data can be published. `Failed to apply …`
and `Failed to read local …` errors without progress also keep retrying every
30 minutes; they do not stop after two identical rounds. Only pull-side errors
without progress may stop after two identical rounds. After the fifth
retry fails for a thrown error, or after two pull-side failed rounds with
the same errors and no progress in that error sequence, it stops automatic retry and marks the indicator
accordingly. Refresh, focus, and start triggers during the backoff or the
pause do not start a round or reset the count; only **Sync now**, saving the
sync settings, or a successful round does. The retry count and next retry time
are stored with the encrypted local sync settings, so a restart waits for the
pending retry instead of starting a new sequence. The optional `hadProgress`
flag keeps a progressing error on its bounded ladder after a restart; older
builds ignore the flag. It never blocks a portfolio
refresh.

S3 metadata requests have a 30-second deadline; encrypted object transfers
have a base 120-second request deadline. PUTs and GET/LIST response bodies
scale with transfer size at one second per 100 KB, capped at 30 minutes.
The scheduler times out a round after three minutes
without progress or a completed S3 request, and caps every round at six hours.
The idle limit also covers local work before the first request. The scheduler
waits for a timed-out round to settle before starting another one. Stopping
sync waits up to five seconds for an aborted round; **Forget remote data**
leaves remote objects untouched if the round is still running and can be
retried after it finishes.

Malformed individual objects, and snapshots the local importer rejects for a
reason that depends only on their content, are parked: retried after 24 hours,
then every 7 days. **Sync now** tries parked import failures again right away,
so an app update that fixes the importer does not wait out the park. They are
counted as skipped, stay listed in Details with
their sanitized reason, and do not fail the round. Remote objects are never
changed or deleted. A missing remote object or 404 is reported as
`read-failed:missing` and uses the same one-day, then seven-day park.
Transient object read failures use a separate 5-minute,
30-minute, 2-hour, then 6-hour retry ladder (capped at 6 hours). This also
parks multipart snapshots after a failed part without retaining part bodies.
**Sync now** can retry a transiently parked or missing object once per object
per 10 minutes. A parked config read still defers config decisions. Rounds that
only skip parked objects end idle with a warning; permanently damaged remote
data needs repair before it can be imported.
A missing remote header, invalid passphrase, access error, or invalid configuration
stops automatic retries and shows the reason. The first
round downloads existing manifests and merges without deleting local-only
snapshots. Old tombstone and version objects remain for now; compaction needs a
device acknowledgement or retention policy so an offline device cannot
resurrect deleted data.

## Fiat holdings and older devices

An Others entry confirmed as a fiat currency is a fiat holding inside the app
(`fiat:<CODE>`), but it is never written with `asset_type = 'fiat'`. Snapshot
rows, transactions, exports and rebalance targets store it as a stock row whose
symbol is `<CODE>..FIAT` (for example `CAD..FIAT`). Version 0.9.32 and older
only accept `crypto` and `stock`, and their refresh rejects a whole payload with
any other type, so a fiat type would stop every later refresh on such a device.
No exchange ticker contains `..`, IBKR positions in that form are dropped, and
the form passes every 0.9.32 symbol rule, so it never meets a real crypto or
stock identity. `src/middlelayers/entities/fiat-storage.ts` maps it at the
database boundary: `selectFromDatabase*` and the handlers return the fiat form,
writes and exports use the stored form, and raw `db.select` reads (sync,
`readSnapshot`, import preview) stay in the stored form. The answer is kept as
`kind` plus `kindSymbol` on the Others entry, which 0.9.32 preserves.

What a 0.9.32 device does with a synced fiat holding (checked against the
release by `node scripts/compat/run-fiat-0932.mjs`):

- It shows a stock holding `CAD..FIAT` at the price saved in the snapshot.
- It does not know `kind`, so its refresh values the entry as the token `CAD`.
  It records a `withdraw` of the `CAD..FIAT` row at its last price, keeps the
  zero marker row, and, only if a `CAD` token quote exists, a `buy` of that
  token. The refresh is persisted; nothing is rejected.
- The next refresh on a current device records a `buy` of the fiat holding at
  its rate (and a sale or withdrawal of the `CAD` token, if 0.9.32 bought one).
  While both versions refresh, the history alternates like this, so upgrade
  every device that refreshes.
- A rename on 0.9.32 keeps `kind` and `kindSymbol`; a current device then sees
  an answer for a different symbol and asks again.

## Request cost and back-off

Automatic refresh waits at least 60 seconds after the previous round ended;
focus retains its own 60-second throttle. An unfinished push lists the local
device prefix once per engine session, then reuses those keys until the push
finishes. New objects are still protected by conditional PUT and its 412
response. Every round still reads `sync-header`: skipping that read would
delay detection of a remote header replacement and breaks the current reset
and deletion recovery paths.

These counts come from `request-cost.test.ts`, which routes the real sync
runtime and S3 client through the repository's FakeS3 for one simulated hour.
The test includes transport retries. Triggers are focus every 60 seconds and
refresh every 30 seconds. B, C, F1, and F2 use two devices and create progress
on every trigger; A uses healthy idle devices. Before counts are from the
read-only request audit on 2026-12-05.

| scenario | before requests/hour | after requests/hour | other measured cost |
|---|---:|---:|---|
| A: healthy idle, one device | 361 | 123 | |
| A: healthy idle, three devices | 721 | 245 | |
| B: one object GET 500 | 1,441 | 375 | |
| C: multipart part 5 GET 500 | 2,521 | 393 | downloaded 10.07 GB → 0.169 GB/hour |
| F1: immutable object conflict | 1,085 | 164 | |
| F2: own manifest PUT 412 or 500 | 1,264 | 165 | total LIST 180 → 2/hour |

The in-memory hourly counters in Copy diagnostics count a request again when
the S3 client retries it. They reset when the engine session ends.

The 0.9.5 local sync state migration stops startup if the old JSON row has an
unexpected snapshot field shape, such as a non-string hash or known token.
The transaction rolls back and leaves the original row intact. This is
intentional: starting with only part of that state could lose local edit or
deletion history. Recover from a database backup or repair the malformed
`sync_state` row, then restart to retry the migration.

## User guide

Open **Settings → Sync**. Create a private bucket for Track3, then enter its
endpoint, region, bucket name, access key ID, and secret access key. A prefix
is optional when sharing a bucket. Use credentials scoped to that bucket and
prefix with list, read, write, and delete access. The connection test checks
listing, a temporary conditional write, cleanup, and an existing sync header.
It separates configuration, permission, missing bucket, network, unsupported
conditional write, damaged header, and passphrase failures without displaying
credentials.

- **Amazon S3:** enter the regional HTTPS endpoint, such as
  `https://s3.us-east-1.amazonaws.com`, the matching region, and the bucket.
  Path style works; virtual host style requires a bucket DNS name and a TLS
  certificate for the bucket host.
- **Cloudflare R2:** enter
  `https://<account-id>.r2.cloudflarestorage.com`, region `auto`, and the
  bucket. Enable path style.
- **MinIO:** enter its HTTPS endpoint and configured region with path style.
  Local development may use `http://localhost:<port>` or
  `http://127.0.0.1:<port>`. Plain HTTP to a remote host is rejected.

Choose a unique passphrase of at least 16 characters. When creating a new sync
bucket, confirm it before enabling. A device joining an existing bucket only
needs the existing passphrase. **The sync passphrase can NEVER be recovered.** Losing it makes all
remote data permanently unreadable, even with valid S3 credentials. Store it
in a safe place before enabling. Track3 keeps the passphrase and derived key in
memory only for the current unlocked session. After a restart, unlock sync from the status
indicator or Sync settings; automatic sync starts after unlock.

On macOS and iOS/iPadOS, **Unlock sync with Touch ID / Face ID** in Sync
settings is an optional shortcut for that unlock. It is off by default and can
be turned on only while sync is unlocked. It stores the derived sync key (not
the passphrase and not the S3 credentials) in this device's system keychain,
never in iCloud Keychain, and reads it only after Touch ID, Face ID or the
device password. At the next start Track3 shows the system
prompt once; if you cancel it, or it fails for any reason, the passphrase
field is still there and says why. Anyone who can pass the device's
biometrics or knows the device password can then unlock sync on this device,
so keep the switch off on a shared device. Turning the switch off, disabling
sync, turning off sync on this device, forgetting remote data or pointing
sync at another bucket deletes the stored key. The switch is not a backup:
keep the passphrase or a recovery file. It is not available on Windows or
Linux.

macOS has two modes. In a build signed with the keychain entitlement
(**strong**), and on iOS/iPadOS, the system keychain enforces the Touch ID
check for every program and the key is readable only on this device. The
current macOS release is ad-hoc signed and cannot use that keychain, so it
uses the **app-gated** mode: the key is stored in the login keychain and
Track3 itself asks for Touch ID before it reads the key. That stops someone
who uses your unlocked Mac and opens Track3. It does not stop other software
running as your user, which can ask the login keychain for the key without
Track3's check. The settings row says so whenever this mode is active. After
an update of an ad-hoc build macOS may show its own keychain dialog or block
the read; Track3 then asks for the passphrase and keeps the stored key, and
turning the switch off and on stores it again.
Details, limits and the checks still to be done on real devices are in
[`docs/sync-biometric-unlock.md`](sync-biometric-unlock.md).

The category switches cover snapshot history, settings, exchange/wallet/
assistant secrets, rebalance targets, and assistant chats. Goals and alerts
stay on each device. Older saved sync settings with a `goals` flag still load;
the flag is ignored. Secrets are decrypted from each
device's local configuration and encrypted with the sync passphrase before
upload. Sync also stores S3 credentials in this device's encrypted
configuration row `991`; it never uploads that row. If that row cannot be
read, the status indicator and Sync settings ask for the S3 settings again;
sync remains off until those settings are saved. Licenses, local backup
paths, and machine IDs stay local. A first join with differing local settings
waits for a choice in Sync settings before applying either value.

Sync runs after unlock at app start, after a successful refresh, when the
window regains focus, and on **Sync now**. A change during a running round
starts one more round when it finishes. The small indicator shows progress,
errors, conflicts, and the last round's pulled and pushed counts. Pulling
snapshots refreshes the portfolio once after the round and shows the source
device IDs or names. This device's name is shared through its encrypted
manifest; names assigned to other devices stay local. The current installation
is marked **This device**. Device timestamps show the last manifest upload, which
can be earlier than the last sync round. A snapshot deletion and Undo publish matching tombstone
events; the delete sync waits until the Undo window ends so other devices do
not see a transient delete when Undo is pressed. **Disable sync** in Settings
stops future sync while retaining the saved S3 settings and local and remote
data. **Turn off sync** in the status indicator clears this device's saved S3
settings. Use **Forget remote data** in Settings before turning off this device
if you need to remove data from the bucket. Forget requires typing `FORGET`;
it deletes `sync-header` and `devices/` objects inside the configured prefix,
then disables sync.
It leaves local data and unrelated bucket objects untouched. Disable sync on
other devices first; a device that remains active can upload its local data
again. Re-enabling this device after forgetting remote data also uploads its
remaining local data.
