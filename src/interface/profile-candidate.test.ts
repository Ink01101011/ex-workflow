import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Checked, Digest } from "../common/adlc/types.ts";
import { deepFreeze } from "../common/deep-freeze.ts";
import { candidateText, instructionLine, PROMOTION_KINDS } from "../common/profiles/candidate.ts";
import { PROMOTION_KEY, type Act, type PromotionBook } from "../common/profiles/promotion.ts";
import type { Practice, Profile } from "../common/profiles/types.ts";
import { addItem, editItem } from "../core/items/record.ts";
import { appendEvent } from "../core/state.ts";
import type { WorkflowState } from "../core/types.ts";
import { drive } from "../methodologies/drive/index.ts";
import { methodologyFactory } from "../registry.ts";
import { writeExt } from "./ext.ts";
import {
  clashes,
  promotionBook,
  recordBaseline,
  recordCandidate,
  rejectedOn,
  type BaselineInput,
} from "./profile-candidate.ts";
import { baselineInput, candidateOf, nextOf, PromotionRun } from "./profile-promotion.fixtures.ts";
import { bindingOf, HARNESS, must, NOW, site } from "./profiles.fixtures.ts";

type Loose = Record<string, any>;
type State = WorkflowState<any>;
const { flowOf, example } = site(methodologyFactory, drive, readFileSync);
const sha = (text: string): Digest => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const kanban = flowOf("kanban");
const BUG = example("bug-fix");
const OTHER = `sha256:${"9".repeat(64)}` as Digest;
const LINT: Practice = { kind: "check", evidence: "lint" };

const empty = () => new PromotionRun(kanban, sha);
const started = () => empty().baseline();
const refusals = (r: Checked<unknown>): string[] =>
  r.ok ? [] : r.rejections.map((x) => `${x.code} ${x.path}`);
/** The refusals of a record; a refusal gives no state, and the frozen one stays as it is. */
const tried = (s: State, candidate: unknown, over: Loose = {}, now = NOW): string[] =>
  refusals(recordCandidate(s, { item: "T-1", candidate, by: "kk", ...over }, now));
const bookOf = (s: State): PromotionBook => must(promotionBook(s));
/** The state after one more act, as the unit of the activation will write it. */
const acted = (s: State, more: Loose): State => {
  const act = { ...more, seq: s.events.at(-1)!.seq + 1, at: NOW } as Act;
  const book = bookOf(s);
  const logged = appendEvent(s, `promotion.${act.act}`, "kk", act, NOW);
  return deepFreeze(writeExt(logged, PROMOTION_KEY, { ...book, acts: [...book.acts, act] }));
};
/** T-1 is approved, and active when `active`. */
const approved = (r: PromotionRun, active = false): State => {
  const book = bookOf(r.s);
  const { candidate, base, seq } = book.candidates["T-1"]!.at(-1)!;
  const approval = {
    candidate: seq,
    digest: sha(r.text),
    base,
    pass: seq,
    reports: ["r-1"],
    by: "kk",
    reason: "better",
    rows: [],
    seq: r.s.events.at(-1)!.seq + 1,
    at: NOW,
  };
  const logged = appendEvent(r.s, "candidate.approved", "kk", { item: "T-1", ...approval }, NOW);
  const s = writeExt(logged, PROMOTION_KEY, { ...book, approvals: { "T-1": [approval] } });
  if (!active) return deepFreeze(s);
  const { profile, checks = {}, instructions = [], author } = candidate;
  return acted(s, {
    act: "activate",
    id: profile.id,
    from: base?.ref ?? null,
    to: `${profile.id}@${profile.version}`,
    item: "T-1",
    approval: approval.seq,
    version: { profile, checks, instructions, digest: approval.digest, author },
  });
};
const secondItem = (s: State): State =>
  deepFreeze(addItem(s, { id: "T-2", title: "x", weight: 1 }, "service-request-manager", NOW));

