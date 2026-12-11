const ACCOUNT_SYNC_LOCK = "midahoshi-anime-sync:account-sync";

export class AccountSyncLockUnavailableError extends Error {
  constructor() {
    super("Синхронизация уже выполняется в другой вкладке. Операция будет повторена позже.");
    this.name = "AccountSyncLockUnavailableError";
  }
}

/** Serialize all provider account syncs across app windows and browser tabs. */
export async function withAccountSyncLock<T>(operation: () => Promise<T>): Promise<T> {
  if (typeof navigator === "undefined" || !("locks" in navigator)) return operation();
  return navigator.locks.request(
    ACCOUNT_SYNC_LOCK,
    { mode: "exclusive", ifAvailable: true },
    async (lock) => {
      if (!lock) throw new AccountSyncLockUnavailableError();
      return operation();
    },
  );
}
