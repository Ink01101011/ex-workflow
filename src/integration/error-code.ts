// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 14): the errors of the engine. The host
// passes a methodology in, and that one can come from another copy of the package (ESM beside CJS):
// its errors are of another class, so they are known by name and code.
import type { ErrorCode } from "../core/types.ts";

/** The code of an error of the engine, of whatever copy; undefined for every other error. */
export function errorCode(error: unknown): ErrorCode | undefined {
  if (!(error instanceof Error) || error.name !== "WorkflowError") return undefined;
  const { code } = error as { code?: unknown };
  return typeof code === "string" ? (code as ErrorCode) : undefined;
}

/** The rule that an error of the engine names. */
export const errorRule = (error: unknown): unknown =>
  errorCode(error) === undefined ? undefined : (error as { rule?: unknown }).rule;
