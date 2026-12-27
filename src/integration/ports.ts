// ADLC C3 (ex-workflow #62): what a host gives the integrated runtime (C3-spec section 1).
// Types only, no value. Structural: a host passes any object of this shape. Experimental.
import type {
  AttemptRef,
  CommitId,
  ContractId,
  Digest,
  DispatchEnvelope,
  Timestamp,
} from "../common/adlc/types.ts";
import type { WorkflowState } from "../core/types.ts";

export type Revision = string; // opaque; compared for equality only
export interface Loaded<N extends string = string> {
  state: WorkflowState<N>;
  revision: Revision;
}
export type SaveAnswer = { kind: "saved"; revision: Revision } | { kind: "conflict" };
export interface StateStorePort<N extends string = string> {
  load(): Promise<Loaded<N>>;
  save(state: WorkflowState<N>, expected: Revision): Promise<SaveAnswer>;
}
export interface ClockPort {
  now(): Timestamp;
  /** resolves when the time is over, and at once when the signal is aborted */
  wait(ms: number, signal?: AbortSignal): Promise<void>;
}
export interface IdPort {
  next(kind: "run" | "dispatch" | "attempt" | "holder"): ContractId;
}
export interface DigestPort {
  sha256(text: string): Digest;
}

export interface StartOrder {
  envelope: DispatchEnvelope;
  /** `envelope.reservation.key`: the idempotency key */
  key: string;
  fence: number;
  /** the model the run is asked to use */
  model: string;
  lane: "enforced" | "advisory";
  /** `CapabilityFacts.tableId` when the launch was decided; a host with another one refuses (`fenced`) */
  tableId: ContractId;
}
export type StartAnswer =
  | { kind: "started" }
  /** the key is known with the same input digest; nothing new was started */
  | { kind: "exists" }
  /** not started, and sealed: it never will be */
  | {
      kind: "refused";
      why: "busy" | "fenced" | "unsupported" | "denied" | "key-conflict";
      message: string;
    };
export type RunStatus =
  | { kind: "running" }
  | { kind: "finished" }
  /** this table never saw the key; a start may still be on its way. Lost, and known to be: `unknown` */
  | { kind: "absent" }
  | { kind: "fenced" }
  | { kind: "unknown"; message: string };
export type CancelAnswer =
  /** sealed: a later start with this key is refused */
  | { kind: "never-started" }
  | { kind: "stopping" }
  | { kind: "finished" }
  | { kind: "fenced" }
  | { kind: "unknown"; message: string };
export interface RunnerPort {
  capacity(): Promise<number>;
  start(order: StartOrder): Promise<StartAnswer>;
  status(ref: AttemptRef, fence: number): Promise<RunStatus>;
  cancel(ref: AttemptRef, fence: number, reason: string): Promise<CancelAnswer>;
}

export interface Receipt {
  /** an ExecutionReport as untrusted JSON */
  report: unknown;
  /** what the host itself found when the run ended (D11) */
  artifact?: { hostId: string; commit: CommitId; artifactDigest: Digest };
  /** repository paths the evidence depends on; missing means every path (C5 D38) */
  scope?: string[];
  /** what became of each permitted effect, by its key; one that is missing is unknown */
  effects?: Record<string, "done" | "failed" | "unknown">;
}
export type ReceiptAnswer =
  | { kind: "none" }
  | { kind: "receipt"; receipt: Receipt }
  | { kind: "lost"; message: string };
export interface ReceiptPort {
  /** ended attempts of the run whose receipt was not acknowledged */
  pending(runId: ContractId): Promise<AttemptRef[]>;
  read(ref: AttemptRef): Promise<ReceiptAnswer>;
  acknowledge(ref: AttemptRef, receipt: Digest): Promise<void>;
}

export type Enforcement = "enforced" | "advisory" | "unsupported";
export interface CapabilityFacts {
  hostId: string;
  /** made once together with the host's table of keys, kept with it, and never used again */
  tableId: ContractId;
  kind: "real" | "fake";
  contractVersions: number[];
  idempotentStart: boolean;
  /** refuses a call that carries a lower fence than one it has seen for the attempt */
  fencing: boolean;
  /** `cancel` of an absent attempt seals it */
  seals: boolean;
  durableReceipts: boolean;
  /** every path to a privileged effect asks `authorizeEffect` first */
  grants: Enforcement;
  /** worker and reviewer run in separate, confined workspaces */
  isolation: Enforcement;
  usage: "actual" | "estimated" | "none";
}
export interface HostPorts<N extends string = string> {
  store: StateStorePort<N>;
  clock: ClockPort;
  ids: IdPort;
  digest: DigestPort;
  runner: RunnerPort;
  receipts: ReceiptPort;
  facts(): Promise<CapabilityFacts>;
}
