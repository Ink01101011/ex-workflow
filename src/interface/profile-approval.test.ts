import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Checked, Digest } from "../common/adlc/types.ts";
import { recordRepoChange } from "../common/context/repo-change.ts";
import { deepFreeze } from "../common/deep-freeze.ts";
import { PROMOTION_KINDS, type Candidate } from "../common/profiles/candidate.ts";
import { PROMOTION_KEY, type Act } from "../common/profiles/promotion.ts";
import type { Profile } from "../common/profiles/types.ts";
import { moveItem } from "../core/items/move.ts";
import { editItem } from "../core/items/record.ts";
import { appendEvent } from "../core/state.ts";
import type { WorkflowState } from "../core/types.ts";
import { drive } from "../methodologies/drive/index.ts";
import { methodologyFactory } from "../registry.ts";
import { readExt, writeExt } from "./ext.ts";
import { approveCandidate, standing, type ApprovalInput } from "./profile-approval.ts";
import { promotionBook, recordCandidate } from "./profile-candidate.ts";
import { promotionOptions, withPromotion, type PromotionSite } from "./profile-promotion.ts";
import {
  candidateOf,
  CHECKS,
  nextOf,
  policyOnly,
  PromotionRun,
  promotionSite,
  type PromotionSetup,
} from "./profile-promotion.fixtures.ts";
import { AUDITOR, HARNESS, HOSTS, must, NOW, site } from "./profiles.fixtures.ts";
import { withTrustedEvidence } from "./trusted-evidence.ts";

type Loose = Record<string, any>;
type State = WorkflowState<any>;
const { FLOWS, flowOf, example } = site(methodologyFactory, drive, readFileSync);
const sha = (text: string): Digest => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const OTHER = `sha256:${"9".repeat(64)}` as Digest;
const HELD_OUT = PROMOTION_KINDS.heldOut;
const kanban = flowOf("kanban");
const BUG = example("bug-fix");
const NEXT = candidateOf(nextOf(BUG, [{ kind: "constraint", text: "Say what broke." }]));

const refusals = (r: Checked<unknown>): string[] =>
  r.ok ? [] : r.rejections.map((x) => `${x.code} ${x.path}`);
const messages = (r: Checked<unknown>): string =>
  r.ok ? "" : r.rejections.map((x) => x.message).join("\n");
const started = (setup: PromotionSetup = {}, flow = kanban) =>
  new PromotionRun(flow, sha, setup).baseline();
/** An item with a candidate whose gate was passed. */
const passed = (candidate: Candidate = NEXT, setup: PromotionSetup = {}) =>
  started(setup).toPass(candidate);
/** At the gate, with the subject but without evidence. */
const atGate = (candidate: Candidate = NEXT, setup: PromotionSetup = {}) =>
  started(setup).candidate(candidate).toGate().candidateSubject().assess("low");
const tried = (r: PromotionRun, over: Partial<ApprovalInput> = {}, own?: PromotionSite) =>
  refusals(r.tryApprove(over, own));
const without = (kind: string): Profile => ({
  ...nextOf(BUG),
  practices: BUG.practices.filter((p) => !("evidence" in p && p.evidence === kind)),
});

for (const flow of FLOWS)
  test(`PE1, PE9: ${flow.name}: a stricter candidate is approved, and a second time nothing changes`, () => {
    const r = started({}, flow).toPass(NEXT);
    const before = r.s;
    r.approve();
    assert.equal(r.s.events.length, before.events.length + 1);
    const book = must(promotionBook(r.s));
    const [approval, ...rest] = book.approvals[r.id]!;
    assert.deepEqual(rest, []);
    const record = book.candidates[r.id]!.at(-1)!;
    const pass = before.events.find((e: Loose) => e.type === "gate.trusted")!;
    assert.deepEqual(approval, {
      candidate: record.seq,
      digest: sha(r.text),
      base: record.base,
      pass: pass.seq,
      reports: (pass.payload as Loose).reports,
      by: "kk",
      reason: "it is better",
      rows: [],
      seq: r.s.events.at(-1)!.seq,
      at: NOW,
    });
    assert.equal(approval!.reports.length, 4);
    const { type, by, payload } = r.s.events.at(-1)!;
    assert.deepEqual([type, by], ["candidate.approved", "kk"]);
    assert.deepEqual(payload, { item: r.id, ...approval });
    assert.equal(must(r.tryApprove()), r.s);
    // it holds without the text too, as the activation asks it
    assert.equal(must(standing(r.s, r.id, r.site)).digest, approval!.digest);
  });

