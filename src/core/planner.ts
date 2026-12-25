import { ExFlow, ExFlowRuntimeError, type ExFlowOptions, type ExNode } from "ex-flow";
import { estimateTokens, remaining } from "./budget.ts";
import { fail } from "./errors.ts";
import { authorsOf } from "./authors.ts";
import { openDependencies } from "./items/dependencies.ts";
import { moveItem } from "./items/move.ts";
import { stageOf } from "./items/stage.ts";
import { namedIds, refusedNamed, type NamedRefusal } from "./named-items.ts";
import { evaluatePolicies } from "./policies.ts";
import { roleOf, rolesWith } from "./roles/lookup.ts";
import { appendEvent, nowOf } from "./state.ts";
import type {
  ItemStatus,
  Iteration,
  Methodology,
  MethodologyName,
  Role,
  WorkItem,
  WorkflowState,
} from "./types.ts";

type NodeData = { id: string };

export function openIteration(state: WorkflowState<string>): Iteration | undefined;
export function openIteration(state: WorkflowState): Iteration | undefined;
export function openIteration(state: WorkflowState<string>): Iteration | undefined {
  return state.iterations.find((it) => it.endedAt === undefined);
}

export function assignRole(
  state: WorkflowState<string>,
  item: WorkItem,
  roleFor?: (item: WorkItem) => string | undefined,
): Role;
export function assignRole(
  state: WorkflowState,
  item: WorkItem,
  roleFor?: (item: WorkItem) => string | undefined,
): Role;
export function assignRole(
  state: WorkflowState<string>,
  item: WorkItem,
  roleFor?: (item: WorkItem) => string | undefined,
): Role {
  if (item.role) {
    const r = roleOf(state, item.role);
    if (!r)
      fail(
        "unknown-role",
        `item "${item.id}" is assigned to unknown role "${item.role}"`,
        "editItem with an existing role id",
      );
    return r;
  }
  const picked = roleFor ? roleFor(item) : undefined;
  if (picked !== undefined) {
    const r = roleOf(state, picked);
    if (!r)
      fail(
        "unknown-role",
        `the methodology picked unknown role "${picked}" for item "${item.id}"`,
        `registered roles: ${Object.keys(state.roles).join(", ") || "(none)"}`,
        { items: [item.id] },
      );
    return r;
  }
  if (item.status === "review") {
    // a reviewer that did none of the work the gate guards (spec 28, #48)
    const authors = authorsOf(state, item);
    const reviewers = rolesWith(state, "review");
    // with none, the first reviewer: the gate then refuses it (conflict-of-interest) and names
    // human, rather than the planner failing the whole batch (spec 28, #48 G2 finding 1)
    const r = reviewers.find((x) => !authors.includes(x.id)) ?? reviewers[0];
    if (!r)
      fail(
        "missing-capability",
        `no role has capability "review" for item "${item.id}"`,
        "register a role with capability review",
        { items: [item.id] },
      );
    return r;
  }
  const r = rolesWith(state, "deliver")[0];
  if (!r)
    fail(
      "missing-capability",
      `no role has capability "deliver" for item "${item.id}"`,
      "register a role with capability deliver",
      { items: [item.id] },
    );
  return r;
}

export function resourceCapsFor(state: WorkflowState<string>): Record<string, number>;
export function resourceCapsFor(state: WorkflowState): Record<string, number>;
export function resourceCapsFor(state: WorkflowState<string>): Record<string, number> {
  const caps: Record<string, number> = {};
  for (const r of Object.values(state.roles)) {
    if (r.maxConcurrent !== undefined) caps[r.resourceClass ?? r.id] = r.maxConcurrent;
  }
  return caps;
}

export function toExNodes(
  items: WorkItem[],
  state: WorkflowState<string>,
  priorityOf?: (item: WorkItem) => number | undefined,
  roleFor?: (item: WorkItem) => string | undefined,
): ExNode<NodeData>[];
export function toExNodes(
  items: WorkItem[],
  state: WorkflowState,
  priorityOf?: (item: WorkItem) => number | undefined,
  roleFor?: (item: WorkItem) => string | undefined,
): ExNode<NodeData>[];
export function toExNodes(
  items: WorkItem[],
  state: WorkflowState<string>,
  priorityOf?: (item: WorkItem) => number | undefined,
  roleFor?: (item: WorkItem) => string | undefined,
): ExNode<NodeData>[] {
  const present = new Set(items.map((i) => i.id));
  return items.map((i) => {
    const role = assignRole(state, i, roleFor);
    const node: ExNode<NodeData> = {
      id: i.id,
      data: { id: i.id },
      dependsOn: i.dependsOn.filter((d) => present.has(d)),
      resourceClass: role.resourceClass ?? role.id,
    };
    const pr = priorityOf ? priorityOf(i) : i.priority;
    if (pr !== undefined) node.priority = pr;
    if (i.weight !== undefined) node.weight = i.weight;
    if (i.deadline !== undefined) node.deadline = Date.parse(i.deadline);
    return node;
  });
}

