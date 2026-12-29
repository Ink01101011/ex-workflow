// The recorded runs of #54 through the engine: each run is a drive job with one unit. A reply
// that asks is the unit's `escalate` handoff, the fixed answer goes back through the drive
// ceremony `resolve`, and the plan completes the unit. Made after the pilot; no model runs.

import { next } from "../../../src/core/brief.ts";
import { complete } from "../../../src/core/complete.ts";
import { init } from "../../../src/core/methodology.ts";
import type { Brief, ContextAssumption, Handoff, WorkflowState } from "../../../src/core/types.ts";
import { drive } from "../../../src/methodologies/drive/index.ts";
import { withContextGrounding } from "../../../src/policies/index.ts";
import { answerFor, type Topic } from "./answer.ts";
import { loadCases } from "./load.ts";
import { casePath, ground, sourced } from "./replay-grounding.ts";

const NOW = "2026-12-29T00:00:00.000Z";

export interface Recorded {
  model: string;
  runs: {
    case: string;
    arm: string;
    turns: number;
    plan: string[];
    calls: {
      durationMs: number;
      tokens: { input: number; output: number; cacheWrite: number; cacheRead: number };
      digests: { prompt: string };
    }[];
  }[];
  audit: { case: string; arm: string; turn: number; question: string; topic: string }[];
}

/** One reply of a run, and for a reply that asks the answer it got. */
export type Turn =
  | { questions: string[]; answer?: string; claims: ContextAssumption[] }
  | { plan: string[] };

/** The replies of one run, rebuilt from the data file and the fixed answers of its case. */
export function scriptOf(data: Recorded, run: Recorded["runs"][number]): Turn[] {
  const one = loadCases().find((c) => c.id === run.case)!;
  const own = data.audit.filter((a) => a.case === run.case && a.arm === run.arm);
  return Array.from({ length: run.turns }, (_, i): Turn => {
    const asked = own.filter((a) => a.turn === i + 1);
    if (asked.length === 0) return { plan: run.plan };
    const answered = asked.map((a) => ({
      ...a,
      ...answerFor(one, a.topic as Topic),
    }));
    return {
      questions: asked.map((a) => a.question),
      // the text of the pilot's prompts, so the brief can be held against their digests
      answer: answered.map((a) => `Q: ${a.question}\nA: ${a.answer}`).join("\n"),
      claims: answered.map((a) =>
        sourced(
          a.answer,
          a.topic === "unmatched" ? "scripts/adlc-pilot/clarification/answer.ts" : casePath(one.id),
        ),
      ),
    };
  });
}

export interface Replayed {
  state: WorkflowState<"drive">;
  /** The brief of the unit for each turn that was dispatched. */
  briefs: Brief[];
  /** After each reply that asked and before its answer: why the unit, named, did not start. */
  held: string[];
}

const methodology = () => withContextGrounding(drive(), { entry: ["work"] });

/** Plays `turns` until they end or the engine does not dispatch the unit. */
export function replay(
  data: Recorded,
  run: Recorded["runs"][number],
  turns: readonly Turn[] = scriptOf(data, run),
): Replayed {
  const one = loadCases().find((c) => c.id === run.case)!;
  const m = methodology();
  const id = one.id;
  let state = init({ methodology: m, config: {}, now: NOW }).state;
  state = m.ceremonies["open"]!(state, {
    by: "planner",
    now: NOW,
    job: { id: "replay", goal: one.brief },
    units: [{ item: { id, title: one.title } }],
  }).state;
  const briefs: Brief[] = [];
  const held: string[] = [];
  const claims = [sourced(one.brief, casePath(id))];
  for (const [i, turn] of turns.entries()) {
    state = ground(state, m, id, claims, NOW);
    const dispatched = next(state, m, { now: NOW, items: [id] });
    state = dispatched.state;
    const brief = dispatched.briefs[0];
    if (!brief) break;
    briefs.push(brief);
    const asks = "questions" in turn;
    const handoff: Handoff = {
      item: id,
      role: brief.role.id,
      verdict: asks ? "escalate" : "done",
      produced: [],
      notes: asks ? "" : turn.plan.join(" "),
      do_not: [],
      open_questions: asks ? turn.questions : [],
    };
    const call = run.calls[i] ?? run.calls.at(-1)!;
    const t = call.tokens;
    const line = {
      item: id,
      role: handoff.role,
      model: data.model,
      tokensIn: t.input + t.cacheWrite + t.cacheRead,
      tokensOut: t.output,
      durationMs: call.durationMs,
      startedAt: NOW,
      endedAt: NOW,
    };
    state = complete(state, m, handoff, line, NOW).state;
    if (!asks) continue;
    const waiting = next(state, m, { now: NOW, items: [id] });
    held.push(waiting.skipped[0]?.reason ?? "not held");
    state = waiting.state;
    if (turn.answer === undefined) continue;
    const question = state.items[id]!.dependsOn.at(-1)!;
    const answer = { by: "human", now: NOW, item: question, text: turn.answer };
    state = m.ceremonies["resolve"]!(state, answer).state;
    claims.push(...turn.claims);
  }
  return { state, briefs, held };
}