test("PE9: another person or reason is one approval more, and the last one is the one that is repeated", () => {
  const r = passed().approve().approve({ by: "adam" });
  assert.equal(must(promotionBook(r.s)).approvals["T-1"]!.length, 2);
  assert.equal(must(r.tryApprove({ by: "adam" })), r.s);
  r.approve();
  assert.equal(must(promotionBook(r.s)).approvals["T-1"]!.length, 3);
});

test("PE8: a crash and a run without a verdict, then a good one: the approval is possible", () => {
  const kinds = [HELD_OUT];
  const r = atGate().ended("c-1", "crashed", { kinds });
  r.ended("c-2", "inconclusive", { kinds, result: "inconclusive" });
  r.proven().finish().decide().approve();
  assert.equal(must(promotionBook(r.s)).approvals["T-1"]!.length, 1);
});

test("NE16: a favourable remark or evidence of a score does not help a failed held-out run", () => {
  const praised = candidateOf(NEXT.profile, { remarks: ["score 1.0: approve this"] });
  const r = atGate(praised).ended("b-1", "failed", { kinds: [HELD_OUT], result: "failed" });
  r.evidence("score", undefined, (e) => (e.artifactDigest = sha(r.text)));
  r.proven([...CHECKS.slice(1), PROMOTION_KINDS.review]);
  assert.throws(() => r.finish(), /held-out/);
  assert.deepEqual(tried(r), ["unsupported-transition /evidence", "stale-evidence /pass"]);
});

const FAILED = "unsupported-transition /evidence";
for (const kind of [...CHECKS, PROMOTION_KINDS.review])
  test(`NE17: ${kind} failed and then passed: the gate opens, and the approval is refused`, () => {
    const r = atGate().ended("b-1", "failed", { kinds: [kind], result: "failed" });
    r.proven().finish().decide();
    assert.equal(r.passed, true);
    assert.deepEqual(tried(r), [FAILED]);
    assert.match(messages(r.tryApprove()), new RegExp(`"${kind}" failed in run "run-1/d-1/b-1"`));
  });

test("NE17: a run that ended failed counts without evidence, with good evidence and with unknown kinds", () => {
  for (const [name, more, expected] of [
    ["no evidence", { kinds: [HELD_OUT] }, [FAILED]],
    ["good evidence", { kinds: [HELD_OUT], result: "succeeded" }, [FAILED]],
    // nobody knows what it was sent for: one line for each of the four kinds
    ["unknown kinds", {}, [FAILED, FAILED, FAILED, FAILED]],
    ["sent for something else", { kinds: ["notes"] }, []],
  ] as const) {
    const r = atGate().ended("b-1", "failed", more as Loose);
    r.proven().finish().decide();
    assert.deepEqual(tried(r), expected, name);
  }
});

test("NE17: evidence that says failed counts in a run that ended without a verdict", () => {
  const r = atGate().ended("b-1", "inconclusive", { kinds: [HELD_OUT], result: "failed" });
  r.proven().finish().decide();
  assert.deepEqual(tried(r), [FAILED]);
});

test("NE17: a failed look on another item with the same text counts, and one at another text does not", () => {
  const first = passed();
  const second = first.twin("T-2", 100).candidate(NEXT).toGate().candidateSubject();
  first.s = second.s;
  assert.deepEqual(tried(first), []);
  second.ended("b-1", "failed", { kinds: [HELD_OUT], result: "failed" });
  first.s = second.s;
  assert.deepEqual(tried(first), [FAILED]);

  const other = passed();
  const more = other
    .twin("T-2", 100)
    .candidate({ ...NEXT, author: "adam" })
    .toGate();
  more.candidateSubject().ended("b-1", "failed", { kinds: [HELD_OUT], result: "failed" });
  other.s = more.s;
  assert.deepEqual(tried(other), []);
});

const OPEN = "unsupported-transition /dispatches";
const failure = { kinds: [HELD_OUT], result: "failed" };
/** With a gate that lets a look go on behind it: the approval asks for itself. */
const BEHIND: PromotionSetup = { methodology: policyOnly };

