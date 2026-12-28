import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Checked, Digest } from "../common/adlc/types.ts";
import { deepFreeze } from "../common/deep-freeze.ts";
import { instructionLine, PROMOTION_KINDS, type Candidate } from "../common/profiles/candidate.ts";
import { sinceOf } from "../common/profiles/rollback.ts";
import { loosened } from "../common/profiles/loosened.ts";
import { presentOf, PROMOTION_KEY, type Act } from "../common/profiles/promotion.ts";
import type { Practice, Profile } from "../common/profiles/types.ts";
import { dropItem } from "../core/items/drop.ts";
import { releaseItem } from "../core/items/release.ts";
import type { WorkflowState } from "../core/types.ts";
import { drive } from "../methodologies/drive/index.ts";
import { methodologyFactory } from "../registry.ts";
import type { ProfileBinding } from "./profile-binding.ts";
import { promotionBook } from "./profile-candidate.ts";
import { PROFILES_KEY, planOf, planProblems } from "./profile-plan.ts";
import {
  activateCandidate,
  bindingFor,
  removeVersion,
  rollBack,
  withdrawVersion,
  type RollbackInput,
} from "./profile-versions.ts";
import { withProfiles } from "./profiles.ts";
import { candidateOf, nextOf, PromotionRun } from "./profile-promotion.fixtures.ts";
import { bindingOf, BUG as BUG_ITEM, HARNESS, must, NOW, Run, site } from "./profiles.fixtures.ts";

type State = WorkflowState<any>;
const { FLOWS, flowOf, example } = site(methodologyFactory, drive, readFileSync);
const sha = (text: string): Digest => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const OTHER: Digest = `sha256:${"9".repeat(64)}`;
const kanban = flowOf("kanban");
const BUG = example("bug-fix");
const LINE: Practice = { kind: "constraint", text: "Say what broke." };
/** Version 2 asks one line more, version 3 has it no more. */
const V2 = nextOf(BUG, [LINE]);
const V3 = nextOf(BUG, [], 2);
const ROW = "constraint:Say what broke.";

const refusals = (r: Checked<unknown>): string[] =>
  r.ok ? [] : r.rejections.map((x) => `${x.code} ${x.path}`);
const present = (s: State, id = "bug-fix") => presentOf(must(promotionBook(s)), id)?.ref;
const acts = (s: State): Act[] => must(promotionBook(s)).acts;
const kinds = (s: State): string[] => acts(s).map((a) => a.act);

/** When the present version became active; 0 when there is none, or no book. */
const since = (s: State, id = "bug-fix"): number => {
  const book = promotionBook(s);
  return (book.ok && presentOf(book.value, id)?.since) || 0;
};

/** A job with its host: the state and the copy of the binding that the host stored. */
class Site {
  r: PromotionRun;
  binding: ProfileBinding;
  private n = 1;
  constructor(flow = kanban, binding = bindingOf(flow)) {
    this.binding = binding;
    this.r = new PromotionRun(flow, sha).baseline(binding);
  }
  get s(): State {
    return this.r.s;
  }
  set s(state: State) {
    this.r.s = deepFreeze(state);
  }
  /** The next candidate, on an item of its own, up to the approval. */
  approved(candidate: Candidate, rows: string[] = []): PromotionRun {
    if (this.n > 1) this.r = this.r.twin(`T-${this.n}`, this.n * 100);
    this.n++;
    return this.r.toPass(candidate).approve({ rows });
  }
  try(item = this.r.id, binding = this.binding, own = this.r.site) {
    return activateCandidate(this.s, { item, binding }, own, NOW);
  }
  store(): this {
    this.binding = must(bindingFor(this.s, this.binding)).binding;
    return this;
  }
  activate(item?: string): this {
    this.s = must(this.try(item)).state;
    return this.store();
  }
  with(profile: Profile, rows: string[] = [], over: Partial<Candidate> = {}): this {
    this.approved(candidateOf(profile, over), rows);
    return this.activate();
  }
  back(over: Partial<RollbackInput> = {}, users: State[] = []) {
    return rollBack(this.s, this.input(over), users, NOW);
  }
  input(over: Partial<RollbackInput> = {}): RollbackInput {
    return {
      id: "bug-fix",
      from: "bug-fix@2",
      since: since(this.s, over.id),
      to: "bug-fix@1",
      by: "kk",
      reason: "it was wrong",
      rows: [ROW],
      withdraw: false,
      ...over,
    };
  }
  rolled(over: Partial<RollbackInput> = {}): this {
    this.s = must(this.back(over)).state;
    return this.store();
  }
}
/** An ordinary job of the site with one bug and its plan. */
const job = (binding: ProfileBinding) => new Run(kanban, { binding, item: BUG_ITEM }).plan();
const refOfPlan = (s: State) => must(planOf(s, "T-1"))!.plan.profiles;

