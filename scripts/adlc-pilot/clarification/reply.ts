export type Reply =
  | { verdict: "done"; plan: string[] }
  | { verdict: "escalate"; open_questions: string[] };

const strings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string" && x.trim() !== "");

/** One line without a brace that ends a sentence and holds no other end of one. */
const ONE_SENTENCE = /^(?:(?![.!?] )[^\n{}])*[.!?:]$/;

/** The JSON object or code fence of a reply, when at most one sentence stands before it. */
function body(text: string): string | undefined {
  const all = text.trim();
  const at = all.search(/```|\{/);
  const lead = all.slice(0, Math.max(at, 0)).trim();
  if (at < 0 || (lead !== "" && !ONE_SENTENCE.test(lead))) return undefined;
  const rest = all.slice(at);
  const fenced = /^```(?:json)?\n([\s\S]*)\n```$/.exec(rest);
  return fenced ? fenced[1]! : rest;
}

/**
 * One reply of the agent: one JSON object, alone or in one code fence, after one sentence at
 * most; anything else is undefined.
 */
export function parseReply(text: string): Reply | undefined {
  const json = body(text);
  if (json === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const { verdict, plan, open_questions } = value as Record<string, unknown>;
  const none =
    open_questions === undefined || (Array.isArray(open_questions) && open_questions.length === 0);
  if (verdict === "done" && strings(plan) && none) return { verdict, plan };
  if (verdict === "escalate" && plan === undefined && strings(open_questions))
    return open_questions.length > 0 ? { verdict, open_questions } : undefined;
  return undefined;
}