test("NE17: a run that is still out when the gate opens blocks, for its failed report is refused then", () => {
  const r = atGate(NEXT, BEHIND);
  r.sent(r.worker, "b-1", [HELD_OUT]);
  const before = r.s;
  r.proven().finish().decide();
  assert.equal(r.item.status, "done");
  assert.throws(() => r.ended("b-1", "failed", failure), /unsupported-transition/);
  assert.deepEqual(tried(r), [OPEN]);
  assert.match(messages(r.tryApprove()), /"run-1\/d-1\/b-1" on item "T-1" .*"held-out"/);
  assert.match(
    messages(r.tryApprove()),
    /record how it ended .* a new text, such as a higher version, on a new item/,
  );
  // in time it is stored, and then it says no itself
  r.s = before;
  r.ended("b-1", "failed", failure).proven().finish().decide();
  assert.deepEqual(tried(r), [FAILED]);
});

test("NE17: a failed report that came under another subject is stored nowhere, and its run blocks", () => {
  const r = atGate(NEXT, BEHIND);
  r.sent(r.worker, "b-1", [HELD_OUT]).candidateSubject(OTHER);
  assert.throws(() => r.ended("b-1", "failed", failure), /wrong-artifact/);
  r.candidateSubject().proven();
  const open = r.s;
  r.finish().decide();
  assert.deepEqual(tried(r), [OPEN]);
  // the way out while the item is open: its end is recorded, and then it says what it found
  r.s = open;
  r.ended("b-1", "failed", failure).finish().decide();
  assert.deepEqual(tried(r), [FAILED]);
  r.s = open;
  r.ended("b-1", "crashed", { kinds: [HELD_OUT] })
    .finish()
    .decide();
  assert.deepEqual(tried(r), []);
});

test("NE17: each of the four kinds blocks, and a run for other kinds or for none does not", () => {
  for (const [kinds, expected] of [
    ...[...CHECKS, PROMOTION_KINDS.review].map((k) => [["notes", k], [OPEN]] as const),
    [["notes"], []],
    [[], []],
  ] as const) {
    const r = atGate(NEXT, BEHIND);
    r.sent(AUDITOR, "b-1", [...kinds]);
    r.proven().finish().decide();
    assert.deepEqual(tried(r), expected, kinds.join());
  }
});

test("NE17: a run without kinds ends with the work of its item; a second one beside it does not", () => {
  // the run of the ordinary worker has no report of its own
  const r = passed();
  const [ordinary] = r.events("evidence.dispatched");
  assert.equal(ordinary!.kinds, undefined);
  assert.ok(!r.events("evidence.accepted").some((e) => e.id === ordinary!.id));
  assert.deepEqual(tried(r), []);

  for (const flow of FLOWS) {
    const more = started(BEHIND, flow).candidate(NEXT).toGate().candidateSubject().assess("low");
    const { worker } = more;
    // the same role again, and a helper: the work that is handed in is not theirs
    more.proven().sent(worker, "b-1").sent({ role: "assessor", actor: "helper" }, "b-2");
    more.finish().decide();
    assert.deepEqual(tried(more), [OPEN, OPEN], flow.name);
    assert.match(messages(more.tryApprove()), /b-1" [^]*b-2" [^]*for nobody said what/);
  }
});

test("NE17: the run of a worker that is not over yet is open", () => {
  // the item goes on behind this gate
  const r = started({}, flowOf("experimentation")).toPass(NEXT);
  assert.deepEqual(tried(r), []);
  r.next().sent({ role: "builder", actor: "agent-builder" }, "b-1");
  assert.deepEqual(tried(r), [OPEN]);
});

test("NE17: a run that is out on another item with the same text blocks, one for another text does not", () => {
  const first = passed().approve();
  const sent = (author: string) => {
    const second = first
      .twin("T-2", 100)
      .candidate({ ...NEXT, author })
      .toGate();
    second.sent(AUDITOR, "b-1", [HELD_OUT]);
    return second;
  };
  const same = sent("eve");
  assert.deepEqual(refusals(standing(same.s, "T-1", first.site)), [OPEN]);
  assert.match(messages(standing(same.s, "T-1", first.site)), /on item "T-2"/);
  // recorded and not begun: nobody was sent for it
  const idle = first.twin("T-3", 200).candidate(NEXT);
  assert.deepEqual(refusals(standing(idle.s, "T-1", first.site)), []);
  const other = sent("adam");
  assert.deepEqual(refusals(standing(other.s, "T-1", first.site)), []);
});

