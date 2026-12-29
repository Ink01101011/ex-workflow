// Checks of the values a ceremony takes from its input (FX-1). An id of the wrong type must be
// refused here: as an object key the list `["A"]` is the text `"A"`.
import { failInput } from "./errors.ts";

export const isObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

export function textList(value: unknown, what: string, fix = 'pass e.g. ["A"]'): string[] {
  if (!Array.isArray(value) || !value.every((x) => typeof x === "string"))
    failInput(`${what} must be a list of texts`, fix);
  return value;
}

/** A list of objects; one that is left out is empty. */
export function recordList(value: unknown, what: string): Array<Record<string, unknown>> {
  const list = value ?? [];
  if (!Array.isArray(list) || !list.every(isObject))
    failInput(`${what} must be a list of objects`, "pass [{ ... }] or leave it out");
  return list;
}

export function optionalText(value: unknown, what: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") failInput(`${what} must be a text`, "pass a text or leave it out");
  return value;
}

/** A flag that is left out is false; any other value than true or false is refused. */
export function optionalFlag(value: unknown, what: string): boolean {
  if (value !== undefined && typeof value !== "boolean")
    failInput(`${what} must be true or false`, "pass true, false or leave it out");
  return value === true;
}