test("a baseline takes over the version set of the site, with one event", () => {
  const before = empty().s;
  const binding = bindingOf(kanban);
  const s = must(recordBaseline(before, baselineInput(binding, sha), NOW)) as State;
  const [act] = bookOf(s).acts;
  assert.ok(act?.act === "baseline");
  assert.deepEqual(
    act.versions.map((v) => v.profile),
    binding.profiles,
  );
  assert.deepEqual([act.active, act.harness], [binding.active, binding.harness]);
  assert.ok(act.versions.every((v) => v.author === null));
  assert.equal(s.events.length, before.events.length + 1);
  assert.deepEqual(s.events.at(-1), {
    seq: act.seq,
    at: NOW,
    type: "promotion.baseline",
    by: "kk",
    payload: act,
  });
});

test("NE10: a second baseline and a candidate without a baseline are refused", () => {
  const { s } = started();
  const again = recordBaseline(s, baselineInput(bindingOf(kanban), sha), NOW);
  assert.deepEqual(refusals(again), ["unsupported-transition /book"]);
  assert.deepEqual(tried(empty().s, candidateOf(nextOf(BUG))), ["unsupported-transition /book"]);
});

test("NE10: a baseline without a good binding, digest, person, reason or time is refused", () => {
  const ref = "bug-fix@1";
  const wrong: [(i: Loose) => void, string][] = [
    [(i) => (i.binding = {}), "invalid-shape /binding"],
    [(i) => (i.by = ""), "invalid-shape /by"],
    [(i) => (i.reason = "a\nb"), "invalid-shape /reason"],
    [(i) => delete i.texts[ref], "wrong-artifact /texts"],
    [(i) => (i.texts[ref].text += " "), "wrong-artifact /texts"],
    [(i) => (i.texts[ref].digest = "x"), "wrong-artifact /texts"],
    [(i) => delete i.texts, "invalid-shape /"],
  ];
  const { s } = empty();
  for (const [change, expected] of wrong) {
    const input = structuredClone(baselineInput(bindingOf(kanban), sha)) as Loose;
    change(input);
    assert.deepEqual(refusals(recordBaseline(s, input as BaselineInput, NOW)), [expected]);
  }
  const input = baselineInput(bindingOf(kanban), sha);
  for (const now of ["today", "2026-13-41T09:00:00.000Z"])
    assert.deepEqual(refusals(recordBaseline(s, input, now)), ["invalid-shape /now"]);
});

test("a candidate is recorded with the active version as its base, whatever the caller says", () => {
  const before = started().s;
  const candidate = candidateOf(nextOf(BUG, [LINT]), { checks: { lint: [OTHER] } });
  const given = { item: "T-1", candidate, by: "kk", base: { ref: "x@9" } };
  const s = must(recordCandidate(before, given, NOW)) as State;
  const [record] = bookOf(s).candidates["T-1"]!;
  const base = { ref: "bug-fix@1", since: before.events.at(-1)!.seq };
  assert.deepEqual({ ...record!.base, digest: undefined }, { ...base, digest: undefined });
  assert.deepEqual(record!.candidate, candidate);
  const { type, payload } = s.events.at(-1)!;
  assert.deepEqual([type, payload], ["candidate.recorded", { item: "T-1", ...record }]);
  assert.equal(s.events.length, before.events.length + 1);
  // an id that is new has no base
  const own = candidateOf({ ...nextOf(BUG), id: "bug-fix-more", version: 1 });
  const fresh = must(recordCandidate(before, { item: "T-1", candidate: own, by: "kk" }, NOW));
  assert.equal(bookOf(fresh).candidates["T-1"]![0]!.base, null);
});

