import type { Violation } from "./types.ts";

/** A violation that refuses the action. */
export const violation = (
  rule: string,
  message: string,
  fix: string,
  item?: string,
): Violation => ({
  rule,
  severity: "error",
  ...(item !== undefined && { item }),
  message,
  fix,
});
