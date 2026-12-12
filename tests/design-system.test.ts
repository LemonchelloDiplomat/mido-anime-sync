import { describe, expect, it } from "vitest";
import { cn } from "../src/lib/utils.js";

describe("shared UI class utility", () => {
  it("joins conditional and nested class values", () => {
    expect(
      cn("bg-primary", false, ["text-sm", { "font-semibold": true, hidden: false }]),
    ).toBe("bg-primary text-sm font-semibold");
  });

  it("resolves conflicting Tailwind utilities", () => {
    expect(cn("px-2 py-1", "px-4")).toBe("py-1 px-4");
  });
});