export interface PlanOptions {
  max?: number;
  now?: string;
  fallbackTokensPerWeight?: number;
  /**
   * Start only these items. The planner still decides the order and every limit applies; each named
   * item that does not start is in `skipped` with its reason. An empty list starts nothing; an
   * unknown id fails `unknown-item`.
   */
  items?: string[];
}
export type PlanReason = "no-candidates" | "budget-exhausted" | "wip-full" | "policy-blocked";
/**
 * An item the planner did not pull, and why. `not-candidate`, `dependency` and `concurrency-cap`
 * answer only items named in `PlanOptions.items`; `later-call` comes only from `preview()`.
 */
export interface Skipped {
  id: string;
  reason:
    | "entry-policy"
    | "wip"
    | "resource-cap"
    | "budget"
    | "concurrency-cap"
    | "later-call"
    | NamedRefusal["reason"];
  detail: string;
}
export interface PlanResult<N extends string = MethodologyName> {
  state: WorkflowState<N>;
  dispatched: WorkItem[];
  skipped: Skipped[];
  reason?: PlanReason;
}

export function plan<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  opts?: PlanOptions,
): PlanResult<N>;
export function plan(
  state: WorkflowState,
  methodology: Methodology,
  opts?: PlanOptions,
): PlanResult;
export function plan<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  opts: PlanOptions = {},
): PlanResult<N> {
  const at = nowOf(opts.now);
  // an item may enter the graph only if every dependency is done or is itself a candidate (so ex-flow orders it)
  const all = methodology.candidates(state);
  const named = opts.items === undefined ? undefined : namedIds(state, opts.items);
  const wanted = (i: WorkItem) => named === undefined || named.has(i.id);
  const isReady = (i: WorkItem) => openDependencies(state, i).length === 0;
  const candidates = all.filter((i) =>
    openDependencies(state, i).every((d) => all.some((c) => c.id === d)),
  );
  const readyAll = all.filter((i) => wanted(i) && isReady(i));
  const skipped: Skipped[] = named ? refusedNamed(state, named, all) : [];
  if (candidates.length === 0 || named?.size === 0)
    return {
      state,
      dispatched: [],
      skipped,
      reason: openIteration(state)?.closing ? "budget-exhausted" : "no-candidates",
    };

  const po = methodology.plannerOptions(state);
  const options: ExFlowOptions<NodeData> = {
    schedulerMode: po.schedulerMode,
    resourceCaps: resourceCapsFor(state),
  };
  if (po.concurrencyCap !== undefined) options.concurrencyCap = po.concurrencyCap;
  if (po.fairnessPolicy !== undefined) options.fairnessPolicy = po.fairnessPolicy;
  if (po.maxDeferralRounds !== undefined) options.maxDeferralRounds = po.maxDeferralRounds;
  if (po.deadlineStrategy !== undefined) options.deadlineStrategy = po.deadlineStrategy;
  if (po.weightStrategy !== undefined) options.weightStrategy = po.weightStrategy;
  if (po.tieBreaker !== undefined) {
    const tb = po.tieBreaker;
    options.tieBreaker = (a, b) => tb(state.items[a.data.id]!, state.items[b.data.id]!);
  }

  let considered: string[];
  let metrics: unknown;
  try {
    const flow = new ExFlow<NodeData>(options);
    for (const n of toExNodes(candidates, state, po.priorityOf, po.roleFor)) flow.addEntity(n);
    const details = flow.resolveExecutionDetails();
    // a cap may put a named item in a later batch behind items nobody asked for, so every batch
    // counts then; the whole graph is still resolved, so a cycle is refused as without names
    const batches = named ? details.plan.batches : details.plan.batches.slice(0, 1);
    considered = batches.flatMap((b) => b.map((r) => r.id));
    metrics = details.metrics;
  } catch (e) {
    if (e instanceof ExFlowRuntimeError) {
      fail(
        "planner-error",
        `ex-flow refused the graph: [${e.code}] ${e.message}`,
        "fix the item graph (cycles, duplicate ids) with editItem; see diagnostics in the message",
        { items: candidates.map((c) => c.id) },
      );
    }
    throw e;
  }

  // only items whose deps are really done (deps inside the first batch are impossible by construction)
  const ready = considered.map((id) => state.items[id]!).filter((i) => wanted(i) && isReady(i));
  const inProgress = Object.values(state.items).filter((i) => i.status === "in_progress");
  const wipCounts = new Set<ItemStatus>(po.wipCounts ?? ["in_progress"]);
  const occupying = Object.values(state.items).filter((i) => wipCounts.has(i.status));
  const perClass: Record<string, number> = {};
  for (const i of inProgress) {
    const r = i.role ? roleOf(state, i.role) : undefined;
    const cls = r ? (r.resourceClass ?? r.id) : "?";
    perClass[cls] = (perClass[cls] ?? 0) + 1;
  }
  const caps = resourceCapsFor(state);
  const iteration = openIteration(state);
  const left = iteration ? remaining(iteration.budget, iteration.spent) : {};
  let tokensLeft =
    left.tokens === undefined ? undefined : Math.max(0, left.tokens - (po.reservedTokens ?? 0));
  const inFlight = iteration
    ? Object.values(state.items).filter(
        (i) =>
          (i.iteration === iteration.id || iteration.committed.includes(i.id)) &&
          i.status === "in_progress",
      ).length
    : 0;
  let turnsLeft = left.turns === undefined ? undefined : left.turns - inFlight;
  const clockOut = left.wallclockMs !== undefined && left.wallclockMs <= 0;
  const estimateMode = po.estimateMode ?? "per-weight";
  const fallback = opts.fallbackTokensPerWeight ?? po.fallbackTokensPerWeight;
  const limit = Math.min(opts.max ?? Infinity, po.concurrencyCap ?? Infinity);

  const dispatched: WorkItem[] = [];
  let reason: PlanReason | undefined;
  let next = state;
  for (const item of ready) {
    if (dispatched.length >= limit) {
      reason = "wip-full";
      if (!named) break;
      skipped.push({
        id: item.id,
        reason: "concurrency-cap",
        detail: `at most ${limit} item(s) start in one call`,
      });
      continue;
    }
    const pulledTo =
      typeof po.dispatchStage === "function" ? po.dispatchStage(item) : po.dispatchStage;
    const target = item.status === "todo" && pulledTo !== undefined ? pulledTo : item.stage;
    const stage = stageOf(state, target);
    // questions are answered, not delivered: like exit policies and gates, entry policies do not apply
    const violations =
      item.type === "question" ? [] : evaluatePolicies(state, item, stage.entryPolicy, methodology);
    if (violations.length > 0) {
      skipped.push({
        id: item.id,
        reason: "entry-policy",
        detail: violations.map((v) => v.message).join("; "),
      });
      continue;
    }
    const limitHere = po.wipLimitOf ? po.wipLimitOf(stage, item) : stage.wipLimit;
    if (
      limitHere !== undefined &&
      occupying.filter((i) => i.stage === stage.id && i.id !== item.id).length +
        dispatched.filter((d) => d.stage === stage.id).length >=
        limitHere
    ) {
      reason = "wip-full";
      skipped.push({
        id: item.id,
        reason: "wip",
        detail: `stage "${stage.id}" is at its WIP limit of ${limitHere}`,
      });
      continue;
    }
    const role = assignRole(state, item, po.roleFor);
    const cls = role.resourceClass ?? role.id;
    if (caps[cls] !== undefined && (perClass[cls] ?? 0) >= caps[cls]!) {
      reason = "wip-full";
      skipped.push({
        id: item.id,
        reason: "resource-cap",
        detail: `resource class "${cls}" is at its cap of ${caps[cls]}`,
      });
      continue;
    }
    if (turnsLeft !== undefined && turnsLeft <= 0) {
      reason = "budget-exhausted";
      skipped.push({
        id: item.id,
        reason: "budget",
        detail: `turns budget spent: ${iteration!.spent.turns} used + ${inFlight + dispatched.length} in flight of ${iteration!.budget.turns}`,
      });
      continue;
    }
    if (clockOut) {
      reason = "budget-exhausted";
      skipped.push({ id: item.id, reason: "budget", detail: "wall-clock budget spent" });
      continue;
    }
    if (tokensLeft !== undefined) {
      const est = estimateTokens(state, item.weight, fallback, estimateMode);
      if (est > tokensLeft) {
        reason = "budget-exhausted";
        skipped.push({
          id: item.id,
          reason: "budget",
          detail: `needs about ${est} tokens, ${tokensLeft} left in the iteration`,
        });
        continue;
      }
      tokensLeft -= est;
    }
    perClass[cls] = (perClass[cls] ?? 0) + 1;
    if (turnsLeft !== undefined) turnsLeft -= 1;
    next = moveItem(next, item.id, { stage: target, status: "in_progress" }, role.id, at);
    next = {
      ...next,
      items: { ...next.items, [item.id]: { ...next.items[item.id]!, role: role.id } },
    };
    dispatched.push(next.items[item.id]!);
  }
  if (reason === undefined && skipped.some((x) => x.reason === "entry-policy"))
    reason = "policy-blocked";
  if (reason === undefined && dispatched.length < readyAll.length) reason = "wip-full";
  if (dispatched.length === 0 && reason === undefined) reason = "no-candidates";
  next = appendEvent(
    next,
    "planner.resolved",
    "planner",
    { dispatched: dispatched.map((d) => d.id), reason: reason ?? null, skipped, metrics },
    at,
  );
  return reason
    ? { state: next, dispatched, skipped, reason }
    : { state: next, dispatched, skipped };
}
