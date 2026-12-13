export interface LoadLocalEnvOptions {
  root?: string;
  env?: Record<string, string | undefined>;
}

/** Load .env.local without overriding variables already present in env. */
export function loadLocalEnv(options?: LoadLocalEnvOptions): Promise<boolean>;
