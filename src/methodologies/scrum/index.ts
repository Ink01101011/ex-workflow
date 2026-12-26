import { atWork } from "../../core/items/running.ts";
import { isOpen } from "../../core/items/dependents.ts";
import { isExhausted, remaining } from "../../core/budget.ts";
import { closeOpenEnds } from "../../core/items/open-ends.ts";
import { getItem } from "../../core/items/record.ts";
import { moveItem, stripItemFields } from "../../core/items/move.ts";
import { openIteration } from "../../core/planner.ts";
import { appendEvent } from "../../core/state.ts";
import { validWeight } from "../../core/weight.ts";
import type {
  CoreTerm,
  Methodology,
  PlannerOptions,
  WorkItem,
  WorkflowState,
} from "../../core/types.ts";
import { scrumCeremonies, setDod } from "./ceremonies.ts";
import { validateScrumConfig, type ScrumConfig } from "./config.ts";
import { scrumMetrics, type ScrumMetrics } from "./metrics.ts";
import { orphanQuestions, questionsOf } from "./questions.ts";
import { scrumRoles } from "./roles.ts";
import { scrumRules } from "./rules.ts";
import { scrumStages } from "./stages.ts";

export { validateScrumConfig, scrumRoles, scrumRules, scrumStages, scrumMetrics };
export type { ScrumMetrics };
export type { ScrumConfig };
export { scrumCeremonies, dailyReport, canDo } from "./ceremonies.ts";
export type { DailyReport } from "./ceremonies.ts";

export const SCRUM_VOCABULARY: Record<CoreTerm, string> = /* @__PURE__ */ Object.freeze({
  backlog: "Product Backlog",
  item: "Product Backlog Item",
  stage: "Column",
  iteration: "Sprint",
  increment: "Increment",
  ceremony: "Scrum Event",
  gate: "Sprint Review",
});

/** Advanced; used by ceremonies. */
export function configOf(state: WorkflowState): ScrumConfig {
  return state.config as ScrumConfig;
}

/**
 * The stage a carried-over item was returned from when it was in a review stage: it resumes there, not at the
 * sprint start. closeSprint releases blocked and awaiting_human items, so the stage (its `review` flag) is read from
 * the last system transition, not the status. Without `state` only a `review` status is recognised.
 */
export function resumeStageOf(item: WorkItem, state?: WorkflowState): string | undefined {
  const t = item.transitions.at(-1);
  if (!t || t.by !== "system" || t.to.stage !== "backlog" || t.to.status !== "todo")
    return undefined;
  if (!state) return t.from.status === "review" ? t.from.stage : undefined;
  const st = state.stages.find((x) => x.id === t.from.stage);
  return st?.review || t.from.status === "review" ? t.from.stage : undefined;
}

/** Send an item back to the backlog: clear its open blockers and pending decisions, strip iteration and role. */
function toBacklog(state: WorkflowState, id: string, now: string): WorkflowState {
  let s = closeOpenEnds(state, id, "system", "sprint closed", now);
  const cur = getItem(s, id);
  if (cur.stage !== "backlog" || cur.status !== "todo")
    s = moveItem(s, id, { stage: "backlog", status: "todo" }, "system", now);
  // a question keeps its role: only the escalation target can answer it
  return stripItemFields(s, id, cur.type === "question" ? ["iteration"] : ["iteration", "role"]);
}

/** Advanced; used by ceremonies. Closes the open sprint and returns unfinished work (and its open questions) to the backlog. */
export function closeSprint(
  state: WorkflowState,
  reason: "budget" | "review" | "cancel",
  now: string,
): WorkflowState {
  const it = openIteration(state);
  if (!it) return state;
  const committed = it.committed.map((id) => getItem(state, id));
  const done = committed.filter((i) => i.status === "done").map((i) => i.id);
  const dropped = committed.filter((i) => i.status === "dropped").map((i) => i.id);
  const carryover = committed.filter(isOpen).map((i) => i.id);
  const orphans = orphanQuestions(state, it);
  const travelling = questionsOf(state, carryover);
  // an uncommitted item's question still belongs to the sprint it was asked in
  const carriedQuestions = Object.values(state.items)
    .filter(
      (i) =>
        i.type === "question" &&
        i.status !== "done" &&
        i.status !== "dropped" &&
        !orphans.includes(i.id) &&
        !carryover.includes(i.id) &&
        (i.iteration === it.id || travelling.includes(i.id)),
    )
    .map((i) => i.id);
  let s: WorkflowState = state;
  for (const id of [...carryover, ...carriedQuestions]) s = toBacklog(s, id, now);
  for (const id of orphans) {
    const from = getItem(s, id).status;
    s = closeOpenEnds(s, id, "system", "sprint closed", now);
    s = moveItem(s, id, { status: "dropped" }, "system", now);
    s = appendEvent(
      s,
      "item.dropped",
      "system",
      { id, reason: "sprint closed; no open item waits for the answer", from },
      now,
    );
  }
  const weightOf = (ids: string[]) =>
    ids.reduce((sum, id) => sum + (validWeight(state.items[id]?.weight) ?? 0), 0);
  s = {
    ...s,
    iterations: s.iterations.map((x) => {
      if (x.id !== it.id) return x;
      const { closing: _c, ...rest } = x;
      return {
        ...rest,
        endedAt: now,
        outcome: reason === "cancel" ? "cancelled" : "completed",
        carryover,
      };
    }),
  };
  return appendEvent(
    s,
    "sprint.closed",
    "system",
    {
      id: it.id,
      reason,
      done,
      carryover,
      carriedQuestions,
      dropped,
      doneWeight: weightOf(done),
      committedWeight: weightOf(it.committed),
      spent: it.spent,
      budget: it.budget,
    },
    now,
  );
}

