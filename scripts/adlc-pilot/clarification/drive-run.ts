import { answerFor, type Topic } from "./answer.ts";
import type { Case } from "./case.ts";
import { buildPrompt, type Arm } from "./prompt.ts";
import { parseReply } from "./reply.ts";
import { MAX_TURNS, scoreRun, type Asked, type Score } from "./score.ts";

/** One call of the agent; `undefined` when the call itself failed (crash, hang, no output). */
export type Call = (prompt: string, turn: number) => Promise<string | undefined>;

/** The topic of one question; `undefined` when the judge gave no readable verdict. */
export type Judge = (question: string) => Promise<Topic | undefined>;

/** A call that was never started: the run is unfinished, not invalid. */
export class Missing extends Error {}

export type Run =
  | { valid: true; replies: string[]; score: Score }
  | { valid: false; replies: string[]; failedTurn: number; reason?: string };

/** The turns of one case in one arm. A failed call makes the run invalid and nothing runs again. */
export async function driveRun(one: Case, arm: Arm, call: Call, judge: Judge): Promise<Run> {
  const replies: string[] = [];
  const asked: Asked[] = [];
  const topics = new Map<string, Topic>();
  for (let turn = 1; turn <= MAX_TURNS; turn++) {
    const text = await call(buildPrompt(one, arm, asked, turn), turn);
    if (text === undefined) return { valid: false, replies, failedTurn: turn };
    replies.push(text);
    const reply = parseReply(text);
    if (reply?.verdict !== "escalate") break;
    for (const question of reply.open_questions) {
      const topic = topics.get(question) ?? (await judge(question));
      if (topic === undefined) {
        const reason = "the judge gave no readable verdict";
        return { valid: false, replies, failedTurn: turn, reason };
      }
      topics.set(question, topic);
      asked.push({ turn, question, ...answerFor(one, topic) });
    }
  }
  return { valid: true, replies, score: scoreRun(one, replies, (q) => topics.get(q)) };
}
