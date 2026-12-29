import { violation } from "./violation.ts";
import { fail, idsOf } from "./errors.ts";
import { isObject } from "./input.ts";
import { freshEvidence } from "./items/evidence.ts";
import type { Methodology, Policy, Violation, WorkItem, WorkflowState } from "./types.ts";

/** The custom policy id reserved for the context-grounded policy (spec 28, #47). */
const GROUNDED = "context-grounded";
const BARE = "acceptance-written estimate-present no-open-blockers dependencies-done";

/** A policy as input gives it: one of another kind is met by everything, so it is refused. */
export function isPolicy(p: unknown): p is Policy {
  if (!isObject(p)) return false;
  const text = (k: string) => typeof p[k] === "string" && (p[k] as string).trim() !== "";
  return p["kind"] === "evidence"
    ? text("evidenceKind")
    : p["kind"] === "custom"
      ? text("id") && typeof p["description"] === "string"
      : BARE.split(" ").includes(p["kind"] as string);
}

/** The part of a methodology policy evaluation reads: its `customPolicy` hook (spec 27, #36). */
type PolicyHook<N extends string> = Pick<Methodology<unknown, N>, "customPolicy">;

// `log`: a state from before other items moved. Its events say the same about this item's evidence, and
// their index serves every candidate of one plan.
// The optional trailing methodology is on the wide first overload only; the 1.1 signature stays
// last so Parameters<typeof evaluatePolicies> reads the 1.1 shape (spec 27, #36).
export function evaluatePolicies<N extends string>(
  state: WorkflowState<N>,
  item: WorkItem,
  policies: Policy[],
  methodology?: PolicyHook<N>,
  log?: WorkflowState<N>,
): Violation[];
export function evaluatePolicies(
  state: WorkflowState,
  item: WorkItem,
  policies: Policy[],
): Violation[];
export function evaluatePolicies(
  state: WorkflowState<string>,
  item: WorkItem,
  policies: Policy[],
  methodology?: PolicyHook<string>,
  log = state,
): Violation[] {
  const out: Violation[] = [];
  // read only when a policy asks
  const lacks = (kind: string) => !freshEvidence(log, item).some((e) => e.kind === kind);
  const v = (rule: string, message: string, fix: string) =>
    out.push(violation(rule, message, fix, item.id));
  for (const p of policies) {
    switch (p.kind) {
      case "evidence":
        if (lacks(p.evidenceKind))
          v(
            "policy:evidence",
            `item "${item.id}" has no evidence of kind "${p.evidenceKind}"`,
            `attach evidence { kind: "${p.evidenceKind}" } via addEvidence or in the handoff.produced`,
          );
        break;
      case "acceptance-written":
        if (item.acceptance.length === 0)
          v(
            "policy:acceptance-written",
            `item "${item.id}" has no acceptance criteria`,
            "editItem with a non-empty acceptance[] (needs define-acceptance)",
          );
        break;
      case "estimate-present":
        if (item.weight === undefined)
          v(
            "policy:estimate-present",
            `item "${item.id}" has no weight`,
            "editItem with a weight (story points)",
          );
        break;
      case "no-open-blockers": {
        const open = item.blockers.filter((b) => !b.clearedAt);
        if (open.length)
          v(
            "policy:no-open-blockers",
            `item "${item.id}" has ${open.length} open blocker(s)`,
            `clearBlocker ${idsOf(open)}`,
          );
        break;
      }
      case "dependencies-done": {
        const notDone = item.dependsOn.filter((d) => state.items[d]?.status !== "done");
        if (notDone.length)
          v(
            "policy:dependencies-done",
            `item "${item.id}" depends on unfinished ${notDone.join(", ")}`,
            `finish ${notDone.join(", ")} first`,
          );
        break;
      }
      case "custom": {
        // a methodology's hook answers when it returns an array; otherwise the 1.2 evidence check
        const own = methodology?.customPolicy?.(state, item, p);
        if (Array.isArray(own)) out.push(...own);
        // the reserved id fails closed: its evidence is attestable by a worker (spec 28, #47)
        else if (p.id === GROUNDED)
          v(
            `policy:custom:${GROUNDED}`,
            `item "${item.id}" cannot be checked for "${GROUNDED}" without the context-grounding hook (evidence "policy:${GROUNDED}" does not satisfy it)`,
            `plan and complete through a methodology wrapped with withContextGrounding (ex-workflow/policies) and record a snapshot with recordContextSnapshot; a ceremony that checks stage policies does not consult the hook`,
          );
        else if (lacks(`policy:${p.id}`))
          v(
            `policy:custom:${p.id}`,
            `item "${item.id}" has not satisfied "${p.description}"`,
            `attach evidence { kind: "policy:${p.id}" } when it is satisfied`,
          );
        break;
      }
    }
  }
  return out;
}

export function assertPolicies<N extends string>(
  state: WorkflowState<N>,
  item: WorkItem,
  policies: Policy[],
  context: string,
  methodology?: PolicyHook<N>,
): void;
export function assertPolicies(
  state: WorkflowState,
  item: WorkItem,
  policies: Policy[],
  context: string,
): void;
export function assertPolicies(
  state: WorkflowState<string>,
  item: WorkItem,
  policies: Policy[],
  context: string,
  methodology?: PolicyHook<string>,
): void {
  const unmet = evaluatePolicies(state, item, policies, methodology);
  if (unmet.length) {
    fail(
      "policy-unmet",
      `item "${item.id}" cannot ${context}: ${unmet.length} polic${unmet.length === 1 ? "y" : "ies"} unmet`,
      unmet.map((u) => u.fix).join("; "),
      { items: [item.id] },
    );
  }
}
