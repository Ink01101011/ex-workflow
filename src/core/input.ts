// Checks of the values a ceremony takes from its input (FX-1). An id of the wrong type must be
// refused here: as an object key the list `["A"]` is the text `"A"`.
import { failInput } from "./errors.ts";

export const isObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

const refuse = (what: string, must: string, fix = "give that, or leave it out") =>
  failInput(`${what} must be ${must}`, fix);

export function textList(value: unknown, what: string, fix = 'pass e.g. ["A"]'): string[] {
  if (!Array.isArray(value) || !value.every((x) => typeof x === "string"))
    refuse(what, "a list of texts", fix);
  return value as string[];
}

/** A list of objects; one that is left out is empty. */
export function recordList(value: unknown, what: string): Array<Record<string, unknown>> {
  const list = value ?? [];
  if (!Array.isArray(list) || !list.every(isObject)) refuse(what, "a list of objects");
  return list as Array<Record<string, unknown>>;
}

export function optionalText(value: unknown, what: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") refuse(what, "a text");
  return value as string;
}

/** A flag that is left out is false; any other value than true or false is refused. */
export function optionalFlag(value: unknown, what: string): boolean {
  if (value !== undefined && typeof value !== "boolean") refuse(what, "true or false");
  return value === true;
}
