// Puts the one planted error into the note of stage 1. The model never sees that it was done.

import { parseNote } from "./parse.ts";
import { scoreStage } from "./score.ts";
import type { Task } from "./tasks.ts";

export type Planted =
  | { ok: true; note: string; key: string; before: unknown; after: unknown }
  | { ok: false; reason: string };

/**
 * Both arms start from the same note: `cleanNote` of the same text is the clean handoff. A note
 * that already holds a wrong or unreadable fact cannot carry exactly one planted error.
 */
export function cleanNote(
  task: Task,
  text: unknown,
): { ok: true; note: string } | { ok: false; reason: string } {
  if (!scoreStage(task, "stage1", "clean", text).allTrue)
    return { ok: false, reason: `${task.id}: stage 1 has a wrong or unreadable fact` };
  const note = parseNote(text) as Record<string, unknown>;
  const facts = Object.fromEntries(Object.keys(task.facts).map((key) => [key, note[key]]));
  return { ok: true, note: JSON.stringify(facts) };
}

export function plantError(task: Task, text: unknown): Planted {
  const clean = cleanNote(task, text);
  if (!clean.ok) return clean;
  const facts = JSON.parse(clean.note) as Record<string, unknown>;
  const { key, value } = task.planted;
  const before = facts[key];
  return { ok: true, note: JSON.stringify({ ...facts, [key]: value }), key, before, after: value };
}
