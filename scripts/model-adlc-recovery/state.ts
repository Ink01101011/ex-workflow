// The stored state of the model: what `.workflow/state.json` and `state.ext.integrated` hold, cut
// down to what the recovery protocol reads, and the few engine moves it uses. No product code.

export type Outcome =
  | "accepted"
  | "not-accepted"
  | "unknown"
  | "cancelled"
  | "never-started"
  | "denied"
  | "verified"
  | "left";
export interface Item {
  status: "todo" | "in_progress" | "awaiting_human" | "blocked" | "done";
  /** version of the acceptance text; an edit raises it */
  spec: number;
  stage: number;
  /** the attempt whose run the item is in, "" when none */
  current: string;
  /** spec version the evidence speaks about */
  evidence: number;
}
export interface Lease {
  holder: string;
  token: number;
  until: number;
  /** how long it was made for; a record of an older release has none */
  length?: number;
}
export interface Attempt {
  id: string;
  item: number;
  /** the iteration that carries it */
  iteration: number;
  purpose: "work" | "verify";
  spec: number;
  state: "issued" | "running" | "ended";
  outcome: Outcome | undefined;
  launched: boolean;
  deadline: number;
  lease: Lease | undefined;
  cancel: boolean;
  cancelAt: number;
  /** by effect key; "open" until the receipt says what became of it */
  effects: Record<string, "open" | "done" | "failed" | "unknown">;
  receipt: string;
  late: string;
  sealed: boolean;
  /** token of the last try to seal it after its end */
  sealToken: number;
  /** the host's table of keys at the launch */
  tableId: string;
  /** its question, and whether that is settled */
  pending: string;
  settled: boolean;
  startGrant: string;
}
export interface Grant {
  id: string;
  attempt: string;
  item: number;
  /** effect key, "" for a start grant */
  key: string;
  spec: number;
  state: "asked" | "approved" | "used" | "expired" | "revoked" | "closed";
  pending: string;
  expires: number;
}
export interface Pending {
  id: string;
  kind: "question" | "grant" | "gate";
  item: number;
  /** attempt or grant it is about */
  about: string;
}
export interface State {
  items: Item[];
  attempts: Attempt[];
  grants: Grant[];
  pendings: Pending[];
  decided: Record<string, { decision: "approve" | "reject"; by: "human" | "role" }>;
  lines: { attempt: string; iteration: number; tokens: number; estimate: boolean }[];
  iterations: { spent: number; turns: number }[];
  ledger: Record<string, "held" | "spent" | "released">;
  fence: number;
}
/** What does not change during a schedule. */
export interface Job {
  budget: number;
  maxParallel: number;
  /** a start grant is of use `attempt`: it has to stay good while the run uses it */
  reuse: boolean;
  items: {
    tokens: number;
    gate: boolean;
    startGrant: boolean;
    effects: number;
    /** effect grants are asked for together with the dispatch */
    early: boolean;
  }[];
}

export function cloneState(s: State): State {
  return {
    items: s.items.map((x) => ({ ...x })),
    attempts: s.attempts.map((x) => ({ ...x })),
    grants: s.grants.map((x) => ({ ...x })),
    pendings: s.pendings.slice(),
    decided: { ...s.decided },
    lines: s.lines.map((x) => ({ ...x })),
    iterations: s.iterations.map((x) => ({ ...x })),
    ledger: { ...s.ledger },
    fence: s.fence,
  };
}

/** Runs that another hand started, as `exwf next` does: no attempt has such an id. */
export const HAND = "hand";
export const byHand = (item: Item): boolean =>
  item.status === "in_progress" && item.current.startsWith(HAND);

export const attemptOf = (s: State, id: string) => s.attempts.find((a) => a.id === id);

/** The engine's answer to a decision, without any check of trusted evidence. */
export function decidePlain(
  s: State,
  pending: Pending,
  decision: "approve" | "reject",
  by: "human" | "role",
): void {
  s.pendings = s.pendings.filter((p) => p.id !== pending.id);
  s.decided[pending.id] = { decision, by };
  const item = s.items[pending.item]!;
  if (pending.kind === "grant" || item.status !== "awaiting_human") return;
  item.status = pending.kind === "gate" && decision === "approve" ? "done" : "todo";
}

/** The engine's `complete()`: ends the run of the item. The charge is made by the caller. */
export function completeRun(
  s: State,
  job: Job,
  a: Attempt,
  verdict: "pass" | "rework" | "partial",
  newId: (kind: string) => string,
): void {
  const item = s.items[a.item]!;
  item.current = "";
  item.status = "todo";
  if (verdict !== "pass") return;
  item.evidence = a.spec;
  if (job.items[a.item]!.gate) {
    item.status = "awaiting_human";
    s.pendings.push({ id: newId("q"), kind: "gate", item: a.item, about: a.id });
  } else if (item.stage === 0) item.stage = 1;
  else item.status = "done";
}
