// The judge as paid calls of its own store: one verdict for one question text of a case, kept
// and used again. An unreadable verdict is asked once more.

import { digestText } from "../kit/digest.ts";
import { claudeCommand, type Command } from "../kit/index.ts";
import type { CallSpec, CallState } from "../handoff-errors/pilot-store.ts";
import type { Case } from "./case.ts";
import { Missing, type Judge } from "./drive-run.ts";
import { JUDGE_PROMPT, judgeInput, parseVerdict } from "./judge-prompt.ts";

export const JUDGE_PILOT = "clarification-judge";
export const JUDGE_MODEL = "claude-haiku-5-5";
const TRIES = 2;

/** The text-only command of the kit with a short system prompt and no thinking. */
export function judgeCommand(model: string): Command {
  const base = claudeCommand(model);
  return {
    ...base,
    args: [...base.args, "--system-prompt", "You sort questions. You reply with JSON only."],
    env: { ...base.env, MAX_THINKING_TOKENS: "0" },
  };
}

export function judgeSpec(one: Case, question: string, attempt: number): CallSpec {
  const input = judgeInput(one, question);
  const digest = digestText(`${JUDGE_PROMPT}\n${input}`).slice(7, 23);
  const key = `judge.${one.id}.${digest}.a${attempt}`;
  return { key, variant: "judge", scenario: one.id, prompt: JUDGE_PROMPT, input };
}

/** A call that failed gives no verdict and is not asked again: its outcome is unknown. */
export const judgeWith =
  (get: (spec: CallSpec) => Promise<CallState>) =>
  (one: Case): Judge =>
  async (question) => {
    for (let attempt = 1; attempt <= TRIES; attempt++) {
      const call = await get(judgeSpec(one, question, attempt));
      if (call.state === "missing") throw new Missing();
      if (call.state !== "done") return undefined;
      const topic = parseVerdict(call.output);
      if (topic !== undefined) return topic;
    }
    return undefined;
  };
