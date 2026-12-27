// The shared cases of practice profiles (#63): part of adlc-case-runner.ts, compiled with it.
import type { LogEvent } from "../../src/common/adlc/evidence-book.ts";
import type { Checked } from "../../src/common/adlc/types.ts";
import { readPlanBook } from "../../src/common/profiles/book.ts";
import { readProfile } from "../../src/common/profiles/read.ts";
import { resolvePlan, type ResolveInput } from "../../src/common/profiles/resolve.ts";
import { planView } from "../../src/common/profiles/view.ts";

export interface ProfileBase {
  profile: unknown;
  plan: ResolveInput;
  book?: unknown;
  log: LogEvent[];
}
interface Outcome {
  result: Checked<unknown>;
  extra: Record<string, unknown>;
}

/** Where the faults are; the words of a refusal are in `result`, which both sides compare. */
const faults = (r: Checked<unknown>): string[] =>
  r.ok ? [] : r.rejections.map((x) => `${x.code} ${x.path}`);

export function profileCheck(b: ProfileBase): Outcome {
  const r = readProfile(b.profile);
  return { result: r, extra: { totals: r.ok ? r.value.id : faults(r) } };
}

/** The plan, and what a person reads of it at the lowest and at the highest level. */
export function planCheck(b: ProfileBase): Outcome {
  const r = resolvePlan(b.plan);
  if (!r.ok) return { result: r, extra: { totals: faults(r) } };
  const totals = { low: planView(r.value, "low"), critical: planView(r.value, "critical") };
  return { result: r, extra: { totals } };
}

/** The stored plans against the log; `totals` is where the faults are, or the items read. */
export function planBookCheck(b: ProfileBase): Outcome {
  const r = readPlanBook(b.book, b.log);
  return { result: r, extra: { totals: r.ok ? Object.keys(r.value.items) : faults(r) } };
}
