import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DurableProviderWriteQueue, ProviderWriteQueueRunner } from "../src/services/durable-provider-write-queue.js";

const sample = {
  provider: "animego" as const,
  kind: "progress" as const,
  externalId: "12345",
  titleUrl: "https://animego.me/anime/example-12345",
  payload: { progress: 4 },
};

describe("durable provider write queue", () => {
  afterEach(async () => {
    for (const provider of ["animego", "yummyanime"] as const) {
      const queue = new DurableProviderWriteQueue(provider);
      for (const job of await queue.list()) await queue.remove(job.id);
    }
  });

  it("persists YummyAnime status and favorite writes in a separate durable queue", async () => {
    const queue = new DurableProviderWriteQueue("yummyanime");
    const status = await queue.enqueue({
      provider: "yummyanime",
      kind: "status",
      externalId: "yummy-123",
      payload: { listId: 0, status: "WATCHING" },
    });
    const favorite = await queue.enqueue({
      provider: "yummyanime",
      kind: "favorite",
      externalId: "yummy-123",
      payload: { favorite: true },
    });
    const anotherQueue = new DurableProviderWriteQueue("animego");
    expect((await queue.list()).map(job => job.id)).toEqual([status.id, favorite.id]);
    expect(await anotherQueue.list()).toHaveLength(0);
  });

  it("coalesces YummyAnime writes by field without dropping the other field", async () => {
    const queue = new DurableProviderWriteQueue("yummyanime");
    await queue.enqueue({
      provider: "yummyanime",
      kind: "status",
      externalId: "yummy-456",
      payload: { listId: 1, status: "PLANNING" },
    });
    const latestStatus = await queue.enqueue({
      provider: "yummyanime",
      kind: "status",
      externalId: "yummy-456",
      payload: { listId: 0, status: "WATCHING" },
    });
    const favorite = await queue.enqueue({
      provider: "yummyanime",
      kind: "favorite",
      externalId: "yummy-456",
      payload: { favorite: false },
    });
    const queuedIds = (await queue.list()).map(job => job.id);
    expect(queuedIds).toHaveLength(2);
    expect(queuedIds).toContain(latestStatus.id);
    expect(queuedIds).toContain(favorite.id);
  });

  it("validates YummyAnime list IDs and only permits status/favorite writes", async () => {
    const queue = new DurableProviderWriteQueue("yummyanime");
    await expect(queue.enqueue({
      provider: "yummyanime", kind: "status", externalId: "123",
      payload: { listId: -1, status: "WATCHING" },
    })).rejects.toThrow("list ID is invalid");
    await expect(queue.enqueue({
      provider: "yummyanime", kind: "favorite", externalId: "123",
      payload: {},
    })).rejects.toThrow();
    await expect(queue.enqueue({
      provider: "yummyanime", kind: "rating", externalId: "123",
      payload: { rating: 8 },
    } as never)).rejects.toThrow("only status and favorite");
  });

  it("recovers interrupted YummyAnime writes after an application restart", async () => {
    const queue = new DurableProviderWriteQueue("yummyanime");
    const job = await queue.enqueue({
      provider: "yummyanime",
      kind: "status",
      externalId: "yummy-789",
      payload: { listId: 2, status: "COMPLETED" },
    });
    const db = await import("idb");
    const handle = await db.openDB("mido-anime-sync-provider-write-queue-yummyanime", 1);
    await handle.put("jobs", {
      ...job,
      state: "processing" as const,
      updatedAt: new Date(Date.now() - 3 * 60 * 1000).toISOString(),
    });
    handle.close();

    expect(await queue.recoverInterrupted()).toBe(1);
    expect((await queue.list())[0]).toMatchObject({
      provider: "yummyanime",
      state: "pending",
      lastError: expect.stringContaining("restart"),
    });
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
