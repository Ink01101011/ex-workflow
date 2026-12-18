import type { Checked, Rejection, RejectionCode } from "./types.ts";

/** A passing contract check. */
export const accept = <T>(value: T): Checked<T> => ({ ok: true, value });

/** A failing contract check with one or more rejections; an empty list is a programming error. */
export function refuse<T = never>(rejections: Rejection[]): Checked<T> {
  if (rejections.length === 0) throw new TypeError("refuse: no rejection given");
  return { ok: false, rejections };
}

/** One rejection; `path` is a JSON pointer ("/" for the whole input). */
export const rejection = (code: RejectionCode, path: string, message: string): Rejection => ({
  code,
  path: path === "" ? "/" : path,
  message,
});
