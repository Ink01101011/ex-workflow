import { fail } from "./errors.ts";
import { isObject } from "./input.ts";
import type { Budget } from "./types.ts";

/** The known limits of a configured budget, each a finite number of 0 or more. */
export function configBudget(raw: unknown, where: string): Budget {
  if (!isObject(raw))
    fail("config-invalid", `${where} must be an object`, 'e.g. { "tokens": 400000 }');
  const out: Budget = {};
  for (const k of ["tokens", "turns", "wallclockMs"] as const) {
    const v = raw[k];
    if (v === undefined) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0)
      fail("config-invalid", `${where}.${k} must be a non-negative number`, "omit it for no limit");
    out[k] = v;
  }
  return out;
}
