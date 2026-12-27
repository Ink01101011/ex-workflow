// ADLC D1 (ex-workflow #63, docs/adlc/specs/D1-spec.md section 6): the passes of a guarded gate that
// nobody confirmed, each judged by the plan the item had at that time.
import { readPlanBook } from "../common/profiles/book.ts";
import type { PlanRecord } from "../common/profiles/types.ts";
import type { WorkflowState } from "../core/types.ts";
import { readExt } from "./ext.ts";
import { profileBinding, type ProfileBinding } from "./profile-binding.ts";
import { PROFILES_KEY } from "./profile-plan.ts";
import { closedSettings, evidenceSettings } from "./profile-settings.ts";
import type { TrustedEvidenceOptions } from "./trusted-evidence-options.ts";
import { untrustedPasses } from "./untrusted-passes.ts";

export type Pass = ReturnType<typeof untrustedPasses>[number];

/** The settings of a stored plan; `undefined` when this binding can no longer ask for all of it. */
function settingsOf(
  { plan }: PlanRecord,
  binding: ProfileBinding,
): TrustedEvidenceOptions | undefined {
  const settings = evidenceSettings(plan, binding);
  return settings.checks.every((c) => c.harness.length > 0) ? settings : undefined;
}

/**
 * `untrustedPasses` with the settings of the plan that held at each event. Before the first plan of
 * an item, without a plan, and with a book that cannot be read, every pass is listed.
 */
export function profilePasses(
  state: WorkflowState<string>,
  binding: ProfileBinding,
  since = 0,
): Pass[] {
  const b = profileBinding(binding);
  const all = untrustedPasses(state, closedSettings(b), since);
  const book = readPlanBook(readExt(state, PROFILES_KEY), state.events);
  if (!book.ok) return all;
  const { items } = book.value;
  // many items have the same settings, and each question reads the whole log
  const asked = new Map<string, Set<string>>();
  const nameOf = ({ item, gate, seq }: Pass) => JSON.stringify([item, gate, seq]);
  const listed = (settings: TrustedEvidenceOptions, pass: Pass): boolean => {
    const key = JSON.stringify(settings);
    let names = asked.get(key);
    if (!names) asked.set(key, (names = new Set(untrustedPasses(state, settings).map(nameOf))));
    return names.has(nameOf(pass));
  };
  return all.filter((pass) => {
    const records = Object.hasOwn(items, pass.item) ? items[pass.item]! : [];
    const then = records.filter((r) => r.seq <= pass.seq).at(-1);
    const settings = then && settingsOf(then, b);
    return !settings || listed(settings, pass);
  });
}