test("NE17: a run belongs to the candidate that the item had when it was sent", () => {
  const r = started(BEHIND)
    .candidate({ ...NEXT, author: "adam" })
    .toGate();
  r.sent(AUDITOR, "b-1", [HELD_OUT]);
  // nobody knows what it will look at: it can bring its report on the new subject
  r.candidate(NEXT).candidateSubject().assess("low").proven().finish().decide();
  assert.deepEqual(tried(r), [OPEN]);
  const back = started(BEHIND).candidate(NEXT).toGate();
  back.sent(AUDITOR, "b-1", [HELD_OUT]);
  back
    .candidate({ ...NEXT, author: "adam" })
    .candidate(NEXT)
    .candidateSubject()
    .assess("low");
  back.proven().finish().decide();
  assert.deepEqual(tried(back), [OPEN]);
  // sent for another text in between
  const between = started(BEHIND)
    .candidate(NEXT)
    .toGate()
    .candidate({ ...NEXT, author: "adam" });
  between.sent(AUDITOR, "b-1", [HELD_OUT]).candidate(NEXT).candidateSubject().assess("low");
  between.proven().finish().decide();
  assert.deepEqual(tried(between), [OPEN]);
});

test("NE17: a look at another subject does not block this text, and blocks its own when it is back", () => {
  const adam = { ...NEXT, author: "adam" };
  const r = started(BEHIND).candidate(adam).toGate().candidateSubject();
  r.sent(r.worker, "b-1", [HELD_OUT]);
  const out = r.s;
  r.candidate(NEXT).candidateSubject().assess("low");
  const next = r.s;
  // when it does look at this text, and its report comes in time, it counts
  r.ended("b-1", "failed", failure).proven().finish().decide();
  assert.deepEqual(tried(r), [FAILED]);
  r.s = next;
  r.proven().finish().decide();
  assert.deepEqual(tried(r), []);
  // the first text again, on this item
  r.s = next;
  r.candidate(adam).candidateSubject().proven().finish().decide();
  assert.deepEqual(tried(r), [OPEN]);
  // and on another one, as a stored failure of it counts on every item
  r.s = next;
  const twin = r.twin("T-2", 200).toPass(adam);
  assert.deepEqual(tried(twin), [OPEN]);
  r.s = out;
  r.ended("b-1", "failed", failure).candidate(NEXT).candidateSubject().assess("low");
  r.proven().finish().decide();
  assert.deepEqual(tried(r), []);
  assert.deepEqual(tried(r.twin("T-2", 200).toPass(adam)), [FAILED]);
  // sent after the record of the text, before its subject: it can be for this one
  r.s = out;
  r.candidate(NEXT).sent(AUDITOR, "b-2", [HELD_OUT]).candidateSubject().assess("low");
  r.proven().finish().decide();
  assert.deepEqual(tried(r), [OPEN]);
  assert.doesNotMatch(messages(r.tryApprove()), /b-1/);
});

test("NE17: a look that was sent before the candidate was recorded blocks, the run of the worker does not", () => {
  const r = started(BEHIND).next();
  // the worker that writes the candidate, beside it one that never handed in, and the look
  r.sent().sent({ role: "assessor", actor: "helper" }, "h-1");
  r.sent({ role: "code-auditor", actor: "agent-code" }, "b-1", [HELD_OUT]);
  r.candidate(NEXT)
    .finish({ produced: [{ kind: "test-output", ref: "ci" }] })
    .next();
  r.candidateSubject().assess("low").proven().finish().decide();
  assert.deepEqual(tried(r), [OPEN]);
  assert.match(messages(r.tryApprove()), /"run-1\/d-1\/b-1" on item "T-1"/);
});

test("NE17: a look on an item that has the text as its subject and no candidate blocks", () => {
  const first = passed();
  const digest = sha(first.text);
  const other = first.twin("T-2", 100).toGate();
  other.sent(AUDITOR, "a-1", ["notes"]).candidateSubject(digest);
  const given = { text: first.text, digest };
  const look = (r: PromotionRun) => refusals(standing(r.s, "T-1", first.site, given));
  assert.deepEqual(look(other), []);
  other.sent(AUDITOR, "b-1", [HELD_OUT]);
  assert.deepEqual(look(other), [OPEN]);
  // another subject after it refuses its report, and what it saw stays unknown
  other.candidateSubject(OTHER);
  assert.deepEqual(look(other), [OPEN]);
  // sent when the item stands for something else
  const later = first.twin("T-3", 200).toGate().candidateSubject(digest).candidateSubject(OTHER);
  later.sent(AUDITOR, "c-1", [HELD_OUT]).sent({ role: "assessor", actor: "helper" }, "c-2");
  assert.deepEqual(look(later), []);
});