export function scrum(): Methodology<ScrumConfig> {
  return {
    name: "scrum",
    vocabulary: SCRUM_VOCABULARY,
    validateConfig: validateScrumConfig,
    defaultStages: scrumStages,
    defaultRoles: scrumRoles,
    requiredCapabilities: ["order-backlog", "facilitate", "deliver"],
    exclusiveCapabilities: ["order-backlog"],
    plannerOptions(state): PlannerOptions {
      const cfg = configOf(state);
      const po: PlannerOptions = { schedulerMode: "level", dispatchStage: "in_progress" };
      if (cfg.inProgressWipLimit !== undefined) po.concurrencyCap = cfg.inProgressWipLimit;
      if (cfg.estimateMode !== undefined) po.estimateMode = cfg.estimateMode;
      if (cfg.fallbackTokensPerWeight !== undefined)
        po.fallbackTokensPerWeight = cfg.fallbackTokensPerWeight;
      return po;
    },
    candidates(state): WorkItem[] {
      const it = openIteration(state);
      if (!it || it.closing) return [];
      return Object.values(state.items).filter(
        (i) =>
          i.iteration === it.id &&
          (i.status === "todo" || i.status === "review") &&
          (i.stage === "sprint" || i.stage === "review"),
      );
    },
    invariants(state, item): string[] {
      const it = openIteration(state);
      const cfg = configOf(state);
      const left = it ? remaining(it.budget, it.spent) : {};
      return [
        `Sprint Goal: ${it?.goal ?? "(no open sprint)"}; Product Goal: ${cfg.productGoal}`,
        `Budget remaining: ${JSON.stringify(left)}; stop and hand off when it is gone`,
        `Definition of Done: ${cfg.definitionOfDone.map((p) => (p.kind === "evidence" ? `evidence ${p.evidenceKind}` : p.kind)).join(", ") || "(none)"}`,
        `Do not change the scope of "${item.id}" or its acceptance criteria; raise open_questions instead`,
      ];
    },
    ceremonies: scrumCeremonies(scrum),
    rules: scrumRules(),
    metrics: (state) => ({ ...scrumMetrics(state) }),
    report(state) {
      const it = openIteration(state);
      return {
        closing: it?.closing === true,
        sprint: it?.id ?? null,
        reason: it?.closing ? "budget" : null,
        inFlight: it
          ? Object.values(state.items)
              .filter((i) => (i.iteration === it.id || it.committed.includes(i.id)) && atWork(i))
              .map((i) => i.id)
          : [],
      };
    },
    humanDefaults: { gates: ["sprint-review"] },
    afterConfigChange(state) {
      return setDod(state, configOf(state).definitionOfDone);
    },
    afterComplete(state, _itemId, now) {
      const it = openIteration(state);
      if (!it || (!it.closing && !isExhausted(it.budget, it.spent))) return state;
      const inFlight = Object.values(state.items).some(
        (i) => (i.iteration === it.id || it.committed.includes(i.id)) && atWork(i),
      );
      if (!inFlight && configOf(state).autoClose !== false)
        return closeSprint(state, "budget", now);
      if (it.closing) return state;
      return appendEvent(
        {
          ...state,
          iterations: state.iterations.map((x) => (x.id === it.id ? { ...x, closing: true } : x)),
        },
        "sprint.closing",
        "system",
        { id: it.id },
        now,
      );
    },
  };
}
