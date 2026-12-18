import { accept, refuse, rejection } from "./checked.ts";
import type { Checked } from "./types.ts";

/** The contract major version this engine writes. */
export const CONTRACT_VERSION = 1;
/** Every contract major version this engine reads, ascending. */
export const SUPPORTED_CONTRACT_VERSIONS: readonly number[] = Object.freeze([1]);

/**
 * Picks the highest version both sides speak. `offered` is the peer's list (any order); a peer
 * that offers nothing this engine supports is refused with `unknown-schema`, never downgraded.
 */
export function negotiateContractVersion(
  offered: readonly number[],
  supported: readonly number[] = SUPPORTED_CONTRACT_VERSIONS,
): Checked<number> {
  if (!Array.isArray(offered))
    return refuse([rejection("unknown-schema", "/", "the peer offered no version list")]);
  const numbers = offered.filter((v): v is number => typeof v === "number");
  const common = numbers.filter((v) => Number.isInteger(v) && supported.includes(v));
  if (common.length === 0)
    return refuse([
      rejection(
        "unknown-schema",
        "/",
        `no common contract version: peer offers [${numbers.join(", ")}], engine supports [${supported.join(", ")}]`,
      ),
    ]);
  return accept(Math.max(...common));
}

/** Refuses a document whose `contractVersion` this engine does not read. */
export function checkContractVersion(
  version: unknown,
  supported: readonly number[] = SUPPORTED_CONTRACT_VERSIONS,
): Checked<number> {
  if (typeof version === "number" && Number.isInteger(version) && supported.includes(version))
    return accept(version);
  return refuse([
    rejection(
      "unknown-schema",
      "/contractVersion",
      `contract version ${JSON.stringify(version)} is not one of [${supported.join(", ")}]`,
    ),
  ]);
}
