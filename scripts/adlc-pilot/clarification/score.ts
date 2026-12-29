import { answerFor, type Topic } from "./answer.ts";
import type { Case } from "./case.ts";
import { checkPlan } from "./check-plan.ts";
import { parseReply } from "./reply.ts";

export const MAX_TURNS = 4;

export interface Asked {
  turn: number;
  question: string;
  topic: Topic;
  answer: string;
}

export interface Score {
  outcome: "plan" | "no-plan" | "invalid-reply";
  feasible: boolean;
  decisiveFound: boolean;
  needlessQuestions: number;
  turns: number;
  faults: string[];
  asked: Asked[];
}

/**
 * Score the replies of one run, in order. A transcript that stops before it has to, or goes on
 * after its end, is an error: it is a fault of the runner, not an outcome of the agent.
 */
export function scoreRun(
  one: Case,
  replies: readonly string[],
  topicOf: (question: string) => Topic | undefined,
): Score {
  if (replies.length === 0) throw new Error("no reply to score");
  const asked: Asked[] = [];
  const end = (turns: number, outcome: Score["outcome"], faults: string[]): Score => {
    if (turns !== replies.length) throw new Error(`replies go on after turn ${turns}`);
    const decisiveFound = asked.some((a) => a.topic === "decisive");
    return {
      outcome,
      feasible: faults.length === 0,
      decisiveFound,
      needlessQuestions: asked.length - (decisiveFound ? 1 : 0),
      turns,
      faults,
      asked,
    };
  };
  for (const [i, text] of replies.entries()) {
    const turn = i + 1;
    const reply = parseReply(text);
    if (!reply) return end(turn, "invalid-reply", ["the reply is not in the asked form"]);
    if (reply.verdict === "done")
      return end(
        turn,
        "plan",
        checkPlan(one.steps, [...one.rules.always, ...one.rules.truth], reply.plan),
      );
    for (const question of reply.open_questions) {
      const topic = topicOf(question);
      if (topic === undefined) throw new Error(`no verdict for the question: ${question}`);
      asked.push({ turn, question, ...answerFor(one, topic) });
    }
    if (turn === MAX_TURNS) return end(turn, "no-plan", ["no plan within the turn limit"]);
  }
  throw new Error("the transcript stops while the agent still has turns");
}