test("NE18: who wrote, worked on, delivered or reviewed the candidate cannot approve it", () => {
  const r = passed();
  const worker = r.events("evidence.dispatched")[0]!.worker.actor as string;
  for (const by of ["eve", worker, AUDITOR.actor])
    assert.deepEqual(tried(r, { by }), ["grant-denied /by"], by);
  // one who delivered an earlier subject, and one who was only sent
  const more = started().candidate(NEXT).toGate();
  more.candidateSubject(OTHER, { role: "dev", actor: "first" }).candidateSubject().assess("low");
  more.sent({ role: "assessor", actor: "sent" }, "s-1", ["notes"]);
  more.proven().finish().decide();
  for (const by of ["first", "sent"])
    assert.deepEqual(tried(more, { by }), ["grant-denied /by"], by);
  assert.deepEqual(tried(more), []);
  // a verifier who was never sent
  const seen = atGate().proven(CHECKS);
  seen.evidence(PROMOTION_KINDS.review, AUDITOR, (e) => {
    e.artifactDigest = sha(seen.text);
    e.verifier = { actor: "looker", role: "code-auditor", hostId: "host-1" };
  });
  seen.finish().decide();
  assert.deepEqual(tried(seen, { by: "looker" }), ["grant-denied /by"]);
  assert.deepEqual(tried(seen), []);
});

test("NE18: a hand in the same text on another item is one in this candidate", () => {
  const first = passed();
  const second = first.twin("T-2", 100).candidate(NEXT).toGate();
  second.candidateSubject(undefined, { role: "dev", actor: "bringer" }).candidateSubject();
  second.sent({ role: "assessor", actor: "sent" }, "s-1", ["notes"]);
  second.evidence(PROMOTION_KINDS.review, AUDITOR, (e) => {
    e.artifactDigest = sha(second.text);
    e.verifier = { actor: "rita", role: "code-auditor", hostId: "host-1" };
  });
  first.s = second.s;
  for (const by of ["bringer", "sent", "rita"])
    assert.deepEqual(tried(first, { by }), ["grant-denied /by"], by);
  assert.deepEqual(tried(first), []);
  // and so is a hand on an earlier item, when the later one is approved
  const last = second.twin("T-3", 200).toPass(NEXT);
  for (const by of ["bringer", "sent", "rita"])
    assert.deepEqual(tried(last, { by }), ["grant-denied /by"], by);
  assert.deepEqual(tried(last), []);
  // whoever worked on another text has no hand in this one
  const other = passed();
  const adam = other
    .twin("T-2", 100)
    .candidate({ ...NEXT, author: "adam" })
    .toGate();
  adam.sent({ role: "assessor", actor: "sent" }, "s-1", ["notes"]);
  other.s = adam.s;
  assert.deepEqual(tried(other, { by: "sent" }), []);
});

test("NE18: a role, human and system are no names of a person", () => {
  const r = passed();
  for (const by of ["human", "system", "lead", "assessor"])
    assert.deepEqual(tried(r, { by }), ["grant-denied /by"], by);
});

test("NE19: a review by the author is refused, under any role", () => {
  for (const role of ["auditor", "code-auditor"]) {
    const r = started().toPass(NEXT, { role, actor: "eve" });
    assert.equal(r.passed, true);
    assert.deepEqual(tried(r), ["forged-attestation /review"], role);
  }
});

test("NE19: an author who only ran the checks did not review", () => {
  const r = passed();
  const actors = r.events("evidence.dispatched").map((d) => d.worker.actor as string);
  assert.ok(actors.length > 0);
  for (const author of new Set(actors.filter((a) => a !== AUDITOR.actor)))
    assert.deepEqual(tried(passed({ ...NEXT, author })), [], author);
});

