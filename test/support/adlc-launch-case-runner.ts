// Runs one case of test/fixtures/adlc/launch-cases.json: `planLaunch` and the rules of the grants of a
// run, step by step on a kanban board. Apart from adlc-case-runner.ts because crabpot refuses a module
// that this one needs (see scripts/adlc-parity/run.mjs). Pure: no node: or test import.
import type { AuthorizationRequest } from "../../src/common/adlc/types.ts";
import { editItem } from "../../src/core/items/record.ts";
import { authorizationsOf } from "../../src/interface/authorization-current.ts";
import { decideAnswer } from "../../src/integration/answer.ts";
import { requestCancel, revokeGrant } from "../../src/integration/cancel.ts";
import { decideEffect, requestEffect } from "../../src/integration/effect.ts";
import { planLaunch } from "../../src/integration/launch.ts";
import type { CapabilityFacts } from "../../src/integration/ports.ts";
import { readRecord, type Attempt, type Refusal } from "../../src/integration/record.ts";
import { caseBoard, caseDigest, caseView, instant, SRM } from "./adlc-flow-view.ts";
import {
  caseFacts,
  caseOptions,
  casePorts,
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
  const attempt = attemptOf(host);
  const attemptId = attempt?.ref.attemptId ?? "none";
  if (step.op === "ask") {
    const ask = { attemptId, ...PUSH, by: "host" };
    const answer = await requestEffect(casePorts(host), options, ask);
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
  const answer = await revokeGrant(casePorts(host), options, grantId, ask);
  return answer.ok ? said({ started: answer.value.started }) : refusedBy(answer.refusals);
}

/** All steps run; `ok` and `codes` are those of the last one. */
export async function runCase(c: LaunchCase) {
  const host: CaseHost = {
    state: caseBoard(c.setup.items ?? ["T-1"]),
    writes: 0,
    seconds: 0,
    facts: caseFacts(),
    cancels: [],
  };
  let setup = c.setup;
  const steps: unknown[] = [];
  let last: Refusal[] = [];
  for (let n = 0; n < c.steps.length; n++) {
    const step = c.steps[n]!;
    host.seconds = step.at;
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
