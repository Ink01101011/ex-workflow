// ADLC B2 (spec §32): structural reading of the contract documents with the schema generated from
// src/common/adlc/types.ts. Experimental and internal: src/schema/index.ts does not export it.
import { accept, refuse, rejection } from "../common/adlc/checked.ts";
import type { Checked, DispatchEnvelope, ExecutionReport } from "../common/adlc/types.ts";
import { checkContractVersion } from "../common/adlc/version.ts";
import { ADLC_DEFINITIONS } from "./generated.ts";
import { validate } from "./validate.ts";

export interface ContractDocuments {
  DispatchEnvelope: DispatchEnvelope;
  ExecutionReport: ExecutionReport;
}
export type ContractDocumentName = keyof ContractDocuments;

/**
 * Reads one contract document from untrusted JSON: the version first (`unknown-schema`, nothing
 * else is checked), then the generated schema (`invalid-shape`, one rejection per schema error).
 */
export function readContractDocument<K extends ContractDocumentName>(
  name: K,
  doc: unknown,
): Checked<ContractDocuments[K]> {
  if (typeof doc !== "object" || doc === null || Array.isArray(doc))
    return refuse([rejection("invalid-shape", "/", `a ${name} must be a JSON object`)]);
  const version = checkContractVersion((doc as { contractVersion?: unknown }).contractVersion);
  if (!version.ok) return version;
  const errors = validate({ $ref: `#/definitions/${name}`, definitions: ADLC_DEFINITIONS }, doc);
  if (errors.length)
    return refuse(
      errors.map((e) => rejection("invalid-shape", e.path, `${e.message} (found ${e.found})`)),
    );
  return accept(doc as ContractDocuments[K]);
}