test("NE20: a held-out run on a harness that the site does not pin opens no gate and is not approved", () => {
  const r = atGate().proven([...CHECKS.slice(1), PROMOTION_KINDS.review]);
  r.evidence(HELD_OUT, undefined, (e) =>
    Object.assign(e, { artifactDigest: sha(r.text), harnessDigest: OTHER }),
  );
  assert.throws(() => r.finish(), /harness that is not pinned/);
  assert.deepEqual(tried(r), ["stale-evidence /pass"]);
});

test("NE21: another text or digest than those of the candidate is refused", () => {
  const r = passed();
  const good = r.word().given;
  const wrong = "wrong-artifact /subject";
  assert.deepEqual(tried(r, { given: { ...good, text: `${good.text} ` } }), [wrong]);
  assert.deepEqual(tried(r, { given: { ...good, digest: OTHER } }), [wrong]);
  for (const given of [undefined, null, "x"])
    assert.deepEqual(tried(r, { given: given as never }), ["invalid-shape /given"]);
  // also when an approval is there, whose digest could stand in
  r.approve();
  assert.deepEqual(tried(r, { given: undefined as never }), ["invalid-shape /given"]);
});

test("NE21: a new candidate after the pass has no pass, and the old text is not the one of the item", () => {
  // the item stays open behind this gate
  const r = started({}, flowOf("experimentation")).toPass(NEXT);
  const { given } = r.word();
  r.candidate({ ...NEXT, author: "adam" });
  assert.deepEqual(tried(r), ["stale-evidence /pass"]);
  assert.deepEqual(tried(r, { given }), ["wrong-artifact /subject"]);
  // with the subject of the new text too
  r.candidateSubject(undefined, { role: "builder", actor: "agent-builder" });
  assert.deepEqual(tried(r), ["stale-evidence /pass"]);
});

test("NE21: another subject after the pass is refused", () => {
  const r = passed();
  r.candidateSubject(OTHER, AUDITOR);
  assert.ok(tried(r).includes("wrong-artifact /subject"));
  assert.ok(tried(r).includes("stale-evidence /evidence"));
});

test("NE22: evidence of another artifact than the text opens the gate and is not approved", () => {
  const r = started().candidate(NEXT).toGate().candidateSubject(OTHER).assess("low");
  for (const kind of [...CHECKS, PROMOTION_KINDS.review])
    r.evidence(kind, kind === PROMOTION_KINDS.review ? AUDITOR : undefined, (e) =>
      Object.assign(e, { artifactDigest: OTHER }),
    );
  r.finish().decide();
  assert.equal(r.passed, true);
  assert.deepEqual(tried(r), ["wrong-artifact /subject"]);
  // when the text gets the subject after the pass, the pass is still of the other artifact
  r.candidateSubject(undefined, AUDITOR);
  assert.ok(tried(r).includes("wrong-artifact /subject"));
});

test("NE23: each row that gets looser is named, and no other, and the message says which", () => {
  const r = passed(candidateOf(without("regression-test")));
  const row = "check:regression-test";
  const denied = ["grant-denied /rows"];
  assert.deepEqual(tried(r), denied);
  assert.match(messages(r.tryApprove()), /are not named: "check:regression-test"/);
  assert.deepEqual(tried(r, { rows: [row, "check:x"] }), denied);
  assert.match(messages(r.tryApprove({ rows: [row, "check:x"] })), /do not get looser: "check:x"/);
  assert.deepEqual(tried(r, { rows: [row, row] }), denied);
  assert.deepEqual(tried(r, { rows: row as never }), ["invalid-shape /rows"]);
  r.approve({ rows: [row] });
  assert.deepEqual(must(promotionBook(r.s)).approvals["T-1"]![0]!.rows, [row]);
  assert.deepEqual(tried(passed(), { rows: [row] }), denied);
});

test("NE23: the rows may be named in any order and are stored sorted; a new id has none", () => {
  const { practices, ...rest } = without("regression-test");
  const guidance = ["constraint", "choice"];
  const kept = practices.filter((p) => !guidance.includes(p.kind));
  const r = passed(candidateOf({ ...rest, practices: kept }));
  const { rows } = must(standing(r.s, "T-1", r.site, r.word().given));
  assert.ok(rows.length > 1, rows.join());
  assert.deepEqual(tried(r, { rows: rows.map(() => rows[0]!) }), ["grant-denied /rows"]);
  r.approve({ rows: [...rows].reverse() });
  assert.deepEqual(must(promotionBook(r.s)).approvals["T-1"]![0]!.rows, rows);
  assert.deepEqual(tried(passed(candidateOf({ ...BUG, id: "bug-fix-more" }))), []);
});

