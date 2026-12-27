// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 7, "Integration"): the host tells which
// commit and artifact an item stands for now, for example after a merge. Evidence from before is then
// stale by the rules of #61; nothing moves.
import type { AttemptIdentity, CommitId, Digest } from "../common/adlc/types.ts";
import { recordSubject } from "../interface/evidence-state.ts";
import type { IntegratedOptions } from "./options.ts";
import type { HostPorts } from "./ports.ts";
import { readRecord, type Answer } from "./record.ts";
import { updateState } from "./update.ts";

type WorkerActor = Pick<AttemptIdentity, "actor" | "role">;

/** The same record again writes nothing, and who delivered it stays. */
export function recordArtifact<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  input: {
    item: string;
    commit: CommitId;
    artifactDigest: Digest;
    stage: "delivered" | "integrated";
    hostId: string;
    /** who delivered or integrated it */
    by: WorkerActor;
  },
): Promise<Answer<undefined>> {
  return updateState(ports.store, (state) => {
    const read = readRecord(state);
    if (!read.ok) return { answer: read };
    const next = recordSubject(state, input, options.trustedHosts, ports.clock.now());
    if (!next.ok) return { answer: { ok: false, refusals: next.rejections } };
    return {
      ...(next.value === state ? {} : { state: next.value }),
      answer: { ok: true, value: undefined },
    };
  });
}
