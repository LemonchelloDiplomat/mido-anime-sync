export type ClassValue =
  | string
  | number
  | false
  | null
  | undefined
  | ClassValue[]
  | Record<string, boolean | null | undefined>;

function flattenClassNames(value: ClassValue, result: string[]): void {
  if (!value && value !== 0) return;
  if (typeof value === "string" || typeof value === "number") {
    result.push(String(value));
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => flattenClassNames(item, result));
    return;
  }
  if (typeof value === "object") {
    for (const [name, enabled] of Object.entries(value)) {
      if (enabled) result.push(name);
    }
  }
}

/** Dependency-free class-name helper used by the first UI primitives. */
export function cn(...values: ClassValue[]): string {
  const result: string[] = [];
  values.forEach((value) => flattenClassNames(value, result));
  return result.join(" ");
}