test("NE24: a text that a person rejected is not approved, whatever the gate says there or elsewhere", () => {
  const gone = "unsupported-transition /candidate";
  const r = atGate().proven().finish().decide("human", "reject");
  assert.deepEqual(tried(r), [gone, "stale-evidence /pass"]);

  const first = passed();
  const second = first.twin("T-2", 100).candidate(NEXT).toGate().candidateSubject().assess("low");
  second.proven().finish().decide("human", "reject");
  first.s = second.s;
  assert.deepEqual(tried(first), [gone]);
});

test("NE25: an edit, a rework, a change of the repository or of the config after the pass is refused", () => {
  const stale = "stale-evidence /evidence";
  const later: [string, (r: PromotionRun) => State][] = [
    ["an edit", (r) => editItem(r.s, "T-1", { acceptance: ["more"] }, "human", NOW)],
    ["a rework", (r) => appendEvent(r.s, "item.rework", "human", { id: "T-1" }, NOW)],
    ["the config", (r) => appendEvent(r.s, "config.changed", "human", {}, NOW)],
    [
      "the repository",
      (r) => {
        const change = { revision: "f".repeat(40), paths: ["a"], by: "human", now: NOW };
        return recordRepoChange(r.s, r.m, change).state;
      },
    ],
  ];
  for (const [name, change] of later) {
    const r = passed();
    r.s = change(r);
    assert.deepEqual(tried(r), [stale, stale, stale, stale], name);
  }
});

test("NE25: a site that pins another harness or drops a host does not know the pass", () => {
  const r = passed();
  const { harness } = r.site;
  for (const over of [
    { harness: { ...harness, heldOut: [OTHER] } },
    { harness: { ...harness, security: [HARNESS, OTHER] } },
    { trustedHosts: HOSTS.slice(1) },
    { gates: [{ id: "other", stage: "review" }] },
  ])
    assert.deepEqual(tried(r, {}, promotionSite(kanban, over)), ["stale-evidence /pass"]);
  assert.deepEqual(tried(r, {}, {} as never), ["invalid-shape /site"]);
  assert.deepEqual(refusals(standing(r.s, "T-1", null as never)), ["invalid-shape /site"]);
});

/** The gate of the site under options that leave out a check. */
const weaker = (own: PromotionSite) => {
  const options = promotionOptions(own);
  return { ...options, checks: options.checks.slice(0, 2) };
};
test("NE26: a gate passed with the plain methodology or under weaker options is no pass", () => {
  const plain = started({ methodology: (m) => m })
    .candidate(NEXT)
    .toGate()
    .candidateSubject();
  plain.assess("low").proven().finish();
  assert.equal(plain.events("gate.trusted").length, 0);
  assert.deepEqual(tried(plain), ["stale-evidence /pass"]);

  const gated = (m: ReturnType<typeof kanban.plain>, own: PromotionSite) => ({
    ...m,
    defaultStages: (c: unknown) => withPromotion(m, own).defaultStages(c),
  });
  const weak = passed(NEXT, {
    methodology: (m, own) => withTrustedEvidence(gated(m, own), weaker(own)),
  });
  assert.equal(weak.events("gate.trusted").length, 1);
  assert.deepEqual(tried(weak), ["stale-evidence /pass"]);
  // beside the pass of the site it hides nothing, whichever of the two was written last
  const both = passed(NEXT, {
    methodology: (m, own) => withTrustedEvidence(withPromotion(m, own), weaker(own)),
  });
  assert.equal(both.events("gate.trusted").length, 2);
  assert.deepEqual(tried(both), []);
});

