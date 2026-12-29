export type Reply =
  | { verdict: "done"; plan: string[] }
  | { verdict: "escalate"; open_questions: string[] };

const strings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string" && x.trim() !== "");

/** One reply of the agent: one JSON object, alone or in one code fence; anything else is undefined. */
export function parseReply(text: string): Reply | undefined {
  const fenced = /^```(?:json)?\n([\s\S]*)\n```$/.exec(text.trim());
  let value: unknown;
  try {
    value = JSON.parse(fenced ? fenced[1]! : text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const { verdict, plan, open_questions } = value as Record<string, unknown>;
  if (verdict === "done" && strings(plan) && open_questions === undefined) return { verdict, plan };
  if (verdict === "escalate" && plan === undefined && strings(open_questions))
    return open_questions.length > 0 ? { verdict, open_questions } : undefined;
  return undefined;
}