test("PE9: the same record again gives the same state; another one is one record more", () => {
  const candidate = candidateOf(nextOf(BUG));
  const { s } = started().candidate(candidate);
  assert.equal(must(recordCandidate(s, { item: "T-1", candidate, by: "adam" }, NOW)), s);
  const other = { item: "T-1", candidate: { ...candidate, author: "adam" }, by: "kk" };
  const two = must(recordCandidate(s, other, NOW));
  assert.equal(bookOf(two).candidates["T-1"]!.length, 2);
  // back to the first one: the last record counts
  const back = must(recordCandidate(two, { item: "T-1", candidate, by: "kk" }, NOW));
  assert.equal(bookOf(back).candidates["T-1"]!.length, 3);
});

test("NE3: a kind that the set has is refused, with the same and with another digest", () => {
  const { s } = started();
  for (const digest of [HARNESS, OTHER])
    assert.deepEqual(tried(s, candidateOf(nextOf(BUG), { checks: { "test-run": [digest] } })), [
      "unsupported-transition /candidate/checks",
    ]);
  // one that a candidate brought is in the set since its activation
  const lint = candidateOf(nextOf(BUG, [LINT]), { checks: { lint: [OTHER] } });
  const two = secondItem(approved(started().candidate(lint), true));
  const more = candidateOf(nextOf(BUG, [LINT], 2), { checks: { lint: [HARNESS] } });
  assert.deepEqual(tried(two, more, { item: "T-2" }), ["unsupported-transition /candidate/checks"]);
  const { checks: _c, ...named } = more;
  assert.deepEqual(tried(two, named, { item: "T-2" }), []);
});

test("NE4: a check with no harness in the set and none in the candidate is refused", () => {
  const { s } = started();
  const profile = nextOf(BUG, [LINT]);
  assert.deepEqual(tried(s, candidateOf(profile)), ["invalid-shape /candidate/checks"]);
  assert.deepEqual(tried(s, candidateOf(profile, { checks: { lint: [OTHER] } })), []);
});

test("NE6: a version that is not above every version that ever was there is refused", () => {
  const { s } = started();
  const at = "unsupported-transition /candidate/profile/version";
  assert.deepEqual(tried(s, candidateOf(BUG)), [at]);
  assert.deepEqual(tried(s, candidateOf({ ...BUG, version: 7 })), []);
  // version 5 was active, went back and was removed
  let t = approved(started().candidate(candidateOf({ ...nextOf(BUG), version: 5 })), true);
  const word = { by: "kk", reason: "slow" };
  const back = { id: "bug-fix", from: "bug-fix@5", to: "bug-fix@1", rows: [], withdraw: false };
  t = acted(t, { act: "rollback", ...back, ...word });
  t = secondItem(acted(t, { act: "remove", ref: "bug-fix@5", ...word }));
  for (const [version, expected] of [
    [4, [at]],
    [5, [at]],
    [6, []],
  ] as const)
    assert.deepEqual(tried(t, candidateOf({ ...BUG, version }), { item: "T-2" }), expected);
  // of two versions in the baseline the higher one counts, active or not
  const two = bindingOf(kanban, { profiles: [...kanban.examples, { ...BUG, version: 3 }] });
  assert.deepEqual(tried(empty().baseline(two).s, candidateOf(nextOf(BUG))), [at]);
});

const choice = (value: string): Practice =>
  ({ kind: "choice", topic: "behaviour", value }) as Practice;
const small = (id: string, over: Loose = {}): Profile => ({
  id,
  version: 1,
  title: id,
  applies: { classes: ["feature"] },
  practices: [{ kind: "check", evidence: "test-run" }],
  ...over,
});

