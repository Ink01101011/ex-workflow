// Where the races of ADLC C3 begin, and who takes part (ex-workflow #62, docs/adlc/specs/C3-spec.md section 11).
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { addItem, editItem } from "../../src/core/items/record.ts";
import { init } from "../../src/core/methodology.ts";
import type { Methodology } from "../../src/core/types.ts";
import { cancelAttempt, revokeGrant } from "../../src/integration/cancel.ts";
import {
  authorizeEffect,
  requestEffect,
  type EffectRequest,
} from "../../src/integration/effect.ts";
import type { IntegratedOptions } from "../../src/integration/options.ts";
import type { StateStorePort } from "../../src/integration/ports.ts";
import { readRecord, type Answer, type Attempt } from "../../src/integration/record.ts";
import { runIntegrated } from "../../src/integration/run.ts";
import { kanban } from "../../src/methodologies/kanban/index.ts";
import { scrum } from "../../src/methodologies/scrum/index.ts";
import {
  approve,
  openWorld,
  optionsFor,
  race,
  settle,
  type Actor,
  type Order,
  type Snapshot,
  type State,
  type World,
} from "./adlc-races.ts";

export const T0 = Date.parse("2026-12-27T09:00:00.000Z");
export const at = new Date(T0).toISOString();
/** longer than a lease and the skew */
export const LEASE_OVER = 200_000;
export const SRM = "service-request-manager";
export const push = { action: "git.push", resource: "git:o/r#main" };
export const stop = { by: "human", reason: "stop" };
export const board = kanban() as unknown as Methodology<unknown, string>;

export const value = <T>(r: Answer<T>): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.refusals));
  return r.value;
};
export const said = (r: Answer<unknown>) =>
  r.ok ? "ok" : `${r.refusals[0]!.code} ${r.refusals[0]!.path}`;
export const load = async ({ store }: { store: StateStorePort }): Promise<State> =>
  (await store.load()).state;
export const attempts = (s: State): Attempt[] =>
  Object.values(value(readRecord(s))?.attempts ?? {});
export const chargeOf = (s: State, { ref }: Attempt) =>
  value(readRecord(s))!.ledger.lines[`${ref.runId}/${ref.dispatchId}/${ref.attemptId}`]!.charged;
export const count = (s: State, type: string) => s.events.filter((e) => e.type === type).length;

// ---- where the races begin

export function kanbanState(ids = ["T-1"]): State {
  let s = init({ methodology: board, config: {}, now: at }).state;
  for (const id of ids) s = addItem(s, { id, title: id, acceptance: ["A"] }, SRM, at);
  return board.ceremonies["replenishment"]!(s, { by: SRM, now: at, items: ids }).state;
}
export function sprintState(ids: string[], tokens: number): State {
  const m = scrum();
  const config = {
    sprintBudget: { tokens },
    productGoal: "v1",
    definitionOfDone: [{ kind: "evidence" as const, evidenceKind: "test-output" }],
    fallbackTokensPerWeight: 700,
  };
  let s = init({ methodology: m, config, now: at }).state;
  for (const id of ids)
    s = addItem(s, { id, title: id, weight: 1, acceptance: ["A"] }, "product-owner", at);
  const plan = { by: "scrum-master", now: at, goal: "g", items: ids };
  return m.ceremonies["plan"]!(s, plan).state as State;
}
export const SPRINT: Partial<IntegratedOptions> = {
  methodologyAt: () => scrum() as unknown as Methodology<unknown, string>,
  actorFor: (_item, r) => (r.id === "developer" ? "agent-7" : "agent-9"),
};
export const fresh = (state: State): Snapshot => ({ state, now: T0 + 1000, orders: [] });
export const later = (s: Snapshot, ms = LEASE_OVER): Snapshot => ({ ...s, now: s.now + ms });

export const loop = (
  name: string,
  options: IntegratedOptions,
  over: Partial<Actor> = {},
): Actor => ({
  name,
  run: (ports) => runIntegrated(ports, options),
  ...over,
});
export const keep: Order = {
  pick: (able, current) => (able.includes(current) ? current : able[0]!),
};

/** The worker's run is approved, and nobody has launched it. */
export async function queued(options = optionsFor(true)): Promise<Snapshot> {
  const w = await openWorld(fresh(kanbanState()), { options });
  await race(w, [loop("old", options)], keep);
  const [question] = (await load(w)).pending;
  value(await approve(w, question!.id));
  return w.snapshot();
}
/** Runner `old` has launched, and is gone before (`unsent`) or after the start reached the host. */
export async function running(
  state = kanbanState(),
  options = optionsFor(false),
): Promise<{ sent: Snapshot; unsent: Snapshot }> {
  let unsent: Snapshot | undefined;
  for (let dies = 1; ; dies++) {
    const w = await openWorld(fresh(state), { options, acts: ["hang"] });
    await race(w, [loop("old", options, { dies })], keep);
    const now = await w.snapshot();
    if (w.h.starts.length) return { sent: now, unsent: unsent! };
    unsent = now;
  }
}
/** A run that is alive, with an approved grant for one push. */
export async function permitted(): Promise<{ from: Snapshot; request: EffectRequest }> {
  const options = optionsFor(false);
  const w = await openWorld((await running()).sent, { options, acts: ["hang"] });
  const [{ ref, actor, inputDigest, profileRevision, lease }] = attempts(await load(w)) as [
    Attempt,
  ];
  const ask = { attemptId: ref.attemptId, ...push, by: "host" };
  const { grantId, pending } = value(await requestEffect(w.portsOf("host"), options, ask));
  value(await approve(w, pending));
  const request = { ...push, actor, attempt: ref, inputDigest, profileRevision };
  return {
    from: await w.snapshot(),
    request: { grantId, request, effectKey: "push-1", fence: lease!.token },
  };
}

// ---- who takes part

/** The host asks for a permit, and does the effect only when it has one. */
export const pushes = (request: EffectRequest, over: Partial<Actor> = {}): Actor => ({
  name: "host",
  async run(ports) {
    const answer = await authorizeEffect(ports, optionsFor(false), request);
    if (answer.ok) await ports.effect(request.request.attempt.attemptId, request.effectKey);
    return answer;
  },
  ...over,
});
export const revokes = (grantId: string): Actor => ({
  name: "person",
  run: (ports) => revokeGrant(ports, optionsFor(false), grantId, stop),
});
export const cancels = (attemptId: string): Actor => ({
  name: "person",
  run: (ports) => cancelAttempt(ports, optionsFor(false), attemptId, stop),
});
export const byHand = (make: (s: State, now: string) => State): Actor => ({
  name: "exwf",
  run: (ports) => ports.byHand(make),
});
export const toB = (s: State, now: string) => editItem(s, "T-1", { acceptance: ["B"] }, SRM, now);
export const edits = byHand(toB);

/** Everything holds, also after the job has been brought to its end. */
export async function closed(w: World, status = "done"): Promise<State> {
  assert.deepEqual(await w.check(), []);
  assert.equal((await settle(w)).status, status);
  assert.deepEqual(await w.check(), []);
  return load(w);
}
export const say = (t: TestContext, orders: number) => t.diagnostic(`${orders} different orders`);
export const sorted = (xs: Iterable<string>) => [...new Set(xs)].sort();
