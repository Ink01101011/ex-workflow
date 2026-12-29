// Scores the kept calls of #54 with the existing scorer and applies the preregistered rule.
// Starts nothing, and never reads a calibration store.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { compareRuns } from "../../../src/common/compare-runs.ts";
import { costOf } from "../handoff-errors/cost.ts";
import { readCall, storeModel, type CallState } from "../handoff-errors/pilot-store.ts";
import { readRuns, type KeptRun } from "../kit/index.ts";
import { JUDGE_PILOT } from "./judge.ts";
import { judged } from "./paid.ts";
import type { Arm } from "./prompt.ts";
import type { Score } from "./score.ts";
import { sumCalls } from "./sum-calls.ts";
import { walk, type Driven } from "./walk.ts";

export const PILOT = "clarification";
const MIN_NET_WINS = 2;
const MORE_NEEDLESS = 0.5;
const MIN_PAIRS = 8;

/** What 10 pairs can show, said with every report. */
export const TELLS_APART = [
  "feasible, decisive found, needless questions and turns are paired by case; with 10 pairs an",
  "exact sign test reaches p < 0.05 only when at least 6 cases differ one way and none the other.",
  "Smaller differences of any of the four cannot be told apart from chance in one pass.",
].join(" ");

/** The judge line: its own model, calls and tokens. */
function judgeLine(store: string) {
  const model = storeModel(store, JUDGE_PILOT);
  // a store whose judge was never asked has no runs folder
  const read = existsSync(join(store, "runs")) ? readRuns(store) : null;
  if (read && !read.ok) throw new Error(read.reason);
  const calls: CallState[] = (read?.value ?? []).map((run) => ({
    state: "done",
    run,
    output: run.output ?? "",
  }));
  return { model, calls: calls.length, cost: costOf(calls) };
}

/** The one record of a finished valid run, as tokens and turns. */
function figures(driven: Driven, feasible: boolean) {
  const runs: KeptRun[] = driven.calls.flatMap((c) => (c.state === "done" ? [c.run] : []));
  const record = sumCalls(runs, feasible);
  if (!record.ok) return { tokens: { unknown: record.reason }, turns: runs.length };
  const [variant] = compareRuns([record.value], { baseline: driven.arm }).variants;
  return { tokens: { value: variant!.mean.tokens }, turns: variant!.mean.turns };
}

export async function report(store: string) {
  const model = storeModel(store, PILOT);
  const judgeStore = join(store, "judge");
  const driven = await walk(async (spec) => readCall(store, spec), judged(judgeStore));
  const runs: (Omit<Score, "asked" | "faults"> &
    ReturnType<typeof figures> & { case: string; arm: Arm })[] = [];
  const invalid = [];
  const unfinished: string[] = [];
  const audit = [];
  for (const d of driven) {
    const at = { case: d.one.id, arm: d.arm };
    if (d.run === null) unfinished.push(`${d.arm}.${d.one.id}`);
    else if (!d.run.valid) {
      const reasons = d.calls.flatMap((c) => (c.state === "invalid" ? c.reasons : []));
      if (d.run.reason !== undefined) reasons.push(d.run.reason);
      invalid.push({ ...at, turn: d.run.failedTurn, reasons });
    } else {
      const { asked, faults: _faults, ...score } = d.run.score;
      runs.push({ ...at, ...score, ...figures(d, score.feasible) });
      for (const { turn, question, topic } of asked) audit.push({ ...at, turn, question, topic });
    }
  }

  const ids = [...new Set(driven.map((d) => d.one.id))];
  const of = (id: string, arm: Arm) => runs.find((r) => r.case === id && r.arm === arm);
  const paired = ids.filter((id) => of(id, "baseline") && of(id, "explain"));
  const won = paired.filter((id) => of(id, "explain")!.feasible && !of(id, "baseline")!.feasible);
  const lost = paired.filter((id) => of(id, "baseline")!.feasible && !of(id, "explain")!.feasible);
  const needless = (arm: Arm): number | null =>
    paired.length === 0
      ? null
      : paired.reduce((sum, id) => sum + of(id, arm)!.needlessQuestions, 0) / paired.length;
  const meanNeedless = { baseline: needless("baseline"), explain: needless("explain") };

  let result: "gain" | "no-gain" | "no-room" | "incomplete" = "incomplete";
  if (unfinished.length === 0 && paired.length >= MIN_PAIRS) {
    const more = meanNeedless.explain! - meanNeedless.baseline!;
    const gain = won.length - lost.length >= MIN_NET_WINS && more <= MORE_NEEDLESS;
    // a baseline that leaves fewer than two cases to win cannot show a gain
    const passed = paired.filter((id) => of(id, "baseline")!.feasible).length;
    const room = paired.length - passed >= MIN_NET_WINS;
    result = gain ? "gain" : room ? "no-gain" : "no-room";
  }

  const arm = (name: Arm) => {
    const own = runs.filter((r) => r.arm === name);
    const sum = (read: (r: (typeof own)[number]) => number): number =>
      own.reduce((total, r) => total + read(r), 0);
    return {
      runs: own.length,
      feasible: sum((r) => Number(r.feasible)),
      decisiveFound: sum((r) => Number(r.decisiveFound)),
      needlessQuestions: sum((r) => r.needlessQuestions),
      turns: sum((r) => r.turns),
      guesses: sum((r) => Number(r.feasible && !r.decisiveFound)),
      cost: costOf(driven.flatMap((d) => (d.arm === name ? d.calls : []))),
    };
  };
  return {
    pilot: PILOT,
    model,
    verdict: { result, paired, won, lost, meanNeedless },
    arms: { baseline: arm("baseline"), explain: arm("explain") },
    runs,
    invalid,
    unfinished,
    audit,
    judge: judgeLine(judgeStore),
    tellsApart: TELLS_APART,
  };
}
