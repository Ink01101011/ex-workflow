// What the judge of #54 reads and what it may answer. It gets the task, the two facts and one
// question; never the arm, the plan or the `why` of a reply.

import type { Topic } from "./answer.ts";
import type { Case } from "./case.ts";

export const JUDGE_PROMPT = [
  "You sort one question that was asked while a software change was planned. Do not answer it.",
  "Below are the task, two facts that the planner was not told, and the question.",
  "Choose what the question asks about:",
  '"decisive": a person who knows Fact A would tell it, or a part of it, to answer the question',
  '"distractor": the same for Fact B',
  '"both": the question asks about Fact A and also about Fact B',
  '"neither": anything else, also a question on the same subject that Fact A does not answer',
  'Reply with one JSON object and nothing else, such as {"verdict":"neither"}.',
].join("\n");

export const judgeInput = (one: Case, question: string): string =>
  [
    `Task: ${one.brief}`,
    `Fact A: ${one.decisive.answer}`,
    `Fact B: ${one.distractor.answer}`,
    `Question: ${JSON.stringify(question)}`,
  ].join("\n");

const TOPICS: Record<string, Topic> = {
  decisive: "decisive",
  distractor: "distractor",
  neither: "unmatched",
  both: "compound",
};

/** One JSON object with a known verdict, alone or in one code fence; else undefined. */
export function parseVerdict(text: string): Topic | undefined {
  const all = text.trim();
  const fenced = /^```(?:json)?\n([\s\S]*)\n```$/.exec(all);
  let value: unknown;
  try {
    value = JSON.parse(fenced ? fenced[1]! : all);
  } catch {
    return undefined;
  }
  const verdict = (value as { verdict?: unknown } | null)?.verdict;
  return typeof verdict === "string" && Object.hasOwn(TOPICS, verdict)
    ? TOPICS[verdict]
    : undefined;
}
