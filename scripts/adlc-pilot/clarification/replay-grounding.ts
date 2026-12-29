// Context grounding (#36) in the replay: the unit may start only with a snapshot that cites a
// file for what it is given. The engine reads no file; the paths and hashes are the host's word.

import { readFileSync } from "node:fs";
import type { ContextAssumption, Methodology, WorkflowState } from "../../../src/core/types.ts";
import { recordContextSnapshot } from "../../../src/policies/index.ts";
import { digestText } from "../kit/digest.ts";

const ROOT = new URL("../../../", import.meta.url);

/** `claim` with the committed file that holds its text. */
export function sourced(claim: string, path: string): ContextAssumption {
  const hash = digestText(readFileSync(new URL(path, ROOT), "utf8"));
  return { claim, required: true, source: { path, hash } };
}

export const casePath = (id: string): string => `scripts/adlc-pilot/clarification/cases/${id}.json`;

/** A person, who did no work on the unit, records what was checked before a dispatch. */
export function ground<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  item: string,
  assumptions: ContextAssumption[],
  now: string,
): WorkflowState<N> {
  const ref = `replay/${item}`;
  const input = { item, revision: "f4d3776", assumptions, ref, by: "human", now };
  return recordContextSnapshot(state, methodology, input).state;
}
