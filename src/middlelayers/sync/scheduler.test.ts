import { afterEach, describe, expect, it, vi } from "vitest";
import { SyncScheduler } from "./scheduler";
import type { SyncRetryState } from "./settings";
import { createSyncDiagnostics } from "./diagnostics";
import type { SyncReport } from "./engine";
import { FakeS3, S3Error } from "./object-store";

const success: SyncReport = { pulled: 1, pushed: 2, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [] };
const nothing: SyncReport = { ...success, pulled: 0, pushed: 0 };
const random = () => 0.5;

afterEach(() => vi.useRealTimers());

describe("SyncScheduler", () => {
  it("keeps last round diagnostics when the round throws", async () => {
    const diagnostics = { wallMs: 42, retries: 2 } as NonNullable<SyncReport["diagnostics"]>;
    const scheduler = new SyncScheduler(async (_signal, _activity, onDiagnostics) => {
      onDiagnostics(diagnostics);
      throw new S3Error("private object name", 503);
    }, { retryDelaysMs: [60_000] });
    await scheduler.syncNow();
    expect(scheduler.status().phase).toBe("error");
    expect(scheduler.status().diagnostics).toBe(diagnostics);
    await scheduler.stop();
  });
  it("debounces start and refresh triggers into one round", async () => {
    vi.useFakeTimers();
    const run = vi.fn(async () => success);
    const scheduler = new SyncScheduler(run, { debounceMs: 20 });
    scheduler.trigger("start");
    scheduler.trigger("refresh");
    await vi.advanceTimersByTimeAsync(20);
    expect(run).toHaveBeenCalledTimes(1);
    expect(scheduler.status().report).toEqual(success);
    scheduler.stop();
  });
  it("defers automatic refresh until 60 seconds after the previous round ends", async () => {
    vi.useFakeTimers();
    const run = vi.fn(async () => nothing);
    const scheduler = new SyncScheduler(run, { debounceMs: 10 });
    await scheduler.syncNow();
    scheduler.trigger("refresh");
    await vi.advanceTimersByTimeAsync(59_999);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
    await scheduler.syncNow();
    expect(run).toHaveBeenCalledTimes(3);
    scheduler.stop();
  });
  it("backs off repeated errors even when every round pushes data", async () => {
    vi.useFakeTimers();
    const failed = { ...success, errors: ["Failed to push snapshot object"] };
    const run = vi.fn(async () => failed);
    const retryStates: Array<SyncRetryState | undefined> = [];
    const scheduler = new SyncScheduler(run, { random, debounceMs: 10, onRetryState: (retry) => retryStates.push(retry) });
    await scheduler.syncNow();
    expect(scheduler.status()).toMatchObject({ phase: "idle", partial: true, failures: 1 });
    expect(retryStates.at(-1)).toMatchObject({ failures: 1, nextRetryAt: Date.now() + 5_000 });
    scheduler.trigger("refresh");
    await vi.advanceTimersByTimeAsync(4_999);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
    expect(scheduler.status()).toMatchObject({ phase: "idle", partial: true, failures: 2 });
    expect(retryStates.at(-1)).toMatchObject({ failures: 2, nextRetryAt: Date.now() + 30_000 });
    scheduler.trigger("refresh");
    await vi.advanceTimersByTimeAsync(29_999);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(3);
    await scheduler.syncNow();
    expect(run).toHaveBeenCalledTimes(4);
    scheduler.stop();
  });
  it("counts an error set as repeated when only duplicate counts change", async () => {
    vi.useFakeTimers();
    const error = "Failed to push snapshot object";
    const run = vi.fn().mockResolvedValueOnce({ ...success, errors: [error, error] })
      .mockResolvedValue({ ...success, errors: [error] });
    const scheduler = new SyncScheduler(run, { random });
    await scheduler.syncNow();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(scheduler.status()).toMatchObject({ phase: "idle", partial: true, failures: 2,
      nextRetryAt: Date.now() + 30_000 });
    scheduler.stop();
  });
  it("keeps its ladder step when progressing error sets alternate", async () => {
    vi.useFakeTimers();
    let round = 0;
    const scheduler = new SyncScheduler(async () => ({
      ...success, errors: [round++ < 2 || round % 2 === 0
        ? "Failed to read local snapshot" : "Failed to apply config object"],
    }), { random });
    await scheduler.syncNow();
    expect(scheduler.status().failures).toBe(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(scheduler.status().failures).toBe(2);
    await vi.advanceTimersByTimeAsync(60 * 60_000 - 5_000);
    expect(round).toBeLessThanOrEqual(123);
    expect(round).toBeGreaterThan(5);
    expect(scheduler.status().failures).toBeGreaterThanOrEqual(2);
    expect(scheduler.status().retryStopped).not.toBe(true);
    expect(scheduler.status().nextRetryAt).toBeGreaterThan(Date.now());
    scheduler.stop();
  });
  it("resets the progress ladder after a clean round", async () => {
    vi.useFakeTimers();
    const failed = { ...success, errors: ["Failed to read local snapshot"] };
    const run = vi.fn().mockResolvedValueOnce(failed).mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(nothing).mockResolvedValue(failed);
    const scheduler = new SyncScheduler(run, { random });
    await scheduler.syncNow();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(scheduler.status().failures).toBe(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(scheduler.status().failures).toBeUndefined();
    await scheduler.syncNow();
    expect(scheduler.status().failures).toBe(1);
    scheduler.stop();
  });
  it("pushes new local data by the capped 30-minute retry while errors continue", async () => {
    vi.useFakeTimers();
    let local = false;
    let pushedAt: number | undefined;
    const run = vi.fn(async () => {
      const pushed = local ? 1 : 0;
      if (local) { pushedAt = Date.now(); local = false; }
      return { ...nothing, pulled: 1, pushed, errors: ["Failed to push snapshot object"] };
    });
    const scheduler = new SyncScheduler(run, { random });
    await scheduler.syncNow();
    for (const delay of [5_000, 30_000, 120_000, 600_000]) await vi.advanceTimersByTimeAsync(delay);
    expect(scheduler.status()).toMatchObject({ phase: "idle", failures: 5, nextRetryAt: Date.now() + 1_800_000 });
    local = true;
    const availableAt = Date.now();
    scheduler.trigger("refresh");
    await vi.advanceTimersByTimeAsync(1_800_000);
    expect(pushedAt).toBe(availableAt + 1_800_000);
    scheduler.stop();
  });
  it("keeps polling a pull error after progress so later local data can be pushed", async () => {
    vi.useFakeTimers();
    let local = false;
    let rounds = 0;
    const error = "Failed to pull snapshot object";
    const run = vi.fn(async () => {
      rounds++;
      const pushed = local ? 1 : 0;
      local = false;
      return { ...nothing, pulled: rounds === 1 ? 1 : 0,
        pushed, errors: [error] };
    });
    const scheduler = new SyncScheduler(run, { random });
    await scheduler.syncNow();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(scheduler.status()).toMatchObject({ phase: "error", failures: 2,
      retryStopped: false, nextRetryAt: Date.now() + 30_000 });
    local = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(run).toHaveBeenCalledTimes(3);
    expect(scheduler.status().report?.pushed).toBe(1);
    scheduler.stop();
  });
  it("keeps the progress backoff across a restart", async () => {
    vi.useFakeTimers();
    const error = "Failed to pull snapshot object";
    let retry: SyncRetryState | undefined;
    const first = new SyncScheduler(async () => ({ ...success, errors: [error] }),
      { random, onRetryState: (value) => { retry = value; } });
    await first.syncNow();
    expect(retry).toMatchObject({ failures: 1, hadProgress: true });
    await first.stop();
    const run = vi.fn(async () => ({ ...nothing, errors: [error] }));
    const restarted = new SyncScheduler(run, { random, retry });
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(run).toHaveBeenCalledTimes(2);
    expect(restarted.status()).toMatchObject({ phase: "error", retryStopped: false,
      nextRetryAt: Date.now() + 120_000 });
    restarted.stop();
  });
  it("keeps retrying a push-side error that makes no progress", async () => {
    vi.useFakeTimers();
    const run = vi.fn(async () => ({ ...nothing, errors: ["Failed to write sync manifest"] }));
    const scheduler = new SyncScheduler(run, { random });
    await scheduler.syncNow();
    for (const delay of [5_000, 30_000, 120_000, 600_000, 1_800_000]) await vi.advanceTimersByTimeAsync(delay);
    expect(run).toHaveBeenCalledTimes(6);
    expect(scheduler.status().retryStopped).toBe(false);
    expect(scheduler.status().nextRetryAt).toBe(Date.now() + 1_800_000);
    scheduler.stop();
  });

  it("keeps manual rounds single flight", async () => {
    let complete!: (report: SyncReport) => void;
    const run = vi.fn(() => new Promise<SyncReport>((resolve) => { complete = resolve; }));
    const scheduler = new SyncScheduler(run);
    const first = scheduler.syncNow();
    const second = scheduler.syncNow();
    expect(run).toHaveBeenCalledTimes(1);
    complete(success);
    await Promise.all([first, second]);
    expect(scheduler.status().phase).toBe("idle");
    scheduler.stop();
  });
  it("runs one more round when a refresh arrives during a running round", async () => {
    vi.useFakeTimers();
    let complete!: (report: SyncReport) => void;
    const run = vi.fn().mockImplementationOnce(() => new Promise<SyncReport>((resolve) => { complete = resolve; }))
      .mockResolvedValue(success);
    const scheduler = new SyncScheduler(run, { debounceMs: 10 });
    const first = scheduler.syncNow();
    scheduler.trigger("refresh");
    await vi.advanceTimersByTimeAsync(10);
    complete(success);
    await first;
    await vi.advanceTimersByTimeAsync(59_999);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
    scheduler.stop();
  });

  it("keeps the backoff when refresh and focus arrive after an error", async () => {
    vi.useFakeTimers();
    const run = vi.fn().mockResolvedValueOnce({ ...nothing, errors: ["Failed to read sync manifest"] })
      .mockResolvedValueOnce(success).mockResolvedValueOnce(success);
    const scheduler = new SyncScheduler(run, { debounceMs: 5, retryDelaysMs: [100], random });
    await scheduler.syncNow();
    expect(run).toHaveBeenCalledTimes(1);
    expect(scheduler.status().error).toBe("sync");
    scheduler.trigger("focus");
    scheduler.trigger("refresh");
    await vi.advanceTimersByTimeAsync(5);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(94);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
    expect(scheduler.status().phase).toBe("idle");
    scheduler.stop();
  });

  it("backs off a partial error and stops retrying after the next parked-only round", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-28T12:00:00Z"));
    const partial = { ...success, errors: ["Failed to push snapshot object"] };
    const parked = { ...nothing, pushed: 1, skipped: 14 };
    const run = vi.fn().mockResolvedValueOnce(success).mockResolvedValueOnce(partial).mockResolvedValue(parked);
    const retryStates: Array<SyncRetryState | undefined> = [];
    const scheduler = new SyncScheduler(run, { onRetryState: (retry) => retryStates.push(retry) });
    await scheduler.syncNow();
    const lastSync = scheduler.status().lastSync;
    vi.setSystemTime(new Date("2026-10-28T13:00:00Z"));
    await scheduler.syncNow();
    expect(scheduler.status()).toMatchObject({ phase: "idle", partial: true, report: partial, lastSync });
    expect(scheduler.status().error).toBeUndefined();
    expect(scheduler.status().nextRetryAt).toBe(Date.now() + 5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(run).toHaveBeenCalledTimes(3);
    expect(scheduler.status()).toMatchObject({ phase: "idle", partial: true, report: parked, lastSync: Date.now() });
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(run).toHaveBeenCalledTimes(3);
    expect(retryStates).toEqual([
      { failures: 1, lastFailureAt: Date.parse("2026-10-28T13:00:00Z"),
        error: "sync", nextRetryAt: Date.parse("2026-10-28T13:00:05Z"), hadProgress: true },
      undefined,
    ]);
    scheduler.stop();
  });
  it("schedules a retry for undecided first-join config even when snapshots were pushed", async () => {
    vi.useFakeTimers();
    const deferred = { ...success, errors: ["Failed to read sync manifest"], configDecisionDeferred: true };
    const run = vi.fn().mockResolvedValueOnce(deferred).mockResolvedValue(success);
    const scheduler = new SyncScheduler(run, { random, retryDelaysMs: [5_000] });
    await scheduler.syncNow();
    expect(scheduler.status()).toMatchObject({ phase: "error", report: deferred, nextRetryAt: Date.now() + 5_000 });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(run).toHaveBeenCalledTimes(2);
    expect(scheduler.status().phase).toBe("idle");
    scheduler.stop();
  });
  it("keeps retrying deferred config decisions when other data progresses", async () => {
    vi.useFakeTimers();
    const deferred = { ...success, errors: ["Failed to read sync manifest"], configDecisionDeferred: true };
    const run = vi.fn(async () => deferred);
    const scheduler = new SyncScheduler(run, { random });
    await scheduler.syncNow();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(run).toHaveBeenCalledTimes(2);
    expect(scheduler.status()).toMatchObject({ phase: "error", failures: 2,
      retryStopped: false, nextRetryAt: Date.now() + 30_000 });
    scheduler.stop();
  });
  it("schedules a retry when an undecided config read was parked without a round error", async () => {
    vi.useFakeTimers();
    const deferred = { ...nothing, skipped: 1, configDecisionDeferred: true };
    const run = vi.fn().mockResolvedValueOnce(deferred).mockResolvedValue(success);
    const scheduler = new SyncScheduler(run, { random, retryDelaysMs: [5_000] });
    await scheduler.syncNow();
    expect(scheduler.status()).toMatchObject({ phase: "error", report: deferred, nextRetryAt: Date.now() + 5_000 });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(run).toHaveBeenCalledTimes(2);
    scheduler.stop();
  });

  it("follows the transient backoff, stops, ignores triggers, and lets Sync now run once", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-28T12:00:00Z"));
    const metrics = createSyncDiagnostics(new FakeS3());
    const run = vi.fn(async () => {
      await metrics.store.getObject("sync-header");
      throw new S3Error("unavailable", 503);
    });
    const retryStates: Array<SyncRetryState | undefined> = [];
    const scheduler = new SyncScheduler(run, { debounceMs: 5, random, onRetryState: (retry) => retryStates.push(retry) });
    const started = Date.now();
    await scheduler.syncNow();
    expect(scheduler.status()).toMatchObject({ phase: "error", error: "network", failures: 1, nextRetryAt: started + 5_000 });
    for (const [round, delay] of [5_000, 30_000, 120_000, 600_000, 1_800_000].entries()) {
      for (let i = 0; i < 20; i++) scheduler.trigger("refresh");
      scheduler.trigger("focus");
      scheduler.trigger("start");
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(run).toHaveBeenCalledTimes(round + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(run).toHaveBeenCalledTimes(round + 2);
    }
    expect(scheduler.status()).toMatchObject({ phase: "error", retryStopped: true, failures: 6 });
    expect(scheduler.status().nextRetryAt).toBeUndefined();
    expect(retryStates.map((retry) => retry?.failures)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(retryStates[5]).toEqual({ failures: 6, lastFailureAt: Date.now(), error: "network", stopped: true });
    for (let i = 0; i < 20; i++) scheduler.trigger("refresh");
    scheduler.trigger("focus");
    scheduler.trigger("start");
    await vi.advanceTimersByTimeAsync(7 * 24 * 60 * 60_000);
    expect(run).toHaveBeenCalledTimes(6);
    // One round per backoff step: every round makes exactly one request here.
    expect(metrics.diagnostics.requests.GET.count).toBe(6);
    await scheduler.syncNow();
    expect(run).toHaveBeenCalledTimes(7);
    expect(scheduler.status()).toMatchObject({ phase: "error", retryStopped: false, failures: 1, nextRetryAt: Date.now() + 5_000 });
    run.mockImplementation(async () => success as never);
    await scheduler.syncNow();
    expect(run).toHaveBeenCalledTimes(8);
    expect(scheduler.status()).toMatchObject({ phase: "idle", report: success });
    expect(scheduler.status().failures).toBeUndefined();
    expect(retryStates.at(-1)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(run).toHaveBeenCalledTimes(8);
    scheduler.stop();
  });

  it("keeps each retry delay within 20 percent of the step", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-28T12:00:00Z"));
    for (const [value, delay] of [[0, 4_000], [1, 6_000]]) {
      const scheduler = new SyncScheduler(async () => { throw new S3Error("unavailable", 503); }, { random: () => value });
      await scheduler.syncNow();
      expect(scheduler.status().nextRetryAt).toBe(Date.now() + delay);
      scheduler.stop();
    }
  });

  it("stops after two identical failed rounds that made no progress", async () => {
    vi.useFakeTimers();
    const failed = { ...nothing, errors: ["Failed to read sync manifest", "Failed to pull config object"] };
    const run = vi.fn().mockResolvedValueOnce(failed)
      .mockResolvedValue({ ...failed, errors: [...failed.errors].reverse() });
    const scheduler = new SyncScheduler(run, { debounceMs: 5, random });
    await scheduler.syncNow();
    expect(scheduler.status()).toMatchObject({ phase: "error", error: "sync", retryStopped: false, failures: 1 });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(run).toHaveBeenCalledTimes(2);
    expect(scheduler.status()).toMatchObject({ phase: "error", error: "sync", retryStopped: true, failures: 2 });
    for (let i = 0; i < 20; i++) scheduler.trigger("refresh");
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(run).toHaveBeenCalledTimes(2);
    scheduler.stop();
  });

  it("advances retry after a progressing pull error without pausing new pushes", async () => {
    vi.useFakeTimers();
    const errors = ["Failed to pull snapshot object"];
    const run = vi.fn().mockResolvedValueOnce({ ...success, errors }).mockResolvedValue({ ...nothing, errors });
    const scheduler = new SyncScheduler(run, { debounceMs: 5, random });
    await scheduler.syncNow();
    expect(scheduler.status()).toMatchObject({ phase: "idle", partial: true, failures: 1 });
    scheduler.trigger("refresh");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(run).toHaveBeenCalledTimes(2);
    expect(scheduler.status()).toMatchObject({ phase: "error", retryStopped: false, failures: 2,
      nextRetryAt: Date.now() + 30_000 });
    scheduler.stop();
  });

  it("keeps retrying when the failed rounds differ", async () => {
    vi.useFakeTimers();
    const run = vi.fn().mockResolvedValueOnce({ ...nothing, errors: ["Failed to read sync manifest"] })
      .mockResolvedValueOnce({ ...nothing, errors: ["Failed to write sync manifest"] }).mockResolvedValue(success);
    const scheduler = new SyncScheduler(run, { random });
    await scheduler.syncNow();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(scheduler.status()).toMatchObject({ phase: "error", retryStopped: false, failures: 2 });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(run).toHaveBeenCalledTimes(3);
    expect(scheduler.status().phase).toBe("idle");
    scheduler.stop();
  });

  it("waits for a restored retry time instead of running on start", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-28T12:00:00Z"));
    const now = Date.now();
    const run = vi.fn(async () => { throw new S3Error("unavailable", 503); });
    const scheduler = new SyncScheduler(run, {
      debounceMs: 5, random, retry: { failures: 2, lastFailureAt: now - 10_000, nextRetryAt: now + 20_000, error: "timeout" },
    });
    expect(scheduler.status()).toEqual({ phase: "error", error: "timeout", failures: 2, nextRetryAt: now + 20_000 });
    scheduler.trigger("start");
    scheduler.trigger("refresh");
    await vi.advanceTimersByTimeAsync(19_999);
    expect(run).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(scheduler.status()).toMatchObject({ failures: 3, nextRetryAt: Date.now() + 120_000 });
    scheduler.stop();
  });

  it("stays stopped after a restart and probes once when the pause is old", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-28T12:00:00Z"));
    const now = Date.now();
    const run = vi.fn(async () => { throw new S3Error("unavailable", 503); });
    const recent = new SyncScheduler(run, { debounceMs: 5, random, retry: { failures: 6, lastFailureAt: now - 60_000, stopped: true } });
    expect(recent.status()).toMatchObject({ phase: "error", retryStopped: true });
    recent.trigger("start");
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(run).toHaveBeenCalledTimes(0);
    recent.stop();
    const old = new SyncScheduler(run, {
      debounceMs: 5, random, retry: { failures: 6, lastFailureAt: Date.now() - 24 * 60 * 60_000, stopped: true },
    });
    expect(old.status()).toEqual({ phase: "idle" });
    old.trigger("start");
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(old.status()).toMatchObject({ phase: "error", retryStopped: true, failures: 6 });
    old.stop();
  });

  it.each(["bucket", "conditions"] as const)("retries %s errors with backoff", async (kind) => {
    vi.useFakeTimers();
    const run = vi.fn().mockRejectedValueOnce(
      kind === "bucket" ? new S3Error("bucket unavailable", 404) : new Error("Sync store does not enforce conditional writes"),
    ).mockResolvedValue(success);
    const scheduler = new SyncScheduler(run, { retryDelaysMs: [10], random });
    await scheduler.syncNow();
    await vi.advanceTimersByTimeAsync(10);
    expect(run).toHaveBeenCalledTimes(2);
    expect(scheduler.status().phase).toBe("idle");
    scheduler.stop();
  });

  it("reports a missing header without retrying it as a network failure", async () => {
    vi.useFakeTimers();
    const run = vi.fn(async () => { throw new Error("Sync has not been initialized"); });
    const scheduler = new SyncScheduler(run, { retryDelaysMs: [10] });
    await scheduler.syncNow();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(scheduler.status().error).toBe("header");
    scheduler.stop();
  });

  it("stops retrying when the remote header is malformed", async () => {
    vi.useFakeTimers();
    const run = vi.fn(async () => { throw new SyntaxError("secret header body"); });
    const scheduler = new SyncScheduler(run, { retryDelaysMs: [10] });
    await scheduler.syncNow();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(scheduler.status().error).toBe("header");
    scheduler.stop();
  });

  it("throttles focus and retries errors without throwing into callers", async () => {
    vi.useFakeTimers();
    const run = vi.fn().mockRejectedValueOnce(new Error("secret")).mockResolvedValue(success);
    const scheduler = new SyncScheduler(run, { debounceMs: 10, focusThrottleMs: 100, retryDelaysMs: [40], random });
    scheduler.trigger("focus");
    scheduler.trigger("focus");
    await vi.advanceTimersByTimeAsync(10);
    expect(run).toHaveBeenCalledTimes(1);
    expect(scheduler.status().phase).toBe("error");
    expect(scheduler.status().error).toBe("network");
    await vi.advanceTimersByTimeAsync(40);
    expect(run).toHaveBeenCalledTimes(2);
    expect(scheduler.status().phase).toBe("idle");
    scheduler.stop();
  });

  it("keeps the last successful time when a later round fails", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-28T12:00:00Z"));
    const run = vi.fn().mockResolvedValueOnce(success)
      .mockRejectedValueOnce(new S3Error("bucket unavailable", 404));
    const scheduler = new SyncScheduler(run);
    await scheduler.syncNow();
    const lastSync = scheduler.status().lastSync;
    vi.setSystemTime(new Date("2026-10-29T12:00:00Z"));
    await scheduler.syncNow();
    expect(scheduler.status()).toMatchObject({ phase: "error", error: "bucket", lastSync });
    await scheduler.stop();
  });

  it("allows Sync now to retry after a synchronous setup failure", async () => {
    const run = vi.fn().mockImplementationOnce(() => { throw new Error("setup failed"); })
      .mockResolvedValueOnce(success);
    const scheduler = new SyncScheduler(run);
    await scheduler.syncNow();
    expect(scheduler.status().phase).toBe("error");
    await scheduler.syncNow();
    expect(scheduler.status()).toMatchObject({ phase: "idle", report: success });
    await scheduler.stop();
  });

  it("aborts work when stopped", async () => {
    let runningSignal: AbortSignal | undefined;
    const scheduler = new SyncScheduler(async (signal) => {
      runningSignal = signal;
      return new Promise<SyncReport>((_, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      });
    });
    const round = scheduler.syncNow();
    await scheduler.stop();
    await round;
    expect(runningSignal?.aborted).toBe(true);
  });

  it("returns from stop after five seconds when work ignores abort", async () => {
    vi.useFakeTimers();
    const scheduler = new SyncScheduler(async () => new Promise<SyncReport>(() => {}));
    void scheduler.syncNow();
    let stopped = false;
    const stopping = scheduler.stop().then(() => { stopped = true; });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(stopped).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(stopped).toBe(true);
    await stopping;
  });

  it("does not overlap a watchdog retry with work that has not settled", async () => {
    vi.useFakeTimers();
    const store = new FakeS3();
    let finishStale!: () => void;
    store.getObject = (_key, _signal) => new Promise<null>((resolve) => { finishStale = () => resolve(null); });
    const run = vi.fn()
      .mockImplementationOnce(async (signal: AbortSignal) => {
        await store.getObject("sync-header", signal);
        return { ...success, pulled: 99 };
      })
      .mockResolvedValueOnce(success);
    const scheduler = new SyncScheduler(run, { retryDelaysMs: [10], random });
    const first = scheduler.syncNow();
    expect(scheduler.status().phase).toBe("syncing");
    await vi.advanceTimersByTimeAsync(180_000);
    expect(scheduler.status()).toMatchObject({ phase: "error", error: "timeout" });
    await first;
    await vi.advanceTimersByTimeAsync(10);
    expect(run).toHaveBeenCalledTimes(1);
    await scheduler.syncNow();
    expect(run).toHaveBeenCalledTimes(1);
    finishStale();
    await vi.advanceTimersByTimeAsync(0);
    expect(scheduler.status()).toMatchObject({ phase: "idle", report: success });
    expect(run).toHaveBeenCalledTimes(2);
    expect(scheduler.status().report?.pulled).toBe(1);
    await scheduler.stop();
  });

  it("keeps a progressing round alive past ten minutes and publishes bounded progress updates", async () => {
    vi.useFakeTimers();
    let finish!: (report: SyncReport) => void;
    let activity!: (progress?: { phase: "pull" | "push"; completed: number; total: number }) => void;
    const scheduler = new SyncScheduler((_signal, pulse) => {
      activity = pulse;
      return new Promise<SyncReport>((resolve) => { finish = resolve; });
    });
    const round = scheduler.syncNow();
    for (let minute = 1; minute <= 12; minute++) {
      await vi.advanceTimersByTimeAsync(60_000);
      activity({ phase: "push", completed: minute, total: 12 });
      expect(scheduler.status().phase).toBe("syncing");
    }
    expect(scheduler.status().progress).toEqual({ phase: "push", completed: 12, total: 12 });
    finish(success);
    await round;
    expect(scheduler.status().phase).toBe("idle");
    expect(scheduler.status().progress).toBeUndefined();
    await scheduler.stop();
  });

  it("aborts a round after three minutes without progress or a completed request", async () => {
    vi.useFakeTimers();
    let signal!: AbortSignal;
    const scheduler = new SyncScheduler((runningSignal) => {
      signal = runningSignal;
      return new Promise<SyncReport>(() => {});
    });
    const round = scheduler.syncNow();
    await vi.advanceTimersByTimeAsync(179_999);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await round;
    expect(signal.aborted).toBe(true);
    expect(scheduler.status()).toMatchObject({ phase: "error", error: "timeout" });
    const stopping = scheduler.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    await stopping;
  });

  it("keeps partial diagnostics when a timed-out round settles", async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    const diagnostics = { wallMs: 180_000, retries: 3 } as NonNullable<SyncReport["diagnostics"]>;
    const scheduler = new SyncScheduler((_signal, _activity, onDiagnostics) =>
      new Promise<SyncReport>((resolve) => {
        finish = () => { onDiagnostics(diagnostics); resolve(success); };
      }), { retryDelaysMs: [60_000] });
    const round = scheduler.syncNow();
    await vi.advanceTimersByTimeAsync(180_000);
    await round;
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(scheduler.status().diagnostics).toBe(diagnostics);
    await scheduler.stop();
  });

  it("uses completed requests to keep a round alive before object progress exists", async () => {
    vi.useFakeTimers();
    let finish!: (report: SyncReport) => void;
    let activity!: (progress?: { phase: "pull" | "push"; completed: number; total: number }) => void;
    const scheduler = new SyncScheduler((_signal, pulse) => {
      activity = pulse;
      return new Promise<SyncReport>((resolve) => { finish = resolve; });
    });
    const round = scheduler.syncNow();
    await vi.advanceTimersByTimeAsync(120_000);
    activity();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(scheduler.status().phase).toBe("syncing");
    finish(success);
    await round;
    await scheduler.stop();
  });

  it("aborts even a progressing round at the six-hour cap", async () => {
    vi.useFakeTimers();
    let activity!: () => void;
    let signal!: AbortSignal;
    const scheduler = new SyncScheduler((runningSignal, pulse) => {
      signal = runningSignal;
      activity = pulse;
      return new Promise<SyncReport>(() => {});
    });
    const round = scheduler.syncNow();
    for (let interval = 1; interval < 180; interval++) {
      await vi.advanceTimersByTimeAsync(120_000);
      activity();
      expect(signal.aborted).toBe(false);
    }
    await vi.advanceTimersByTimeAsync(120_000);
    await round;
    expect(signal.aborted).toBe(true);
    expect(scheduler.status().error).toBe("timeout");
    const stopping = scheduler.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    await stopping;
  });

  it("limits status notifications to about four progress updates per second", async () => {
    vi.useFakeTimers();
    let activity!: (progress?: { phase: "pull" | "push"; completed: number; total: number }) => void;
    let finish!: (report: SyncReport) => void;
    const scheduler = new SyncScheduler((_signal, pulse) => {
      activity = pulse;
      return new Promise<SyncReport>((resolve) => { finish = resolve; });
    });
    let updates = 0;
    scheduler.subscribe(() => { updates++; });
    const round = scheduler.syncNow();
    for (let count = 1; count <= 20; count++) {
      activity({ phase: "push", completed: count, total: 100 });
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(updates).toBeLessThanOrEqual(2);
    await vi.advanceTimersByTimeAsync(50);
    activity({ phase: "push", completed: 21, total: 100 });
    expect(scheduler.status().progress?.completed).toBe(20);
    await vi.advanceTimersByTimeAsync(250);
    expect(scheduler.status().progress?.completed).toBe(21);
    finish(success);
    await round;
    await scheduler.stop();
  });

  it("publishes the latest incomplete progress after the throttle window", async () => {
    vi.useFakeTimers();
    let activity!: (progress?: { phase: "pull" | "push"; completed: number; total: number }) => void;
    let finish!: (report: SyncReport) => void;
    const scheduler = new SyncScheduler((_signal, pulse) => {
      activity = pulse;
      return new Promise<SyncReport>((resolve) => { finish = resolve; });
    });
    const round = scheduler.syncNow();
    activity({ phase: "push", completed: 1, total: 10 });
    await vi.advanceTimersByTimeAsync(10);
    activity({ phase: "push", completed: 2, total: 10 });
    await vi.advanceTimersByTimeAsync(10);
    activity({ phase: "push", completed: 3, total: 10 });
    expect(scheduler.status().progress?.completed).toBe(1);
    await vi.advanceTimersByTimeAsync(230);
    expect(scheduler.status().progress?.completed).toBe(3);
    finish(success);
    await round;
    await scheduler.stop();
  });
});