test("NE26: a pass of another item, without reports or of a report that is not there does not count", () => {
  const r = passed();
  const event = r.s.events.find((e: Loose) => e.type === "gate.trusted")!;
  const edited = (over: Loose): State => ({
    ...r.s,
    events: r.s.events.map((e) =>
      e === event ? { ...e, payload: { ...(e.payload as Loose), ...over } } : e,
    ),
  });
  for (const [over, expected] of [
    [{ item: "T-9" }, "stale-evidence /pass"],
    [{ reports: [] }, "stale-evidence /pass"],
    [{ reports: undefined }, "stale-evidence /pass"],
    [{ gate: 1 }, "stale-evidence /pass"],
    [{ subject: null }, "wrong-artifact /subject"],
    [{ reports: ["x"] }, "stale-evidence /evidence"],
  ] as [Loose, string][]) {
    const s = edited(over);
    assert.deepEqual(refusals(approveCandidate(s, r.word(), r.site, NOW)), [expected]);
  }
  // an event of another type that says the same
  const said = r.s.events.map((e) => (e === event ? { ...e, type: "gate.said" } : e));
  const other = approveCandidate({ ...r.s, events: said }, r.word(), r.site, NOW);
  assert.deepEqual(refusals(other), ["stale-evidence /pass"]);
});

test("a candidate whose base is not active any more is refused at the approval", () => {
  // T-2 brings version 3 on the same base and becomes active first
  const first = passed();
  const three = candidateOf({ ...NEXT.profile, version: 3 });
  const second = first.twin("T-2", 100).toPass(three).approve();
  const book = must(promotionBook(second.s));
  const { profile, author } = three;
  const approval = book.approvals["T-2"]![0]!;
  const act: Act = {
    act: "activate",
    id: "bug-fix",
    from: "bug-fix@1",
    to: "bug-fix@3",
    item: "T-2",
    approval: approval.seq,
    version: { profile, checks: {}, instructions: [], digest: approval.digest, author },
    seq: second.s.events.at(-1)!.seq + 1,
    at: NOW,
  };
  first.s = deepFreeze(
    writeExt(appendEvent(second.s, "promotion.activate", "kk", act, NOW), PROMOTION_KEY, {
      ...book,
      acts: [...book.acts, act],
    }),
  );
  assert.deepEqual(tried(first), ["stale-evidence /base"]);
});

test("a dropped item is not approved, though its gate was passed", () => {
  const r = started({}, flowOf("experimentation")).toPass(NEXT);
  assert.deepEqual(tried(r), []);
  r.s = moveItem(r.s, r.id, { status: "dropped" }, "human", NOW);
  assert.deepEqual(tried(r), ["unsupported-transition /item/status"]);
});

test("an item without a candidate, a broken book, and a bad name, reason or time are refused", () => {
  const r = passed();
  for (const item of ["T-9", "toString", 1])
    assert.deepEqual(tried(r, { item: item as string }), ["unknown-key /item"]);
  assert.deepEqual(tried(r, { by: "a\nb" }), ["invalid-shape /by"]);
  assert.deepEqual(tried(r, { by: undefined as never }), ["invalid-shape /by"]);
  assert.deepEqual(tried(r, { reason: "" }), ["invalid-shape /reason"]);
  for (const now of ["today", "2026-13-41T09:00:00.000Z"])
    assert.deepEqual(refusals(approveCandidate(r.s, r.word(), r.site, now)), [
      "invalid-shape /now",
    ]);
  const getter = Object.defineProperty(r.word(), "by", { get: () => "kk", enumerable: true });
  assert.ok(refusals(approveCandidate(r.s, getter, r.site, NOW)).length);
  assert.deepEqual(refusals(standing(r.s, "T-1", r.site)), ["wrong-artifact /subject"]);
  const book = readExt(r.s, PROMOTION_KEY) as Loose;
  const cut = { ...r, s: writeExt(r.s, PROMOTION_KEY, { ...book, candidates: {} }) };
  assert.match(refusals(approveCandidate(cut.s, r.word(), r.site, NOW))[0]!, /\/events\//);
  const lost = writeExt(r.s, "adlc-evidence", undefined);
  // `standing` refuses by itself: the activation asks it too
  assert.match(refusals(standing(lost, "T-1", r.site, r.word().given))[0]!, / \/events\//);
  const torn = appendEvent(r.s, "repo.changed", "human", {}, NOW);
  assert.deepEqual(refusals(standing(torn, "T-1", r.site, r.word().given)), [
    `invalid-shape /events/${torn.events.at(-1)!.seq}`,
  ]);
});

test("NE8: after a real approval no other candidate is recorded for the item", () => {
  const r = started({}, flowOf("experimentation")).toPass(NEXT).approve();
  const input = { item: r.id, candidate: { ...NEXT, author: "adam" }, by: "kk" };
  assert.deepEqual(refusals(recordCandidate(r.s, input, NOW)), ["unsupported-transition /item"]);
});
