// Counts the judge on labelled questions. Starts judge calls only, never a planner call.
//   node --import tsx scripts/adlc-pilot/clarification/validate-judge.ts --model <full id> \
//     --root <folder outside the repository> --max-calls <n> <set.json[,labels.json]>...
// A set is `{case: {decisive: [], needless: []}}`, or `[{id, questions}]` with a labels file
// `[{id, labels}]`.

import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { drive, type Summary } from "../handoff-errors/paid-calls.ts";
import { STOP_FACTOR, type Command } from "../kit/index.ts";
import type { Topic } from "./answer.ts";
import { JUDGE_PILOT, judgeCommand, judgeWith } from "./judge.ts";
import { loadCases } from "./load.ts";
import { spentIn, storesIn } from "./spent.ts";

/** All judge calls of the validation, over every model. */
export const CAP_TOKENS = 150_000;
/** Kept free, because the call that crosses a stop has already run. */
const RESERVE_TOKENS = 5_000;

export interface Labelled {
  case: string;
  question: string;
  label: string;
}

const read = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));

export function loadSet(path: string, labels?: string): Labelled[] {
  const set = read(path);
  if (labels === undefined)
    return Object.entries(set as Record<string, Record<string, string[]>>).flatMap(([id, kinds]) =>
      Object.entries(kinds).flatMap(([label, questions]) =>
        questions.map((question) => ({ case: id, question, label })),
      ),
    );
  const named = read(labels) as { id: string; labels: string[] }[];
  return (set as { id: string; questions: string[] }[]).flatMap(({ id, questions }) => {
    const own = named.find((one) => one.id === id)?.labels;
    if (own?.length !== questions.length) throw new Error(`no label for each question of ${id}`);
    return questions.map((question, i) => ({ case: id, question, label: own[i]! }));
  });
}

export interface Verdict extends Labelled {
  /** Null when the judge gave no readable verdict, undefined when it was never asked. */
  topic: Topic | null | undefined;
}

/**
 * `missed`: decisive questions not judged so. `told`: others judged decisive. A question that
 * was never asked counts in neither.
 */
export function count(all: readonly Verdict[]) {
  const verdicts = all.filter((v) => v.topic !== undefined);
  const decisive = verdicts.filter((v) => v.label === "decisive");
  const others = verdicts.filter((v) => v.label !== "decisive");
  return {
    decisive: decisive.length,
    missed: decisive.filter((v) => v.topic !== "decisive").length,
    others: others.length,
    told: others.filter((v) => v.topic === "decisive").length,
  };
}

export async function validate(options: {
  root: string;
  model: string;
  maxCalls: number;
  command: Command;
  sets: { name: string; questions: Labelled[] }[];
  capTokens?: number;
}) {
  const { root, model, maxCalls, command, sets } = options;
  const store = join(root, model);
  const others = spentIn(storesIn(root).filter((folder) => folder !== store));
  const left = (options.capTokens ?? CAP_TOKENS) - RESERVE_TOKENS - (others ?? Infinity);
  const cases = loadCases();
  const results = sets.map(({ name, questions }) => ({
    name,
    verdicts: questions.map((q): Verdict => ({ ...q, topic: undefined })),
  }));
  const summary: Summary = await drive(
    { pilot: JUDGE_PILOT, estimateTokens: CAP_TOKENS, stopNames: [] },
    {
      store,
      model,
      maxCalls,
      command: () => command,
      estimateTokens: Math.max(left, 1) / STOP_FACTOR,
    },
    async (get) => {
      const stops = left > 0 ? [] : [{ name: "budget", reason: "no judge tokens are left" }];
      const judge = judgeWith((spec) => get(spec, stops));
      for (const { verdicts } of results)
        for (const v of verdicts) {
          const one = cases.find((c) => c.id === v.case);
          if (!one) throw new Error(`no case "${v.case}"`);
          v.topic = (await judge(one)(v.question)) ?? null;
        }
    },
  );
  return {
    model,
    summary,
    tokens: { thisModel: spentIn([store]), allModels: spentIn(storesIn(root)) },
    sets: results.map(({ name, verdicts }) => ({
      name,
      ...count(verdicts),
      unjudged: verdicts.filter((v) => v.topic === undefined).length,
      byCase: cases.map((c) => {
        const { missed, told } = count(verdicts.filter((v) => v.case === c.id));
        return `${c.id.slice(0, 2)}:${missed}/${told}`;
      }),
      disagreements: verdicts.filter(
        (v) => v.topic !== undefined && (v.label === "decisive") !== (v.topic === "decisive"),
      ),
    })),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      model: { type: "string" },
      root: { type: "string" },
      "max-calls": { type: "string" },
    },
  });
  const { model, root } = values;
  if (model === undefined || root === undefined || positionals.length === 0)
    throw new Error(
      "usage: validate-judge.ts --model <id> --root <folder> --max-calls <n> <set>...",
    );
  const sets = positionals.map((arg) => {
    const [path, labels] = arg.split(",") as [string, string?];
    return { name: basename(path, ".json"), questions: loadSet(path, labels) };
  });
  const maxCalls = Number(values["max-calls"]);
  const command = judgeCommand(model);
  console.log(JSON.stringify(await validate({ root, model, maxCalls, command, sets }), null, 2));
}