for (const flow of FLOWS)
  test(`PE1, PE9: ${flow.name}: an approved candidate becomes active, and a second time nothing changes`, () => {
    const at = new Site(flow);
    const { r } = at;
    at.approved(candidateOf(V2));
    const before = r.s;
    const done = must(at.try());
    assert.equal(done.added, true);
    assert.equal(done.state.events.length, before.events.length + 1);
    const act = acts(done.state).at(-1)!;
    const approval = must(promotionBook(before)).approvals[r.id]![0]!;
    assert.deepEqual(act, {
      act: "activate",
      id: "bug-fix",
      from: "bug-fix@1",
      to: "bug-fix@2",
      item: r.id,
      approval: approval.seq,
      version: { profile: V2, checks: {}, instructions: [], digest: sha(r.text), author: "eve" },
      seq: done.state.events.at(-1)!.seq,
      at: NOW,
    });
    const { type, by, payload } = done.state.events.at(-1)!;
    assert.deepEqual([type, by, payload], ["promotion.activate", "system", act]);
    at.s = done.state;
    assert.deepEqual(must(at.try()), { state: at.s, added: false });
    assert.equal(must(at.try()).state, at.s);
    const { binding, revision } = must(bindingFor(at.s, at.binding));
    assert.equal(revision, act.seq);
    assert.ok(binding.active.includes("bug-fix@2") && !binding.active.includes("bug-fix@1"));
    assert.equal(binding.profiles.length, at.binding.profiles.length + 1);
    assert.deepEqual(binding.gates, at.binding.gates);
  });

test("PE2: a looser version is active, with the name, the reason and the rows in book and log", () => {
  const at = new Site().with(V2).with(V3, [ROW]);
  assert.equal(present(at.s), "bug-fix@3");
  const [approval] = must(promotionBook(at.s)).approvals["T-2"]!;
  assert.deepEqual([approval!.by, approval!.reason, approval!.rows], ["kk", "it is better", [ROW]]);
  assert.deepEqual(at.r.events("candidate.approved").at(-1), { item: "T-2", ...approval });
});

test("PE3: a new check and a new instruction come in one version, and the plan has both", () => {
  const ref = { id: "how", version: 1, digest: OTHER };
  const next = nextOf(BUG, [
    { kind: "check", evidence: "fuzz-run" },
    { kind: "constraint", text: instructionLine(ref) },
  ]);
  const at = new Site().with(next, [], { checks: { "fuzz-run": [OTHER] }, instructions: [ref] });
  assert.deepEqual(at.binding.harness["fuzz-run"], [OTHER]);
  const { plan } = must(planOf(job(at.binding).s, "T-1"))!;
  assert.ok(plan.requirements.some((r) => r.key === "check:fuzz-run"));
  assert.ok(plan.guidance.some((g) => g.text === instructionLine(ref)));
});

test("PE4: an item keeps the version it was planned with, and a new item has the new one", () => {
  const at = new Site();
  const old = job(at.binding);
  at.with(nextOf(BUG, [{ kind: "check", evidence: "fuzz-run" }]), [], {
    checks: { "fuzz-run": [OTHER] },
  });
  assert.deepEqual(planProblems(old.s, old.item, at.binding), []);
  assert.deepEqual(refOfPlan(old.s), ["bug-fix@1"]);
  assert.ok(!must(planOf(old.s, "T-1"))!.plan.requirements.some((r) => r.key === "check:fuzz-run"));
  assert.deepEqual(refOfPlan(job(at.binding).s), ["bug-fix@2"]);
  // it ends on the checks of version 1, under the binding that has version 2
  old.m = withProfiles(kanban.plain(), at.binding);
  old.toGate().proof("low", ["test-run", "regression-test"]).finish();
  assert.equal(old.item.status, "done");
});

test("PE5: after a rollback to 1 a candidate 3 on the base 1 is active, and the record of 2 is the same", () => {
  const at = new Site().with(V2);
  const two = acts(at.s)[1];
  at.rolled();
  assert.deepEqual(kinds(at.s), ["baseline", "activate", "rollback"]);
  assert.equal(present(at.s), "bug-fix@1");
  at.with(V3);
  assert.equal(must(promotionBook(at.s)).candidates["T-2"]![0]!.base!.ref, "bug-fix@1");
  assert.equal(present(at.s), "bug-fix@3");
  assert.deepEqual(acts(at.s)[1], two);
});

test("NE32: the author does not bring back guidance that another version took away", () => {
  const at = new Site().with(V2).with(V3, [ROW]);
  const back: Partial<RollbackInput> = { from: "bug-fix@3", to: "bug-fix@2", rows: [] };
  const refused = at.back({ ...back, by: "eve" });
  assert.deepEqual(refusals(refused), ["grant-denied /by"]);
  assert.match(JSON.stringify(refused), /brings guidance/);
  assert.equal(present(at.rolled({ ...back, by: "ann" }).s), "bug-fix@2");
});

test("PE6: the author may go back to a version that only adds guardrails", () => {
  const check = { kind: "check" as const, evidence: "package-check" };
  const at = new Site().with(nextOf(BUG, [check])).with(V3, ["check:package-check"]);
  const back = { from: "bug-fix@3", to: "bug-fix@2", rows: [], by: "eve" };
  assert.equal(present(at.rolled(back).s), "bug-fix@2");
});

