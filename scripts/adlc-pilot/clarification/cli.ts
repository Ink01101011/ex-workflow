/**
 * check                          hold the committed cases to their rules
 * score <case-id> <replies.json> <topics.json>
 *                                score one run; replies.json is an array of reply texts,
 *                                topics.json names the topic of each question in them
 */
import { readFileSync } from "node:fs";
import type { Topic } from "./answer.ts";
import { setFaults } from "./check-cases.ts";
import { loadCases } from "./load.ts";
import { scoreRun } from "./score.ts";

const [command, id, file, topicsFile] = process.argv.slice(2);
const cases = loadCases();
if (command === "check") {
  const faults = setFaults(cases);
  console.log(faults.length === 0 ? `${cases.length} cases fit` : faults.join("\n"));
  process.exitCode = faults.length === 0 ? 0 : 1;
} else if (command === "score" && file !== undefined && topicsFile !== undefined) {
  const one = cases.find((c) => c.id === id);
  if (!one) throw new Error(`no case "${id}"`);
  const replies: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(replies) || !replies.every((r) => typeof r === "string"))
    throw new Error("the file is not an array of reply texts");
  const topics = JSON.parse(readFileSync(topicsFile, "utf8")) as Record<string, Topic>;
  const topicOf = (q: string) => (Object.hasOwn(topics, q) ? topics[q] : undefined);
  console.log(JSON.stringify(scoreRun(one, replies, topicOf), null, 2));
} else {
  console.error("usage: cli.ts check | score <case-id> <replies.json> <topics.json>");
  process.exitCode = 2;
}
