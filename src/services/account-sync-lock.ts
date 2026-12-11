const ACCOUNT_SYNC_LOCK = "midahoshi-anime-sync:account-sync";

/** Serialize all provider account syncs across app windows and browser tabs. */
export async function withAccountSyncLock<T>(operation: () => Promise<T>): Promise<T> {
  if (typeof navigator === "undefined" || !("locks" in navigator)) return operation();
  return navigator.locks.request(
    ACCOUNT_SYNC_LOCK,
    { mode: "exclusive", ifAvailable: true },
    async (lock) => {
      if (!lock) throw new Error("Синхронизация уже выполняется в другой вкладке. Дождись её завершения.");
      return operation();
    },
  );
}