test("NE7: a candidate that leaves a class without a plan is refused, and names the class", () => {
  const row = { kind: "check" as const, evidence: "test-run" };
  const keep = small("keep", { practices: [row, choice("keep")] });
  const change = small("change", { practices: [row, choice("change")] });
  const [clash, ...rest] = clashes([keep], change);
  assert.equal(clash?.class, "feature");
  assert.match(clash.why, /behaviour/);
  assert.deepEqual(rest, []);
  assert.deepEqual(clashes([keep], small("other")), []);
  // the active version of the same id is not beside its successor
  assert.deepEqual(clashes([keep], { ...change, id: "keep" }), []);
  // a class that worked and is served by nobody then
  const moved = small("keep", { applies: { classes: ["release"] } });
  assert.deepEqual(
    clashes([keep], moved).map((c) => c.class),
    ["feature"],
  );
  // a class that did not work before and is not of the candidate says nothing
  const third = small("third", { applies: { classes: ["release"] } });
  assert.deepEqual(clashes([keep, change], third), []);

  // a class that nobody served, and that the candidate cannot serve either
  const late = small("late", { applies: { classes: ["release"], from: "high" } });
  assert.deepEqual(
    clashes([keep], late).map((c) => c.class),
    ["release"],
  );

  const binding = bindingOf(kanban, { profiles: [keep], active: ["keep@1"] });
  const { s } = empty().baseline(binding);
  assert.deepEqual(tried(s, candidateOf(change)), ["invalid-shape /candidate/profile"]);
  assert.deepEqual(tried(s, candidateOf(small("other"))), []);
});

test("NE7: a version of the baseline that is not active clashes with nobody", () => {
  const row = { kind: "check" as const, evidence: "test-run" };
  const keep = small("keep", { practices: [row, choice("keep")] });
  const change = small("change", { practices: [row, choice("change")] });
  const binding = bindingOf(kanban, { profiles: [keep, small("other")], active: ["other@1"] });
  assert.deepEqual(tried(empty().baseline(binding).s, candidateOf(change)), []);
});

test("NE8: an item that is not there, is a question, waits for a person, is closed or approved", () => {
  const candidate = candidateOf(nextOf(BUG));
  const next = candidateOf(nextOf(BUG), { author: "adam" });
  const { s } = started();
  for (const item of ["T-9", "toString", 1, undefined])
    assert.deepEqual(tried(s, candidate, { item }), ["unknown-key /item"]);
  const question = editItem(s, "T-1", { type: "question" }, "human", NOW);
  assert.deepEqual(tried(question, candidate), ["unsupported-transition /item/type"]);

  const r = started().candidate(candidate).toGate().candidateSubject().proven().finish();
  assert.equal(r.item.status, "awaiting_human");
  assert.deepEqual(tried(r.s, next), ["unsupported-transition /item/status"]);
  r.decide();
  assert.equal(r.item.status, "done");
  assert.deepEqual(tried(r.s, next), ["unsupported-transition /item/status"]);

  const open = approved(started().candidate(candidate));
  assert.deepEqual(tried(open, next), ["unsupported-transition /item"]);
  assert.deepEqual(tried(secondItem(open), next, { item: "T-2" }), []);
});

test("a record by nobody or at no time, and what is no candidate, is refused at its place", () => {
  const { s } = started();
  const candidate = candidateOf(nextOf(BUG));
  assert.deepEqual(tried(s, candidate, { by: "a\nb" }), ["invalid-shape /by"]);
  assert.deepEqual(tried(s, candidate, {}, "today"), ["invalid-shape /now"]);
  assert.deepEqual(tried(s, null), ["invalid-shape /candidate"]);
  assert.deepEqual(tried(s, { ...candidate, score: 1 }), ["unknown-key /candidate/score"]);
  assert.deepEqual(refusals(recordCandidate(s, undefined as never, NOW)), ["invalid-shape /"]);
});

test("NE9: with a book that does not agree with the log nothing is recorded", () => {
  const { s } = started();
  const candidate = candidateOf(nextOf(BUG));
  const lost: State = { ...s, ext: {} };
  assert.ok(tried(lost, candidate).length);
  const seq = s.events.at(-1)!.seq;
  const input = baselineInput(bindingOf(kanban), sha);
  assert.deepEqual(refusals(recordBaseline(lost, input, NOW)), [`invalid-shape /events/${seq}`]);
  // a copy in which book and event are two objects
  const edited = JSON.parse(JSON.stringify(s)) as Loose;
  edited.ext[PROMOTION_KEY].acts[0].harness["test-run"] = [OTHER];
  assert.deepEqual(tried(edited as State, candidate), ["invalid-shape /book/acts/0"]);
});

