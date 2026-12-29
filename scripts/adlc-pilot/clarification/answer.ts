import type { Case, Fact } from "./case.ts";

export type Topic = "decisive" | "distractor" | "unmatched" | "compound";

export const NO_ANSWER = "I have nothing more to tell you about that.";
export const ONE_AT_A_TIME = "Please ask about one thing in each question.";

function about(fact: Fact, words: readonly string[]): boolean {
  return fact.match.some(
    (group) =>
      group.length > 0 && group.every((start) => words.some((word) => word.startsWith(start))),
  );
}

/** The fixed answer to a question. Nothing is made up for a question the list does not cover. */
export function answerQuestion(one: Case, question: string): { topic: Topic; answer: string } {
  const words = question.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const decisive = about(one.decisive, words);
  const distractor = about(one.distractor, words);
  if (decisive && distractor) return { topic: "compound", answer: ONE_AT_A_TIME };
  if (decisive) return { topic: "decisive", answer: one.decisive.answer };
  if (distractor) return { topic: "distractor", answer: one.distractor.answer };
  return { topic: "unmatched", answer: NO_ANSWER };
}
