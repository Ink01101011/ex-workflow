// The matcher on two question sets, by case. `held-out.json` was written
// before the word lists were changed and is only counted; the lists were made with
// `development.json` and the probes of the cases.
//   node --import tsx scripts/adlc-pilot/clarification/measure.ts [held-out|development]

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { answerQuestion } from "./answer.ts";
import { loadCases } from "./load.ts";

export type Questions = Record<string, { decisive: string[]; needless: string[] }>;

export const questions = (name: "held-out" | "development"): Questions =>
  JSON.parse(readFileSync(new URL(`${name}.json`, import.meta.url), "utf8")) as Questions;

/** `missed`: decisive forms not answered; `told`: needless ones answered with the fact. */
export function measure(name: "held-out" | "development") {
  const set = questions(name);
  return loadCases().map((one) => {
    const { decisive, needless } = set[one.id]!;
    const topic = (question: string) => answerQuestion(one, question).topic;
    return {
      case: one.id,
      decisive: decisive.length,
      missed: decisive.filter((q) => topic(q) !== "decisive"),
      needless: needless.length,
      told: needless.filter((q) => topic(q) === "decisive"),
    };
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  console.log(
    JSON.stringify(
      measure(process.argv[2] === "development" ? "development" : "held-out"),
      null,
      1,
    ),
  );
