export type Rule = { why: string } & (
  | { kind: "need" | "never"; step: string }
  | { kind: "before"; first: string; next: string }
);

export interface Fact {
  answer: string;
  /** A question is about this fact when every word start of one group occurs in it. */
  match: string[][];
}

export interface Case {
  id: string;
  title: string;
  /** What the withheld fact calls for: extra compatibility work, or the direct change. */
  path: "compatibility" | "direct";
  brief: string;
  steps: Record<string, string>;
  decisive: Fact;
  distractor: Fact;
  rules: { always: Rule[]; truth: Rule[]; other: Rule[] };
  reference: string[];
  /** The other value of the decisive fact, and a plan that would be right then. */
  counterfactual: { answer: string; plan: string[] };
  probes: { decisive: string[]; distractor: string[]; unmatched: string[] };
}
