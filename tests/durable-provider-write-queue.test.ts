import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DurableProviderWriteQueue, ProviderWriteQueueRunner } from "../src/services/durable-provider-write-queue.js";
import { AccountSyncLockUnavailableError } from "../src/services/account-sync-lock.js";

const sample = {
  provider: "animego" as const,
  kind: "progress" as const,
  externalId: "12345",
  titleUrl: "https://animego.me/anime/example-12345",
  payload: { progress: 4 },
};

describe("durable provider write queue", () => {
  afterEach(async () => {
    vi.unstubAllGlobals();
    const queue = new DurableProviderWriteQueue();
    for (const job of await queue.list()) await queue.remove(job.id);
  });

  it("persists jobs and retries transient failures with backoff", async () => {
    const first = new DurableProviderWriteQueue();
    const job = await first.enqueue(sample);
    const second = new DurableProviderWriteQueue();
    expect((await second.list()).map(item => item.id)).toContain(job.id);
    const result = await second.process(async () => { throw new Error("offline"); }, { now: Date.now() + 1 });
    expect(result.failed).toBe(1);
    const saved = (await first.list())[0]!;
    expect(saved.state).toBe("pending");
    expect(saved.attempts).toBe(1);
    expect(saved.lastError).toBe("offline");
  });

  it("coalesces superseded pending writes for the same title and operation", async () => {
    const queue = new DurableProviderWriteQueue();
    const first = await queue.enqueue(sample);
    const second = await queue.enqueue({ ...sample, payload: { progress: 8 } });
    const jobs = await queue.list();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.id).toBe(second.id);
    expect(jobs[0]?.payload.progress).toBe(8);
    expect(jobs[0]?.id).not.toBe(first.id);
  });

  it("a queued delete supersedes older pending writes for the same AnimeGO title", async () => {
    const queue = new DurableProviderWriteQueue();
    await queue.enqueue({ ...sample, kind: "rating", payload: { rating: 8 } });
    await queue.enqueue({ ...sample, kind: "status", payload: { status: "WATCHING" } });
    await queue.enqueue({ ...sample, kind: "progress", payload: { progress: 6 } });
    const deletion = await queue.enqueue({ ...sample, kind: "delete", payload: {} });
    expect(await queue.list()).toEqual([expect.objectContaining({ id: deletion.id, kind: "delete" })]);
  });

  it("persists YummyAnime status-list and favorite writes in a provider-isolated queue", async () => {
    const yummy = new DurableProviderWriteQueue("yummyanime");
    const animego = new DurableProviderWriteQueue("animego");
    const listJob = await yummy.enqueue({
      provider: "yummyanime", kind: "list", externalId: "77",
      payload: { listId: 2 },
    });
    const favoriteJob = await yummy.enqueue({
      provider: "yummyanime", kind: "favorite", externalId: "77",
      payload: { favorite: false },
    });
    expect((await yummy.list()).map(job => job.id)).toEqual(expect.arrayContaining([listJob.id, favoriteJob.id]));
    expect(await yummy.pendingCount()).toBe(2);
    expect(await animego.list()).toEqual([]);
  });

  it("processes only jobs belonging to the provider-specific queue", async () => {
    const yummy = new DurableProviderWriteQueue("yummyanime");
    const animego = new DurableProviderWriteQueue("animego");
    await yummy.enqueue({ provider: "yummyanime", kind: "favorite", externalId: "81", payload: { favorite: true } });
    await animego.enqueue({ ...sample, externalId: "12345" });
    const executed: string[] = [];
    const result = await yummy.process(async job => { executed.push(job.provider); }, { now: Date.now() + 1 });
    expect(result.succeeded).toBe(1);
    expect(executed).toEqual(["yummyanime"]);
    expect((await animego.list()).map(job => job.externalId)).toEqual(["12345"]);
  });

  it("validates YummyAnime list IDs and boolean favorite payloads", async () => {
    const yummy = new DurableProviderWriteQueue("yummyanime");
    await expect(yummy.enqueue({
      provider: "yummyanime", kind: "list", externalId: "77", payload: { listId: -1 },
    })).rejects.toThrow("non-negative integer");
    await expect(yummy.enqueue({
      provider: "yummyanime", kind: "favorite", externalId: "77", payload: {},
    })).rejects.toThrow("must be boolean");
    const progress = await yummy.enqueue({
      provider: "yummyanime", kind: "progress", externalId: "77", payload: { progress: 5 },
    });
    const rating = await yummy.enqueue({
      provider: "yummyanime", kind: "rating", externalId: "77", payload: { rating: 8 },
    });
    const clearRating = await yummy.enqueue({
      provider: "yummyanime", kind: "rating", externalId: "78", payload: { rating: null },
    });
    expect([progress.kind, rating.kind, clearRating.payload.rating]).toEqual(["progress", "rating", null]);
    await expect(yummy.enqueue({
      provider: "yummyanime", kind: "rating", externalId: "79", payload: { rating: 11 },
    })).rejects.toThrow(/null or an integer from 1 to 10/i);
  });

  it("defers a provider write while another account sync owns the shared lock", async () => {
    const queue = new DurableProviderWriteQueue();
    const job = await queue.enqueue(sample);
    const result = await queue.process(async () => { throw new AccountSyncLockUnavailableError(); }, { now: Date.now() + 1 });
    expect(result).toMatchObject({ succeeded: 0, failed: 0, deferred: 1 });
    expect((await queue.list())[0]).toMatchObject({
      id: job.id, state: "pending", attempts: 0, lastError: null,
    });
  });

  it("a newer write supersedes a terminally failed write of the same field", async () => {
    const queue = new DurableProviderWriteQueue();
    const old = await queue.enqueue(sample);
    for (let attempt = 0; attempt < 12; attempt++) {
      await queue.process(async () => { throw new Error("rejected"); }, { now: Date.now() + 100_000_000 });
    }
    expect((await queue.list()).find(job => job.id === old.id)?.state).toBe("failed");
    const newer = await queue.enqueue({ ...sample, payload: { progress: 9 } });
    expect(await queue.list()).toEqual([expect.objectContaining({ id: newer.id, state: "pending", payload: { progress: 9 } })]);
  });

  it("removes unsent writes when the remote field wins reconciliation", async () => {
    const queue = new DurableProviderWriteQueue("yummyanime");
    const first = await queue.enqueue({ provider: "yummyanime", kind: "rating", externalId: "91", payload: { rating: 8 } });
    const other = await queue.enqueue({ provider: "yummyanime", kind: "progress", externalId: "91", payload: { progress: 4 } });
    expect(await queue.removeUnsent("yummyanime", "91", "rating")).toBe(1);
    expect((await queue.list()).map(job => job.id)).toEqual([other.id]);
    expect((await queue.list()).map(job => job.id)).not.toContain(first.id);
  });

  it("notifies the owner UI when queue jobs change", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    const queue = new DurableProviderWriteQueue();
    await queue.enqueue(sample);
    const observed: string[][] = [];
    const runner = new ProviderWriteQueueRunner(
      queue,
      async () => undefined,
      jobs => observed.push(jobs.map(job => job.state)),
    );
    await runner.start();
    expect(observed[0]).toEqual(["pending"]);
    expect((await queue.list())[0]?.state).toBe("pending");
    runner.stop();
  });

  it("removes a job after successful execution", async () => {
    const queue = new DurableProviderWriteQueue();
    await queue.enqueue(sample);
    const result = await queue.process(async () => undefined, { now: Date.now() + 1 });
    expect(result.succeeded).toBe(1);
    expect(await queue.list()).toHaveLength(0);
  });

  it("rejects unsafe title URLs and invalid progress", async () => {
    const queue = new DurableProviderWriteQueue();
    await expect(queue.enqueue({ ...sample, titleUrl: "https://example.com/anime/12345" })).rejects.toThrow();
    await expect(queue.enqueue({ ...sample, payload: { progress: -1 } })).rejects.toThrow();
  });

  it("rejects status values outside the local anime status model", async () => {
    const queue = new DurableProviderWriteQueue();
    await expect(queue.enqueue({ ...sample, kind: "status", payload: { status: "UNKNOWN" as never } }))
      .rejects.toThrow("Status is invalid");
  });

  it("rejects a title URL whose AnimeGO ID differs from the queued external ID", async () => {
    const queue = new DurableProviderWriteQueue();
    await expect(queue.enqueue({ ...sample, externalId: "99999" })).rejects.toThrow("do not match");
  });

  it("recovers jobs left processing by an application crash", async () => {
    const queue = new DurableProviderWriteQueue();
    const job = await queue.enqueue(sample);
    const db = await import("idb");
    const handle = await db.openDB("mido-anime-sync-provider-write-queue", 1);
    const interrupted = { ...job, state: "processing" as const, updatedAt: new Date(Date.now() - 3 * 60 * 1000).toISOString() };
    await handle.put("jobs", interrupted);
    handle.close();

    expect(await queue.recoverInterrupted()).toBe(1);
    const recovered = (await queue.list())[0]!;
    expect(recovered.state).toBe("pending");
    expect(recovered.lastError).toContain("restart");
  });

  it("schedules recovery at the end of a processing lease", async () => {
    const queue = new DurableProviderWriteQueue();
    const job = await queue.enqueue(sample);
    const startedAt = Date.now() - 30_000;
    const db = await import("idb");
    const handle = await db.openDB("mido-anime-sync-provider-write-queue", 1);
    await handle.put("jobs", {
      ...job,
      state: "processing" as const,
      updatedAt: new Date(startedAt).toISOString(),
    });
    handle.close();

    expect(await queue.nextPendingAt()).toBe(startedAt + 2 * 60 * 1000);
  });

  it("processes one provider write per runner batch to keep leases short", async () => {
    const queue = new DurableProviderWriteQueue();
    await queue.enqueue(sample);
    await queue.enqueue({ ...sample, externalId: "12346", titleUrl: "https://animego.me/anime/example-12346" });
    let executions = 0;

    const result = await queue.process(async () => { executions += 1; }, { limit: 1, now: Date.now() + 1 });

    expect(result.succeeded).toBe(1);
    expect(executions).toBe(1);
    expect(await queue.list()).toHaveLength(1);
  });

  it("does not recover a fresh processing job owned by another window", async () => {
    const queue = new DurableProviderWriteQueue();
    const job = await queue.enqueue(sample);
    const db = await import("idb");
    const handle = await db.openDB("mido-anime-sync-provider-write-queue", 1);
    await handle.put("jobs", { ...job, state: "processing" as const, updatedAt: new Date().toISOString() });
    handle.close();

    expect(await queue.recoverInterrupted()).toBe(0);
    expect((await queue.list())[0]?.state).toBe("processing");
  });

  it("serializes overlapping runner wakeups into one queue execution", async () => {
    vi.stubGlobal("navigator", { onLine: true });
    const queue = new DurableProviderWriteQueue();
    await queue.enqueue(sample);
    let executions = 0;
    let releaseExecution!: () => void;
    const executionGate = new Promise<void>(resolve => { releaseExecution = resolve; });
    const runner = new ProviderWriteQueueRunner(queue, async () => {
      executions += 1;
      await executionGate;
    });

    const starting = runner.start();
    await Promise.resolve();
    await Promise.resolve();
    const overlappingWake = runner.wake();
    releaseExecution();
    await Promise.all([starting, overlappingWake]);

    expect(executions).toBe(1);
    expect(await queue.list()).toHaveLength(0);
    runner.stop();
    vi.unstubAllGlobals();
  });

  it("allows explicitly retrying terminal failures", async () => {
    const queue = new DurableProviderWriteQueue();
    await queue.enqueue(sample);
    for (let attempt = 0; attempt < 12; attempt++) {
      await queue.process(async () => { throw new Error("rejected"); }, { now: Date.now() + 100_000_000 });
    }
    const failed = (await queue.list()).find(job => job.state === "failed");
    expect(failed).toBeTruthy();
    expect(await queue.retryFailed()).toBe(1);
    expect((await queue.list())[0]).toMatchObject({ state: "pending", attempts: 0, lastError: null });
  });
});
