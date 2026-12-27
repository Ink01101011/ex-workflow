// ADLC C5 (ex-workflow #61): the refusals of an authorization step, and the order its steps run in.
import { rejection } from "../common/adlc/checked.ts";
import type { Rejection } from "../common/adlc/types.ts";

/** The problems of the first step that has any; a later step runs only when the earlier ones passed. */
export function firstOf(...steps: (() => Rejection[])[]): Rejection[] {
  for (const step of steps) {
    const problems = step();
    if (problems.length) return problems;
  }
  return [];
}

export const denied = (path: string, why: string) => rejection("grant-denied", path, why);

export const malformed = (path: string, why: string) => rejection("invalid-shape", path, why);

export const unsupported = (path: string, why: string) =>
  rejection("unsupported-transition", path, why);

export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}
