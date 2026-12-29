// Reads the one JSON object a stage answers with. Anything else is unreadable, never a guess.

export function parseNote(text: unknown): Record<string, unknown> | null {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\n([\s\S]*?)\n```$/.exec(trimmed);
  let value: unknown;
  try {
    value = JSON.parse(fenced ? (fenced[1] as string) : trimmed);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
