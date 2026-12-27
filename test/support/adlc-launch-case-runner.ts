// Runs one case of test/fixtures/adlc/launch-cases.json: `planLaunch` and the rules of the grants of a
// run, step by step on a kanban board. It calls the decisions, not the
// calls of the host around them: those need timers, which crabpot refuses. Pure: no node: or test import.
import type { AuthorizationRequest } from "../../src/common/adlc/types.ts";
import { clearBlocker, raiseBlocker } from "../../src/core/items/blockers.ts";
import { moveItem } from "../../src/core/items/move.ts";
import { editItem } from "../../src/core/items/record.ts";
import { authorizationsOf } from "../../src/interface/authorization-current.ts";
import { decideAnswer } from "../../src/integration/answer.ts";
import { decideRevoke, requestCancel } from "../../src/integration/cancel-rules.ts";
import { decideEffect, decideRequest } from "../../src/integration/effect-rules.ts";
import { planLaunch } from "../../src/integration/launch.ts";
import type { CapabilityFacts } from "../../src/integration/ports.ts";
import { readRecord, type Attempt, type Refusal } from "../../src/integration/record.ts";
import { caseBoard, caseDigest, caseView, instant, SRM } from "./adlc-flow-view.ts";
import {
  caseFacts,
  caseOptions,
  PUSH,
  type CaseHost,
  type LaunchSetup,
} from "./adlc-launch-ports.ts";

export type LaunchStep = {
  at: number;
  /** what the host says of itself from this step on */
  facts?: Partial<CapabilityFacts>;
  /** the operator's `advisory` from this step on */
  advisory?: boolean;
} & (
  | { op: "plan"; places?: number; capacity?: number; now?: string }
  | { op: "answer"; decision: "approve" | "reject"; by?: string; note?: string }
  | { op: "edit"; acceptance: string[] }
  /** T-1 gets a blocker; "stays": it keeps its status, as when an older runtime dispatched it so */
  | { op: "block"; stays?: boolean }
  /** a person moves T-1 back to its queue */
  | { op: "move" }
  /** the blocker of T-1 is cleared */
  | { op: "clear" }
  | { op: "ask" }
  | { op: "effect"; key: string; fence?: number }
  /** of the first grant of this action */
  | { op: "revoke"; action: string; by?: string; reason?: string; grantId?: string }
  | { op: "cancel"; by?: string; reason: string }
);
export interface LaunchCase {
  name: string;
  check: "plan-launch" | "grant-effect" | "grant-expiry" | "grant-revoke";
  why: string;
  setup: LaunchSetup;
  steps: LaunchStep[];
  expect: { ok: boolean; codes?: string[]; totals?: unknown };
}

interface Done {
  answer: unknown;
  refusals: Refusal[];
}
const refusedBy = (refusals: Refusal[]): Done => ({
  answer: refusals.map((r) => `${r.code} ${r.path}`),
  refusals,
});
const said = (answer: unknown): Done => ({ answer, refusals: [] });
const codes = (list: { refusals: Refusal[] }[]) =>
  list.map((x) => x.refusals.map((r) => `${r.code} ${r.path}`));

function attemptOf(host: CaseHost): Attempt | undefined {
  const read = readRecord(host.state);
  const all = read.ok && read.value ? Object.values(read.value.attempts) : [];
  return all[all.length - 1];
}

function grantOf(host: CaseHost, action: string): string {
  const book = authorizationsOf(host.state);
  const found = book.ok ? book.value.find((r) => r.action === action) : undefined;
  return found?.grantId ?? "none";
}

/** A decision: its state is what the store holds after it. */
function keep(host: CaseHost, state: CaseHost["state"] | undefined): void {
  if (state === undefined) return;
  host.state = state;
  host.writes++;
}

function plan(host: CaseHost, setup: LaunchSetup, step: LaunchStep & { op: "plan" }, n: number) {
  let id = 0;
  const decision = planLaunch(host.state, {
    options: caseOptions(setup),
    facts: host.facts,
    holder: "h-1",
    places: step.places ?? 1,
    capacity: step.capacity ?? 8,
    now: step.now ?? instant(step.at),
    newId: (kind) => `${kind}-${n}-${++id}`,
    sha256: caseDigest,
  });
  keep(host, decision.state);
  const { answer } = decision;
  if (!answer.ok) return refusedBy(answer.refusals);
  const { orders, asked, denied, refused } = answer.value;
  return said({
    launched: orders.map((o) => `${o.envelope.identity.itemId} ${o.lane}`),
    asked: asked.map((a) => a.item),
    denied: codes(denied),
    refused: codes(refused),
  });
}