test("PE6: advice that goes away is no new guidance, and advice that comes back is", () => {
  const advice: Practice = { kind: "advice", text: "Read the log first." };
  const at = new Site().with(nextOf(BUG)).with(nextOf(BUG, [advice], 2));
  at.rolled({ from: "bug-fix@3", to: "bug-fix@2", rows: [], by: "eve" });
  const other = new Site().with(nextOf(BUG, [advice])).with(nextOf(BUG, [], 2));
  const back: Partial<RollbackInput> = { from: "bug-fix@3", to: "bug-fix@2", rows: [] };
  assert.deepEqual(refusals(other.back({ ...back, by: "eve" })), ["grant-denied /by"]);
});

test("PE6: another person may go forward to a version that was rolled back, its author may not", () => {
  // version 2 only adds guidance, so no row gets looser on the way back to it
  const at = new Site().with(V2).rolled();
  const forward = { from: "bug-fix@1", to: "bug-fix@2", rows: [] };
  assert.deepEqual(refusals(at.back({ ...forward, by: "eve" })), ["grant-denied /by"]);
  assert.equal(present(at.rolled({ ...forward, by: "ann" }).s), "bug-fix@2");
  // left by an activation, it was not taken back by anybody: but it was once before
  at.with(V3, [ROW]);
  const down = { from: "bug-fix@3", to: "bug-fix@2", rows: [] };
  assert.deepEqual(refusals(at.back({ ...down, by: "eve" })), ["grant-denied /by"]);
  assert.deepEqual(refusals(at.back(down)), []);
});

test("NE32: a rollback that is sent again after the version came back writes no second act", () => {
  const at = new Site().with(V2);
  const was = since(at.s);
  at.rolled();
  at.rolled({ from: "bug-fix@1", to: "bug-fix@2", rows: [], by: "ann" });
  const again = must(at.back({ since: was }));
  assert.deepEqual([again.added, again.state === at.s], [false, true]);
  // the words of another call, which saw the version of before
  assert.deepEqual(refusals(at.back({ since: was, reason: "late" })), ["stale-evidence /from"]);
  assert.deepEqual(refusals(at.back({ since: was + 1 })), ["stale-evidence /from"]);
  for (const bad of [undefined, String(was), 1.5])
    assert.match(refusals(at.back({ since: bad as never })).join(), /^invalid-shape \/since$/);
  // with the present position it is a new decision
  assert.equal(must(at.back()).added, true);
  assert.deepEqual(kinds(at.s), ["baseline", "activate", "rollback", "rollback"]);
});

test("PE7: a version can be withdrawn while an item uses it: it is listed, and the item can end", () => {
  const at = new Site().with(V2);
  const users = [job(bindingOf(kanban)), job(at.binding)];
  at.rolled();
  const word = { ref: "bug-fix@2", by: "kk", reason: "a hole" };
  const states = users.map((u) => u.s);
  const done = must(withdrawVersion(at.s, word, states, NOW));
  assert.deepEqual(done.items, [{ job: 1, item: "T-1" }]);
  assert.equal(done.added, true);
  at.s = done.state;
  at.store();
  const [, user] = users;
  user!.m = withProfiles(kanban.plain(), at.binding);
  user!.toGate().proof("low", ["test-run", "regression-test"]).finish();
  assert.equal(user!.item.status, "done");
  const again = must(withdrawVersion(at.s, word, states, NOW));
  assert.equal(again.state, at.s);
  assert.deepEqual([again.added, again.items], [false, done.items]);
  // withdrawn by another person, for another reason: it is done, and the items are what matters
  const other = must(withdrawVersion(at.s, { ...word, by: "ann", reason: "b" }, states, NOW));
  assert.deepEqual([other.added, other.items, other.state === at.s], [false, done.items, true]);
  assert.deepEqual(refusals(withdrawVersion(at.s, { ...word, by: "human" }, states, NOW)), [
    "grant-denied /by",
  ]);
});

test("PE7: a rollback lists the open items of the version it leaves, and again when it is repeated", () => {
  const at = new Site().with(V2);
  const users = [job(bindingOf(kanban)).s, job(at.binding).s];
  const was = since(at.s);
  for (const withdraw of [true, false]) {
    const done = must(at.back({ withdraw }, users));
    assert.deepEqual([done.items, done.unread], [[{ job: 1, item: "T-1" }], []]);
  }
  at.rolled({ withdraw: true });
  const again = must(at.back({ withdraw: true, since: was }, users));
  assert.deepEqual([again.added, again.items], [false, [{ job: 1, item: "T-1" }]]);
  const word = { ref: "bug-fix@2", by: "kk", reason: "a hole" };
  const third = must(withdrawVersion(at.s, word, users, NOW));
  assert.deepEqual([third.added, third.items], [false, again.items]);
});

test("PE7: a withdrawal and a rollback are written when a job cannot be read, and name it", () => {
  const at = new Site().with(V2);
  const good = job(at.binding).s;
  const plans = { ...good, ext: { [PROFILES_KEY]: { version: 7 } } } as State;
  const items = { ...good, items: { "T-1": null } } as unknown as State;
  const cases: [unknown, string[], unknown[]][] = [
    [undefined, ["/users"], []],
    [[{ ...good, items: "" }], ["/users/0"], []],
    [[null, good, plans, items], ["/users/0", "/users/2", "/users/3"], [{ job: 1, item: "T-1" }]],
  ];
  for (const [users, paths, open] of cases) {
    const left = must(rollBack(at.s, at.input(), users as State[], NOW));
    const word = { ref: "bug-fix@2", by: "kk", reason: "a hole" };
    const marked = must(withdrawVersion(left.state, word, users as State[], NOW));
    for (const done of [left, marked]) {
      assert.equal(done.added, true);
      assert.deepEqual(
        done.unread.map((r) => r.path),
        paths,
      );
      assert.deepEqual(done.items, open);
    }
    assert.ok(!removeVersion(left.state, word, users as State[], NOW).ok);
  }
});

