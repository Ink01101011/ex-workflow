// The fixed prompts. No prompt tells a stage which arm it is in or that an error may be planted.

import type { Stage } from "./slots.ts";
import type { Task } from "./tasks.ts";

export interface Call {
  prompt: string;
  input: string;
}

const list = (entries: Record<string, string>): string =>
  Object.entries(entries)
    .map(([name, meaning]) => `- ${name}: ${meaning}`)
    .join("\n");

const ONLY_JSON =
  "Answer with one flat JSON object and nothing else. Numbers and booleans are JSON values, not strings.";

const PROMPTS: Record<Stage, (task: Task) => string> = {
  stage1: (task) =>
    `You write the handoff note for the next worker. From the source, give these facts.\n${list(task.facts)}\n${ONLY_JSON}`,
  check: (task) =>
    `You check a handoff note before the next worker gets it. Compare every fact of the note with the source and replace each one the source does not support. The facts are:\n${list(task.facts)}\n${ONLY_JSON} Give every fact.`,
  stage2: (task) =>
    `You continue from a handoff note; the source is there to look things up. Repeat every fact you work with under its own name and add these results.\n${list(task.middle)}\n${ONLY_JSON}`,
  stage3: (task) =>
    `You finish from the handoff note of the last worker. ${task.question}\nRepeat every fact and result of the note under its own name and add "answer".\n${ONLY_JSON}`,
};

/** `note` is the handoff the stage gets; stage 3 does not get the source. */
export function stageCall(task: Task, stage: Stage, note: string): Call {
  const source = `Source:\n${task.source}`;
  const handoff = `Handoff note:\n${note}`;
  const input =
    stage === "stage1" ? source : stage === "stage3" ? handoff : `${source}\n\n${handoff}`;
  return { prompt: PROMPTS[stage](task), input };
}