test("NE20: a candidate that brings the held-out harness it is judged by is refused", () => {
  const { s } = started();
  const kind = PROMOTION_KINDS.heldOut;
  const profile = nextOf(BUG, [{ kind: "check", evidence: kind }]);
  assert.deepEqual(tried(s, candidateOf(profile, { checks: { [kind]: [OTHER] } })), [
    `invalid-shape /candidate/checks/${kind}`,
  ]);
});

test("NE24: a text that a person rejected is refused again, on this item and on another one", () => {
  const candidate = candidateOf(nextOf(BUG));
  const r = started().candidate(candidate).toGate().candidateSubject().proven().finish();
  const { text } = r;
  assert.equal(rejectedOn(r.s, bookOf(r.s), text), undefined);
  r.decide("human", "reject");
  assert.equal(r.item.status, "blocked");
  assert.equal(rejectedOn(r.s, bookOf(r.s), text), "T-1");
  const two = secondItem(r.s);
  for (const item of ["T-1", "T-2"])
    assert.deepEqual(tried(two, candidate, { item }), ["unsupported-transition /candidate"]);

  // another candidate may come, and the rejection stays with the text it was about
  const other = { ...candidate, author: "adam" };
  r.candidate(other);
  assert.equal(rejectedOn(r.s, bookOf(r.s), r.text), undefined);
  assert.equal(rejectedOn(r.s, bookOf(r.s), text), "T-1");
  assert.deepEqual(tried(r.s, candidate), ["unsupported-transition /candidate"]);
  assert.deepEqual(tried(secondItem(r.s), other, { item: "T-2" }), []);
});

test("NE24: a gate that failed before the candidate was recorded, or on another item, says nothing", () => {
  const fails = (s: State, item: string) =>
    deepFreeze(appendEvent(s, "gate.failed", "human", { item, gate: "release", note: "" }, NOW));
  const candidate = candidateOf(nextOf(BUG));
  const r = started();
  r.s = fails(r.s, "T-1");
  r.candidate(candidate);
  r.s = fails(r.s, "T-2");
  assert.equal(rejectedOn(r.s, bookOf(r.s), r.text), undefined);
  assert.equal(rejectedOn(fails(r.s, "T-1"), bookOf(r.s), r.text), "T-1");
  // the gate failed for the candidate that came after it
  const { text } = r;
  r.candidate({ ...candidate, author: "adam" });
  r.s = fails(r.s, "T-1");
  assert.equal(rejectedOn(r.s, bookOf(r.s), text), undefined);
  assert.equal(rejectedOn(r.s, bookOf(r.s), r.text), "T-1");
});

test("a new instruction comes with its line, and the text of the record is what the host hashes", () => {
  const rule = { id: "careful", version: 1, digest: OTHER };
  const profile = nextOf(BUG, [{ kind: "constraint", text: instructionLine(rule) }]);
  const r = started().candidate(candidateOf(profile, { instructions: [rule] }));
  assert.equal(must(candidateText(bookOf(r.s).candidates["T-1"]![0]!)), r.text);
  assert.ok(r.text.includes(`"instruction careful@1 ${OTHER}"`));
});

test("PE12: a state without the book is read as one, and stays the same bytes", () => {
  const { s } = empty();
  const before = JSON.stringify(s);
  assert.deepEqual(bookOf(s), { version: 1, candidates: {}, approvals: {}, acts: [] });
  tried(s, candidateOf(nextOf(BUG)));
  assert.equal(JSON.stringify(s), before);
  assert.ok(!before.includes(PROMOTION_KEY));
  // an item without a candidate is as before too
  const { s: with_ } = started();
  assert.deepEqual(with_.items, s.items);
});