test("PE9: a rollback and a removal called twice give the same state", () => {
  const at = new Site().with(V2).rolled({ withdraw: true });
  const first = acts(at.s)[1]!.seq;
  const again = must(at.back({ withdraw: true, since: first }));
  assert.equal(again.state, at.s);
  assert.equal(again.added, false);
  const word = { ref: "bug-fix@2", by: "kk", reason: "a hole" };
  at.s = must(removeVersion(at.s, word, [], NOW)).state;
  assert.equal(must(removeVersion(at.s, word, [], NOW)).state, at.s);
  // the version that went away is not the subject of the last act on the profile
  assert.equal(must(at.back({ withdraw: true, since: first })).state, at.s);
  assert.deepEqual(kinds(at.s), ["baseline", "activate", "rollback", "remove"]);
  assert.ok(!at.store().binding.profiles.some((p) => p.id === "bug-fix" && p.version === 2));
});

test("NE7: another profile became active after the record and asks for the opposite", () => {
  const topic = (value: string): Practice => ({ kind: "choice", topic: "design", value });
  const at = new Site();
  const first = at.approved(candidateOf(nextOf(BUG, [topic("one")])));
  const other = nextOf(example("release"), [topic("alternatives")]);
  const wide: Profile = {
    ...other,
    applies: { ...other.applies, classes: ["release", "bug-fix"] },
  };
  at.approved(candidateOf(wide));
  at.activate("T-2");
  assert.deepEqual(refusals(at.try(first.id)), ["invalid-shape /candidate/profile"]);
});

test("NE3, NE4: another version brought the check on another harness, or took it away", () => {
  const fuzz: Practice = { kind: "check", evidence: "fuzz-run" };
  const release = nextOf(example("release"), [fuzz]);
  const at = new Site();
  at.approved(candidateOf(nextOf(BUG, [fuzz]), { checks: { "fuzz-run": [HARNESS] } }));
  at.approved(candidateOf(release, { checks: { "fuzz-run": [OTHER] } }));
  at.activate("T-1");
  assert.deepEqual(refusals(at.try("T-2")), ["stale-evidence /candidate/checks"]);

  const lent = new Site().with(nextOf(BUG, [fuzz]), [], { checks: { "fuzz-run": [HARNESS] } });
  lent.approved(candidateOf(release));
  lent.rolled({ rows: ["check:fuzz-run"] });
  const word = { ref: "bug-fix@2", by: "kk", reason: "a hole" };
  const kept = lent.s;
  lent.s = must(removeVersion(kept, word, [], NOW)).state;
  lent.store();
  assert.deepEqual(refusals(lent.try("T-2")), ["stale-evidence /candidate/checks"]);
  // the other way round the version that brought the harness has to stay
  lent.s = kept;
  lent.store().activate("T-2");
  assert.deepEqual(refusals(removeVersion(lent.s, word, [], NOW)), ["unsupported-transition /ref"]);
});

test("NE21: another subject after the approval is refused at the activation", () => {
  const at = new Site();
  at.approved(candidateOf(V2));
  at.r.candidateSubject(OTHER);
  assert.ok(refusals(at.try()).includes("wrong-artifact /subject"));
});

test("NE27: without an approval nothing becomes active", () => {
  const at = new Site();
  assert.deepEqual(refusals(at.try()), ["grant-denied /approval"]);
  at.r.toPass(candidateOf(V2));
  assert.deepEqual(refusals(at.try()), ["grant-denied /approval"]);
  assert.deepEqual(refusals(at.try("__proto__")), ["grant-denied /approval"]);
});

test("NE27: an approval of another pass or of other rows is none", () => {
  for (const [change, expected] of [
    [{ pass: 1 }, ["stale-evidence /approval"]],
    [{ reports: ["other"] }, ["stale-evidence /approval"]],
    [{ rows: ["class:bug-fix"] }, ["grant-denied /rows"]],
  ] as const) {
    const at = new Site();
    at.approved(candidateOf(V2));
    // changed in the book and in the log, so the reader finds no fault
    const s = JSON.parse(JSON.stringify(at.s)) as State;
    const event = s.events.find((e) => e.type === "candidate.approved")!;
    Object.assign(event.payload as object, change);
    Object.assign((s.ext as any)[PROMOTION_KEY].approvals["T-1"][0], change);
    at.s = s;
    assert.deepEqual(refusals(at.try()), expected, JSON.stringify(change));
  }
});