async function act(host: CaseHost, setup: LaunchSetup, step: LaunchStep, n: number): Promise<Done> {
  const options = caseOptions(setup);
  const now = instant(step.at);
  if (step.op === "plan") return plan(host, setup, step, n);
  if (step.op === "answer") {
    const pendingId = host.state.pending[host.state.pending.length - 1]?.id ?? "none";
    const word: Parameters<typeof decideAnswer>[1] = {
      pendingId,
      decision: step.decision,
      by: step.by ?? "human",
      note: step.note ?? "",
    };
    if (step.decision === "approve") word.expiresAt = instant(step.at + 900);
    const decision = decideAnswer(host.state, word, { options, now, sha256: caseDigest });
    keep(host, decision.state);
    return decision.answer.ok ? said("answered") : refusedBy(decision.answer.refusals);
  }
  if (step.op === "edit") {
    const patch = { acceptance: step.acceptance };
    keep(host, editItem(host.state, "T-1", patch, SRM, now));
    return said("edited");
  }
  if (step.op === "block") {
    const before = host.state.items["T-1"]!;
    let state = raiseBlocker(host.state, "T-1", "keep it stopped", "human", SRM, now);
    const { blockers } = state.items["T-1"]!;
    if (step.stays)
      state = { ...host.state, items: { ...host.state.items, "T-1": { ...before, blockers } } };
    keep(host, state);
    return said("blocked");
  }
  if (step.op === "move") {
    keep(host, moveItem(host.state, "T-1", { status: "todo" }, "human", now));
    return said("moved");
  }
  if (step.op === "clear") {
    keep(host, clearBlocker(host.state, "T-1", "T-1-b1", "human", now));
    return said("cleared");
  }
  const attempt = attemptOf(host);
  const attemptId = attempt?.ref.attemptId ?? "none";
  if (step.op === "ask") {
    const ask = { attemptId, ...PUSH, by: "host" };
    const input = { options, now, sha256: caseDigest, facts: host.facts };
    const { state, answer } = decideRequest(host.state, ask, input);
    keep(host, state);
    return answer.ok ? said(`asked ${answer.value.lane}`) : refusedBy(answer.refusals);
  }
  if (step.op === "effect") {
    const request = {
      ...PUSH,
      actor: attempt!.actor,
      attempt: attempt!.ref,
      inputDigest: attempt!.inputDigest,
      profileRevision: attempt!.profileRevision,
    } as AuthorizationRequest;
    const decision = decideEffect(
      host.state,
      {
        grantId: grantOf(host, PUSH.action),
        request,
        effectKey: step.key,
        fence: step.fence ?? attempt!.lease?.token ?? 0,
      },
      { options, now, sha256: caseDigest, facts: host.facts },
    );
    keep(host, decision.state);
    const { answer } = decision;
    return answer.ok ? said(`permit ${answer.value.lane}`) : refusedBy(answer.refusals);
  }
  if (step.op === "cancel") {
    const ask = { by: step.by ?? "human", reason: step.reason };
    const decision = requestCancel(host.state, attemptId, ask, now);
    keep(host, decision.state);
    return decision.answer.ok ? said("cancel asked") : refusedBy(decision.answer.refusals);
  }
  if (step.op !== "revoke") throw new Error("unknown launch op in case");
  const grantId = step.grantId ?? grantOf(host, step.action);
  const ask = { by: step.by ?? "human", reason: step.reason ?? "stop" };
  const { state, answer } = decideRevoke(host.state, grantId, ask, now);
  keep(host, state);
  if (!answer.ok) return refusedBy(answer.refusals);
  const { started, attempt: stopping } = answer.value;
  // what the shell (`revokeGrant`) tells the host after the write
  if (started && stopping?.cancel && stopping.lease) host.cancels.push(stopping.cancel.reason);
  return said({ started });
}

/** All steps run; `ok` and `codes` are those of the last one. */
export async function runCase(c: LaunchCase) {
  const host: CaseHost = {
    state: caseBoard(c.setup.items ?? ["T-1"]),
    writes: 0,
    facts: caseFacts(),
    cancels: [],
  };
  let setup = c.setup;
  const steps: unknown[] = [];
  let last: Refusal[] = [];
  for (let n = 0; n < c.steps.length; n++) {
    const step = c.steps[n]!;
    if (step.facts) host.facts = caseFacts(step.facts);
    if (step.advisory !== undefined) setup = { ...setup, advisory: step.advisory };
    const writes = host.writes;
    const done = await act(host, setup, step, n);
    last = done.refusals;
    steps.push({ answer: done.answer, wrote: host.writes - writes });
  }
  const sorted = [...new Set(last.map((r) => r.code))];
  // no Array#toSorted: the tests run on Node 18
  // oxlint-disable-next-line unicorn/no-array-sort
  sorted.sort();
  const totals = { steps, after: caseView(host.state), cancels: host.cancels };
  return {
    name: c.name,
    check: c.check,
    ok: last.length === 0,
    codes: sorted,
    extra: { totals: JSON.parse(JSON.stringify(totals)) as unknown, state: host.state },
  };
}
