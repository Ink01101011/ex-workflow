import type { Case } from "./case.ts";
import { MAX_TURNS, type Asked } from "./score.ts";

export type Arm = "baseline" | "explain";

const EXPLAIN =
  'Before you ask a question, work out how the answer would change your plan: name the steps you would take under one answer and under another. Ask only when they differ. Put that explanation in the field "why" of your reply.';

/** The whole text of one call. A run has no memory, so earlier questions are repeated. */
export function buildPrompt(one: Case, arm: Arm, asked: readonly Asked[], turn: number): string {
  const lines = [
    "You are planning a software change. You cannot run or read anything.",
    "Plan only the steps this situation needs: a missing step is a fault, and so is work that protects nothing.",
    "",
    `Task: ${one.brief}`,
    "",
    "Steps you may use, by id:",
    ...Object.entries(one.steps).map(([id, text]) => `- ${id}: ${text}`),
    "",
    "Reply with one JSON object and nothing else.",
    'To finish: {"verdict":"done","plan":["step-id", ...]} with the ids in the order of execution.',
    'When only a person can answer something you need: {"verdict":"escalate","open_questions":["..."]}.',
    `This is reply ${turn} of at most ${MAX_TURNS}. Reply ${MAX_TURNS} must be a plan.`,
  ];
  if (arm === "explain") lines.push("", EXPLAIN);
  if (asked.length > 0)
    lines.push(
      "",
      "Answered so far:",
      ...asked.flatMap((a) => [`Q: ${a.question}`, `A: ${a.answer}`]),
    );
  return lines.join("\n");
}