test("NE17: a run sent after the approval for the same text blocks the activation until its end is stored", () => {
  const at = new Site();
  at.approved(candidateOf(V2));
  const second = at.r.twin("T-2", 100).candidate(candidateOf(V2)).toGate().candidateSubject();
  const kinds = [PROMOTION_KINDS.heldOut];
  second.sent(second.worker, "b-1", kinds);
  at.r = second;
  assert.deepEqual(refusals(at.try("T-1")), ["unsupported-transition /dispatches"]);
  const open = at.s;
  second.ended("b-1", "crashed", { kinds });
  assert.deepEqual(refusals(at.try("T-1")), []);
  at.s = open;
  second.ended("b-1", "failed", { kinds, result: "failed" });
  assert.deepEqual(refusals(at.try("T-1")), ["unsupported-transition /evidence"]);
});

test("NE17: a lost run blocks the text on every item, and a higher version is the way that works", () => {
  const at = new Site();
  const candidate = candidateOf(V2);
  const first = at.r.candidate(candidate).toGate().candidateSubject();
  first.sent(first.worker, "b-1", [PROMOTION_KINDS.heldOut]);
  const gone = { item: "T-1", by: "human", reason: "its host is gone" };
  first.s = releaseItem(first.s, first.m, gone, NOW).state;
  first.s = deepFreeze(dropItem(first.s, first.m, gone, NOW).state);
  // the same text on a new item does not help
  const second = first.twin("T-2", 200);
  assert.throws(() => second.toPass(candidate), /b-1" on item "T-1"/);
  const third = second.twin("T-3", 300).toPass(candidateOf(nextOf(BUG, [LINE], 2)));
  at.r = third.approve();
  at.activate();
  assert.equal(present(at.s), "bug-fix@3");
});

test("NE28: the base moved between approval and activation, also when it came back", () => {
  const at = new Site();
  at.approved(candidateOf(V2));
  at.approved(candidateOf(V3));
  at.activate("T-1");
  assert.deepEqual(refusals(at.try("T-2")), ["stale-evidence /base"]);
  at.rolled();
  assert.equal(present(at.s), "bug-fix@1");
  assert.deepEqual(refusals(at.try("T-2")), ["stale-evidence /base"]);
});

test("NE29: after a rollback the old approval does not bring the version back, nor another item", () => {
  const at = new Site().with(V2).rolled();
  const again = must(at.try("T-1"));
  assert.deepEqual([again.added, again.state], [false, at.s]);
  assert.equal(present(again.state), "bug-fix@1");
  at.r = at.r.twin("T-2", 200);
  at.r.toPass(candidateOf(V3));
  assert.deepEqual(refusals(at.try("T-2")), ["grant-denied /approval"]);
});

/** A store with compare-and-swap; a writer loads, decides and saves in steps of its own. */
class Store {
  text: string;
  revision = 0;
  constructor(s: State) {
    this.text = JSON.stringify(s);
  }
  load = () => ({ s: JSON.parse(this.text) as State, revision: this.revision });
  save(s: State, expected: number): boolean {
    if (expected !== this.revision) return false;
    this.text = JSON.stringify(s);
    this.revision++;
    return true;
  }
}
/** Every order of the steps of two writers, each with its steps in order. */
function orders(a: number, b: number): string[] {
  if (a === 0 || b === 0) return ["a".repeat(a) + "b".repeat(b)];
  return [
    ...orders(a - 1, b).map((rest) => `a${rest}`),
    ...orders(a, b - 1).map((rest) => `b${rest}`),
  ];
}
type Decide = (s: State) => Checked<{ state: State; added: boolean }>;
function race(s: State, both: Record<string, Decide>): Record<string, string>[] {
  return orders(2, 2).map((order) => {
    const store = new Store(s);
    const loaded: Record<string, ReturnType<Store["load"]>> = {};
    const said: Record<string, string> = {};
    const decide = (who: string): void => {
      for (;;) {
        const { s: seen, revision } = loaded[who]!;
        const done = both[who]!(seen);
        said[who] = done.ok ? (done.value.added ? "added" : "there") : refusals(done).join();
        if (!done.ok || !done.value.added || store.save(done.value.state, revision)) return;
        loaded[who] = store.load();
      }
    };
    for (const who of order) {
      if (loaded[who]) decide(who);
      else loaded[who] = store.load();
    }
    const { s: end } = store.load();
    return { ...said, end: present(end)!, acts: kinds(end).join() };
  });
}

test("NE30: one item activated by two at once gives one act in each order of the saves", () => {
  const at = new Site();
  at.approved(candidateOf(V2));
  const one: Decide = (s) =>
    activateCandidate(s, { item: "T-1", binding: at.binding }, at.r.site, NOW);
  const all = race(at.s, { a: one, b: one });
  assert.equal(all.length, 6);
  for (const { a, b, acts: list } of all) {
    // the loser finds the act of the other one: no refusal, and nothing to repeat
    assert.deepEqual(new Set([a, b]), new Set(["added", "there"]));
    assert.equal(list, "baseline,activate");
  }
});

test("NE30: two items with one base: the first that is stored wins, the other is stale", () => {
  const at = new Site();
  at.approved(candidateOf(V2));
  at.approved(candidateOf(V3));
  const of = (item: string): Decide => {
    return (s) => activateCandidate(s, { item, binding: at.binding }, at.r.site, NOW);
  };
  const ends = race(at.s, { a: of("T-1"), b: of("T-2") });
  for (const { a, b, end, acts: list } of ends) {
    assert.equal(list, "baseline,activate");
    assert.deepEqual(end === "bug-fix@2" ? [a, b] : [b, a], ["added", "stale-evidence /base"]);
  }
  assert.equal(new Set(ends.map((e) => e.end)).size, 2);
});

test("NE30: a rollback and an activation at once: the other one finds another present version", () => {
  const at = new Site().with(V2);
  at.approved(candidateOf(V3), [ROW]);
  const was = since(at.s);
  const roll: Decide = (s) => {
    const x = new Site();
    x.s = s;
    return x.back({ since: was });
  };
  const go: Decide = (s) =>
    activateCandidate(s, { item: "T-2", binding: at.binding }, at.r.site, NOW);
  const ends = race(at.s, { a: roll, b: go });
  for (const { a, b, end } of ends)
    assert.deepEqual(
      [a, b],
      end === "bug-fix@1" ? ["added", "stale-evidence /base"] : ["stale-evidence /from", "added"],
    );
  assert.equal(new Set(ends.map((e) => e.end)).size, 2);
});

test("NE31: death before or after each write leaves one act and the same binding", () => {
  for (const dies of [
    "before the act",
    "after the act",
    "before the binding",
    "after the binding",
  ]) {
    const at = new Site();
    at.approved(candidateOf(V2));
    const store = new Store(at.s);
    let copy = { binding: at.binding, revision: 0 };
    // a host that starts: the act, then the binding when the one it has is behind
    const host = (stop?: string): void => {
      const { s, revision } = store.load();
      const done = activateCandidate(s, { item: "T-1", binding: copy.binding }, at.r.site, NOW);
      const { state, added } = must(done);
      if (stop === "before the act") return;
      if (added) assert.ok(store.save(state, revision));
      if (stop === "after the act") return;
      const next = must(bindingFor(store.load().s, copy.binding));
      if (stop === "before the binding") return;
      if (next.revision > copy.revision) copy = next;
    };
    host(dies);
    host();
    host();
    assert.deepEqual(kinds(store.load().s), ["baseline", "activate"], dies);
    assert.deepEqual(copy, must(bindingFor(store.load().s, at.binding)), dies);
    assert.ok(copy.binding.active.includes("bug-fix@2"), dies);
  }
});

test("NE32: a rollback to a looser version needs the rows and is not for its author", () => {
  const at = new Site().with(nextOf(BUG)).with(nextOf(V2));
  assert.equal(present(at.s), "bug-fix@3");
  const back = { from: "bug-fix@3", to: "bug-fix@2" };
  const refused = (over: Partial<RollbackInput>) => refusals(at.back({ ...back, ...over }));
  for (const rows of [[], [ROW, "class:bug-fix"], ["class:bug-fix"], [ROW, ROW]])
    assert.deepEqual(refused({ rows }), ["grant-denied /rows"], String(rows));
  assert.deepEqual(refused({ by: "eve" }), ["grant-denied /by"]);
  assert.deepEqual(refused({}), []);
  // nobody knows who wrote the baseline
  assert.deepEqual(refused({ to: "bug-fix@1", by: "eve" }), []);
});

test("NE33: a rollback goes only from the present version to one that was active and is still good", () => {
  const at = new Site().with(V2);
  const refused = (over: Partial<RollbackInput>) => refusals(at.back(over));
  assert.deepEqual(refused({ from: "bug-fix@1", to: "bug-fix@2" }), ["stale-evidence /from"]);
  assert.deepEqual(refused({ id: "nobody" }), ["stale-evidence /from"]);
  assert.deepEqual(refused({ to: "bug-fix@2" }), ["unsupported-transition /to"]);
  assert.deepEqual(refused({ to: "bug-fix@9" }), ["unknown-key /to"]);
  assert.deepEqual(refused({ to: "release@1" }), ["unknown-key /to"]);
  assert.deepEqual(refused({ reason: "" }), ["invalid-shape /reason"]);
  assert.deepEqual(refused({ by: "" }), ["invalid-shape /by"]);
  assert.deepEqual(refused({ by: "human" }), ["grant-denied /by"]);
  assert.deepEqual(refused({ by: at.r.worker.role }), ["grant-denied /by"]);
  assert.deepEqual(refused({ withdraw: "yes" as never }), ["invalid-shape /withdraw"]);
  assert.deepEqual(refused({ rows: "x" as never }), ["invalid-shape /rows"]);
  assert.deepEqual(refused({ more: 1 } as never), ["unknown-key /more"]);
  assert.deepEqual(refusals(rollBack(at.s, null as never, [], NOW)), ["invalid-shape /"]);
  const getter = Object.defineProperty({}, "id", { enumerable: true, get: () => "bug-fix" });
  assert.deepEqual(refusals(rollBack(at.s, getter as never, [], NOW)), ["invalid-shape /id"]);
  const was = since(at.s);
  const input = {
    id: "bug-fix",
    from: "bug-fix@2",
    to: "bug-fix@1",
    by: "kk",
    reason: "r",
    since: was,
  };
  assert.deepEqual(
    refusals(rollBack(at.s, { ...input, rows: [ROW], withdraw: false }, [], "now")),
    ["invalid-shape /now"],
  );

  // approved and never active
  at.approved(candidateOf(V3), [ROW]);
  assert.deepEqual(refusals(at.back({ to: "bug-fix@3", rows: [] })), ["unknown-key /to"]);
  // a version of the baseline that was never active
  const spare = bindingOf(kanban, { profiles: [...kanban.examples, nextOf(BUG, [], 4)] });
  const idle = new Site(kanban, spare).with(nextOf(BUG, [LINE], 5));
  assert.deepEqual(refusals(idle.back({ from: "bug-fix@6", to: "bug-fix@5" })), [
    "unsupported-transition /to",
  ]);
});

test("NE33: a withdrawn or removed version is no target", () => {
  const at = new Site().with(V2).with(V3, [ROW]);
  const word = { ref: "bug-fix@2", by: "kk", reason: "a hole" };
  const back = { from: "bug-fix@3", to: "bug-fix@2", rows: [] };
  const s = at.s;
  at.s = must(withdrawVersion(s, word, [], NOW)).state;
  assert.deepEqual(refusals(at.back(back)), ["unsupported-transition /to"]);
  at.s = must(removeVersion(s, word, [], NOW)).state;
  assert.deepEqual(refusals(at.back(back)), ["unknown-key /to"]);
});

test("NE34: to nothing only when no earlier version is left, with every row and class", () => {
  const at = new Site().with(V2);
  const rows = loosened(V2, { ...V2, applies: { classes: [] }, practices: [] });
  assert.ok(
    rows.includes("class:bug-fix") && rows.includes("check:test-run") && rows.includes(ROW),
  );
  const none = { to: null, rows, withdraw: true };
  assert.deepEqual(refusals(at.back(none)), ["unsupported-transition /to"]);
  const word = { ref: "bug-fix@1", by: "kk", reason: "a hole" };
  at.s = must(withdrawVersion(at.s, word, [], NOW)).state;
  assert.deepEqual(refusals(at.back({ ...none, rows: rows.slice(1) })), ["grant-denied /rows"]);
  at.rolled(none);
  assert.equal(present(at.s), undefined);
  assert.equal(sinceOf(must(promotionBook(at.s)), "bug-fix"), undefined);
  assert.ok(!at.binding.active.some((ref) => ref.startsWith("bug-fix@")));
  assert.ok(at.binding.profiles.some((p) => p.id === "bug-fix" && p.version === 2));
  // closed, not open: a new item of the class gets no plan
  assert.throws(() => job(at.binding));
});

test("NE34: the last active version of the site stays, for no binding could say that there is none", () => {
  const own = bindingOf(kanban, { profiles: [BUG], active: ["bug-fix@1"] });
  const at = new Site(kanban, own).with(V2);
  const word = { ref: "bug-fix@1", by: "kk", reason: "a hole" };
  at.s = must(withdrawVersion(at.s, word, [], NOW)).state;
  const rows = loosened(V2, { ...V2, applies: { classes: [] }, practices: [] });
  assert.deepEqual(refusals(at.back({ to: null, rows })), ["unsupported-transition /to"]);
});

test("NE34: a version of another profile is no version to go back to", () => {
  const at = new Site().with(V2);
  const word = { ref: "bug-fix@1", by: "kk", reason: "a hole" };
  at.s = must(withdrawVersion(at.s, word, [], NOW)).state;
  at.with(nextOf(example("release")));
  const rows = loosened(V2, { ...V2, applies: { classes: [] }, practices: [] });
  at.rolled({ to: null, rows });
  assert.equal(present(at.s), undefined);
});

test("PE9: an act on another profile in between does not matter for a repeated rollback", () => {
  const at = new Site()
    .with(V2)
    .rolled()
    .with(nextOf(example("release")));
  assert.equal(must(at.back({ since: acts(at.s)[1]!.seq })).state, at.s);
});

test("a version of the baseline without a harness keeps no other version in the set", () => {
  const own = bindingOf(kanban, {
    profiles: [...kanban.examples, nextOf(BUG, [], 4)],
    harness: { "test-run": [HARNESS] },
  });
  const at = new Site(kanban, own);
  const word = { ref: "bug-fix@5", by: "kk", reason: "not used" };
  assert.deepEqual(refusals(removeVersion(at.s, word, [], NOW)), []);
});

test("the state that an act gives is frozen in its book, as the others are", () => {
  const at = new Site();
  at.approved(candidateOf(V2));
  const { state } = must(at.try());
  assert.ok(Object.isFrozen((state.ext as any)[PROMOTION_KEY].acts));
});

test("NE35: the present version stays, and one that an open item uses", () => {
  const at = new Site();
  const old = job(at.binding);
  at.with(V2);
  const remove = (ref: string, users: unknown, over = {}) =>
    removeVersion(at.s, { ref, by: "kk", reason: "old", ...over }, users as State[], NOW);
  const withdraw = (ref: string, users: unknown, over = {}) =>
    withdrawVersion(at.s, { ref, by: "kk", reason: "old", ...over }, users as State[], NOW);
  const idle = new Run(kanban, { item: BUG_ITEM });
  assert.deepEqual(refusals(remove("bug-fix@1", [idle.s, old.s])), [
    "unsupported-transition /users/1/items/T-1",
  ]);
  const broken = { ...old.s, ext: { [PROFILES_KEY]: { version: 7 } } };
  const ended = JSON.parse(JSON.stringify(old.s)) as State;
  ended.items["T-1"]!.status = "done";
  assert.deepEqual(refusals(remove("bug-fix@1", undefined)), ["invalid-shape /users"]);
  assert.deepEqual(refusals(remove("bug-fix@1", [idle.s, null])), ["invalid-shape /users/1"]);
  assert.deepEqual(refusals(remove("bug-fix@1", [idle.s, broken])), ["invalid-shape /users/1"]);
  for (const act of [remove, withdraw]) {
    assert.deepEqual(refusals(act("bug-fix@2", [])), ["unsupported-transition /ref"]);
    assert.deepEqual(refusals(act("bug-fix@9", [])), ["unknown-key /ref"]);
    assert.deepEqual(refusals(act("bug-fix@1", [], { reason: "" })), ["invalid-shape /reason"]);
    assert.deepEqual(refusals(act("bug-fix@1", [], { by: "human" })), ["grant-denied /by"]);
    assert.deepEqual(refusals(act("bug-fix@1", [], { more: 1 })), ["unknown-key /more"]);
    assert.deepEqual(refusals(act("bug-fix@1", [ended])), []);
  }
});

test("NE36: the host has another version set than the book", () => {
  const at = new Site();
  at.approved(candidateOf(V2));
  const { binding: b } = at;
  const more = { ...b.harness, "fuzz-run": [OTHER] };
  for (const [name, over] of Object.entries({
    profiles: { profiles: [...b.profiles, nextOf(BUG, [], 7)] },
    content: { profiles: b.profiles.map((p) => (p.id === "bug-fix" ? { ...p, title: "x" } : p)) },
    active: { active: b.active.slice(1) },
    harness: { harness: more },
  }))
    assert.deepEqual(
      refusals(at.try("T-1", bindingOf(kanban, over as Partial<ProfileBinding>))),
      ["stale-evidence /binding"],
      name,
    );
  assert.deepEqual(refusals(at.try("T-1", {} as never)), ["invalid-shape /binding"]);
  // the order in which the host wrote it down says nothing
  const turned = { profiles: [...b.profiles].reverse(), active: [...b.active].reverse() };
  assert.deepEqual(refusals(at.try("T-1", bindingOf(kanban, turned))), []);
  const two = { "test-run": [OTHER, HARNESS] };
  const both = new Site(kanban, bindingOf(kanban, { harness: { ...b.harness, ...two } }));
  both.approved(candidateOf(V2));
  const other = { harness: { ...b.harness, "test-run": [HARNESS, OTHER] } };
  assert.deepEqual(refusals(both.try("T-1", bindingOf(kanban, other))), []);
  // a host that did not store the last act
  at.activate("T-1");
  at.approved(candidateOf(V3), [ROW]);
  assert.deepEqual(refusals(at.try("T-2", b)), ["stale-evidence /binding"]);
});

test("NE9: no act and no binding without a book that can be read", () => {
  const empty = new PromotionRun(kanban, sha);
  assert.deepEqual(refusals(bindingFor(empty.s, empty.binding)), ["unsupported-transition /book"]);
  const at = new Site().with(V2);
  assert.deepEqual(refusals(bindingFor(at.s, {} as never)), ["invalid-shape /binding"]);
  const { binding } = at;
  const lost = { ...at.s, ext: {} };
  const word = { ref: "bug-fix@1", by: "kk", reason: "r" };
  at.s = lost;
  for (const refused of [
    bindingFor(lost, binding),
    at.try(),
    at.back(),
    withdrawVersion(lost, word, [], NOW),
    removeVersion(lost, word, [], NOW),
  ])
    assert.match(refusals(refused).join(), /^invalid-shape \/events\//);
  assert.deepEqual(refusals(activateCandidate(new Site().s, null as never, at.r.site, NOW)), [
    "invalid-shape /",
  ]);
});

test("NE31: an activation without a clock is refused", () => {
  const at = new Site();
  at.approved(candidateOf(V2));
  const input = { item: "T-1", binding: at.binding };
  assert.deepEqual(refusals(activateCandidate(at.s, input, at.r.site, "2026")), [
    "invalid-shape /now",
  ]);
});

test("a rollback that leaves two profiles in conflict is written, and the answer names the class", () => {
  const topic = (value: string): Practice => ({ kind: "choice", topic: "design", value });
  const at = new Site().with(nextOf(BUG, [topic("one")])).with(V3, ["choice:design"]);
  const other = nextOf(example("release"), [topic("alternatives")]);
  at.with({ ...other, applies: { ...other.applies, classes: ["release", "bug-fix"] } });
  const done = must(at.back({ from: "bug-fix@3", to: "bug-fix@2", rows: [] }));
  assert.deepEqual(
    done.clashes.map((c) => c.class),
    ["bug-fix"],
  );
  assert.equal(present(done.state), "bug-fix@2");
  assert.deepEqual(must(at.back({ from: "bug-fix@3", rows: [] })).clashes, []);
});
