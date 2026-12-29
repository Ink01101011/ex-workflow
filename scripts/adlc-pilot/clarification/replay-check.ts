// Holds a replayed state against the records of the run. Reads the state and the briefs of the
// engine; what the records say is only what it is held against.
//   node --import tsx scripts/adlc-pilot/clarification/replay-check.ts

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { digestText } from "../kit/digest.ts";
import { answerFor, type Topic } from "./answer.ts";
import { DATA } from "./endpoints.ts";
import { loadCases } from "./load.ts";
import { buildPrompt, type Arm } from "./prompt.ts";
import { replay, type Recorded, type Replayed } from "./replay.ts";

/** The prompt of a turn when the answers come from the brief the engine made. */
function promptFrom(run: Recorded["runs"][number], brief: Replayed["briefs"][number], at: number) {
  const one = loadCases().find((c) => c.id === run.case)!;
  const answers = brief.upstream.map((u) => u.notes);
  const first = buildPrompt(one, run.arm as Arm, [], at);
  return answers.length === 0 ? first : `${first}\n\nAnswered so far:\n${answers.join("\n")}`;
}

/** The claims a grounded brief carries: the brief of the case, then the answers so far. */
function claimsAt(data: Recorded, run: Recorded["runs"][number], turn: number): string[] {
  const one = loadCases().find((c) => c.id === run.case)!;
  const before = data.audit.filter(
    (a) => a.case === run.case && a.arm === run.arm && a.turn < turn,
  );
  return [one.brief, ...before.map((a) => answerFor(one, a.topic as Topic).answer)];
}

/** What differs between the engine's run and the records; none means they agree. */
export function replayFaults(
  data: Recorded,
  run: Recorded["runs"][number],
  { state, briefs, held }: Replayed,
): string[] {
  const faults: string[] = [];
  const own = data.audit.filter((a) => a.case === run.case && a.arm === run.arm);
  const done = state.events.flatMap((e) =>
    e.type === "item.completed"
      ? [e.payload as { id: string; verdict: string; open_questions: string[] }]
      : [],
  );
  const turns = done.filter((p) => p.id === run.case).length;
  if (turns !== run.turns) faults.push(`turns: the engine has ${turns}, the report ${run.turns}`);
  const asked = done.flatMap((p) => p.open_questions);
  if (JSON.stringify(asked) !== JSON.stringify(own.map((a) => a.question)))
    faults.push("the questions in the state are not the recorded ones");
  const items = Object.values(state.items).filter((i) => i.type === "question");
  const askingTurns = new Set(own.map((a) => a.turn)).size;
  if (items.length !== askingTurns)
    faults.push(`question items: ${items.length}, turns that asked: ${askingTurns}`);
  if (held.length !== askingTurns || held.some((why) => why !== "dependency"))
    faults.push(`the unit was not held for its answer: ${held.join(", ") || "never"}`);
  const work = state.stages.find((s) => s.id === "work");
  if (!work?.entryPolicy.some((p) => p.kind === "custom" && p.id === "context-grounded"))
    faults.push("the stage work has no grounding gate");
  for (const [i, brief] of briefs.entries()) {
    const claims = brief.context?.assumptions.map((a) => a.claim);
    if (JSON.stringify(claims) !== JSON.stringify(claimsAt(data, run, i + 1)))
      faults.push(`turn ${i + 1}: the brief does not carry its grounding context`);
    if (digestText(promptFrom(run, brief, i + 1)) !== run.calls[i]?.digests.prompt)
      faults.push(`turn ${i + 1}: the brief does not give what the model read`);
  }
  if (state.items[run.case]!.status !== "done") faults.push("the unit is not done");
  return faults;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const data = JSON.parse(readFileSync(DATA, "utf8")) as Recorded;
  for (const run of data.runs) {
    const out = replay(data, run);
    const faults = replayFaults(data, run, out);
    if (faults.length > 0) process.exitCode = 1;
    console.log(
      [run.arm, run.case, `turns ${out.briefs.length}`, `held ${out.held.length}`, ...faults].join(
        "  ",
      ),
    );
  }
}
