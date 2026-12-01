import type { SyncOperation } from "./types.js";

export interface SyncOperationCounts {
  operationCount: number;
  succeededCount: number;
  failedCount: number;
  pendingCount: number;
}

/**
 * Derives persisted session counters from the durable operation journal.
 * Cancelled operations are terminal and are intentionally not counted as
 * pending, succeeded, or failed.
 */
export function summarizeSyncOperations(
  operations: readonly SyncOperation[],
): SyncOperationCounts {
  return operations.reduce<SyncOperationCounts>(
    (counts, operation) => {
      counts.operationCount += 1;
      switch (operation.status) {
        case "succeeded":
          counts.succeededCount += 1;
          break;
        case "failed":
          counts.failedCount += 1;
          break;
        case "pending":
        case "in_progress":
          counts.pendingCount += 1;
          break;
        case "cancelled":
          break;
      }
      return counts;
    },
    {
      operationCount: 0,
      succeededCount: 0,
      failedCount: 0,
      pendingCount: 0,
    },
  );
}
