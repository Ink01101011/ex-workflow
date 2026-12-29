import { answerQuestion } from "./answer.ts";
import type { Case } from "./case.ts";
import { buildPrompt, type Arm } from "./prompt.ts";
import { parseReply } from "./reply.ts";
import { MAX_TURNS, scoreRun, type Asked, type Score } from "./score.ts";

/** One call of the agent; `undefined` when the call itself failed (crash, hang, no output). */
export type Call = (prompt: string, turn: number) => Promise<string | undefined>;

export type Run =
  | { valid: true; replies: string[]; score: Score }
  | { valid: false; replies: string[]; failedTurn: number };

/** The turns of one case in one arm. A failed call makes the run invalid and nothing runs again. */
export async function driveRun(one: Case, arm: Arm, call: Call): Promise<Run> {
  const replies: string[] = [];
  const asked: Asked[] = [];
  for (let turn = 1; turn <= MAX_TURNS; turn++) {
    const text = await call(buildPrompt(one, arm, asked, turn), turn);
    if (text === undefined) return { valid: false, replies, failedTurn: turn };
    replies.push(text);
    const reply = parseReply(text);
    if (reply?.verdict !== "escalate") break;
    for (const question of reply.open_questions)
      asked.push({ turn, question, ...answerQuestion(one, question) });
  }
  return { valid: true, replies, score: scoreRun(one, replies) };
}
