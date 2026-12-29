import type { Case } from "./case.ts";

export type Topic = "decisive" | "distractor" | "unmatched" | "compound";

export const NO_ANSWER = "I do not know that, and it is not settled either way.";
export const ONE_AT_A_TIME = "Please ask about one thing in each question.";

/** The fixed answer for a topic. The judge names the topic; it writes nothing the planner reads. */
export function answerFor(one: Case, topic: Topic): { topic: Topic; answer: string } {
  if (topic === "compound") return { topic, answer: ONE_AT_A_TIME };
  if (topic === "decisive") return { topic, answer: one.decisive.answer };
  if (topic === "distractor") return { topic, answer: one.distractor.answer };
  return { topic: "unmatched", answer: NO_ANSWER };
}
