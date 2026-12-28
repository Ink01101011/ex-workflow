import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Checked, Digest } from "../common/adlc/types.ts";
import { drive } from "../methodologies/drive/index.ts";
import { methodologyFactory } from "../registry.ts";
import { revokeApproval, type RevocationInput } from "./profile-approval-revoke.ts";
import { standing } from "./profile-approval.ts";
import { promotionBook } from "./profile-candidate.ts";
import { candidateView } from "./profile-impact.ts";
import { candidateOf, nextOf, PromotionRun } from "./profile-promotion.fixtures.ts";
import { bindingOf, must, NOW, site } from "./profiles.fixtures.ts";
import { activateCandidate } from "./profile-versions.ts";

const { flowOf, example } = site(methodologyFactory, drive, readFileSync);
const sha = (text: string): Digest => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const kanban = flowOf("kanban");
const NEXT = candidateOf(
  nextOf(example("bug-fix"), [{ kind: "constraint", text: "Say what broke." }]),
);
const LATER = "2026-12-29T00:00:00.000Z";

const refusals = (r: Checked<unknown>): string[] =>
  r.ok ? [] : r.rejections.map((x) => `${x.code} ${x.path}`);
const messages = (r: Checked<unknown>): string =>
  r.ok ? "" : r.rejections.map((x) => x.message).join("\n");
const approved = () => new PromotionRun(kanban, sha).baseline().toPass(NEXT).approve();
const lastOf = (r: PromotionRun) => must(promotionBook(r.s)).approvals[r.id]!.at(-1)!.seq;
const word = (r: PromotionRun, over: Partial<RevocationInput> = {}): RevocationInput => ({
  item: r.id,
  approval: lastOf(r),
  by: "ann",
  reason: "one case was missed",
  ...over,
});
const back = (r: PromotionRun, over: Partial<RevocationInput> = {}, now = NOW) =>
  revokeApproval(r.s, word(r, over), now);
const activation = (r: PromotionRun) =>
  activateCandidate(r.s, { item: r.id, binding: bindingOf(kanban) }, r.site, NOW);

test("NE27: an approval that a person took back activates nothing, and book and log say who and why", () => {
  const r = approved();
  const before = r.s;
  assert.ok(activation(r).ok);
  r.s = must(back(r));
  const entry = {
    approval: lastOf(r),
    by: "ann",
    reason: "one case was missed",
    seq: before.events.at(-1)!.seq + 1,
    at: NOW,
  };
  assert.deepEqual(must(promotionBook(r.s)).revocations, { "T-1": [entry] });
  const { type, by, payload } = r.s.events.at(-1)!;
  assert.deepEqual([type, by, payload], ["candidate.revoked", "ann", { item: "T-1", ...entry }]);
  assert.equal(r.s.events.length, before.events.length + 1);
  for (const refused of [activation(r), standing(r.s, r.id, r.site)]) {
    assert.deepEqual(refusals(refused), ["grant-denied /approval"]);
    assert.match(messages(refused), /"ann" took .* back: "one case was missed"/);
  }
  assert.equal(must(candidateView(r.s, r.id, r.site)), "stale");
});

test("NE27: the author may take an approval back, and so may whoever gave it", () => {
  for (const by of ["eve", "kk"]) {
    const r = approved();
    assert.deepEqual(refusals(back(r, { by })), [], by);
  }
});

test("NE27: taken back by no person, without a reason, for another approval or none", () => {
  const r = approved();
  const cases: [Partial<Record<keyof RevocationInput | "force", unknown>>, string][] = [
    [{ by: "human" }, "grant-denied /by"],
    [{ by: "system" }, "grant-denied /by"],
    [{ by: Object.keys(r.s.roles)[0] }, "grant-denied /by"],
    [{ by: "" }, "invalid-shape /by"],
    [{ reason: "" }, "invalid-shape /reason"],
    [{ approval: lastOf(r) - 1 }, "stale-evidence /approval"],
    [{ approval: String(lastOf(r)) }, "invalid-shape /approval"],
    [{ item: "T-9" }, "unknown-key /item"],
    [{ item: "toString" }, "unknown-key /item"],
    [{ force: true }, "unknown-key /force"],
  ];
  for (const [over, expected] of cases)
    assert.deepEqual(refusals(back(r, over as never)), [expected], JSON.stringify(over));
  assert.deepEqual(refusals(back(r, {}, "today")), ["invalid-shape /now"]);
  assert.deepEqual(refusals(revokeApproval(r.s, null as never, NOW)), ["invalid-shape /"]);
  const book = r.s.ext!["adlc-promotion"] as object;
  const broken = { ...r.s, ext: { ...r.s.ext, "adlc-promotion": { ...book, acts: [] } } };
  assert.ok(!revokeApproval(broken as never, word(r), NOW).ok);
});

test("NE27: the same again changes nothing, another person cannot take it back a second time", () => {
  const r = approved();
  const input = word(r);
  r.s = must(back(r));
  assert.equal(must(revokeApproval(r.s, input, LATER)), r.s);
  assert.deepEqual(refusals(back(r, { by: "bob" })), ["unsupported-transition /approval"]);
});

test("NE27: after the activation the way back is the rollback, and the refusal says so", () => {
  const r = approved();
  r.s = must(activation(r)).state;
  assert.deepEqual(refusals(back(r)), ["unsupported-transition /item"]);
  assert.match(messages(back(r)), /rollBack/);
});

test("NE27: a new approval needs a screen that shows the withdrawal", () => {
  const r = approved();
  const old = r.word();
  r.s = must(back(r));
  const { seq } = must(promotionBook(r.s)).revocations!["T-1"]![0]!;
  // the call of before, sent again, and a screen that shows another withdrawal
  assert.deepEqual(refusals(r.tryApprove(old)), ["grant-denied /given/revocation"]);
  assert.match(messages(r.tryApprove(old)), new RegExp(`"ann" .*"one case was missed".*${seq}`));
  const seen = (revocation: unknown) => ({ given: { ...old.given, revocation } as never });
  for (const other of [seq - 1, String(seq), null])
    assert.deepEqual(refusals(r.tryApprove(seen(other))), ["grant-denied /given/revocation"]);
  r.approve(seen(seq));
  assert.ok(activation(r).ok);
  // the same approval again
  assert.equal(must(r.tryApprove(seen(seq))), r.s);
  // the first one stays taken back, whoever says it again
  const first = { ...word(r), approval: must(promotionBook(r.s)).approvals["T-1"]![0]!.seq };
  assert.equal(must(revokeApproval(r.s, first, LATER)), r.s);
  assert.ok(activation(r).ok);
  // and the second one can be taken back too
  r.s = must(back(r));
  assert.deepEqual(refusals(activation(r)), ["grant-denied /approval"]);
  assert.deepEqual(refusals(r.tryApprove(seen(seq))), ["grant-denied /given/revocation"]);
});

test("NE27: a withdrawal on another item with this text has to be seen too", () => {
  const r = approved();
  const word1 = word(r);
  r.s = must(back(r));
  const { seq } = r.s.events.at(-1)!;
  const two = r.twin("T-2", 200).toPass(NEXT);
  const seen = (revocation: number) => ({ given: { ...two.word().given, revocation } });
  assert.deepEqual(refusals(two.tryApprove()), ["grant-denied /given/revocation"]);
  assert.match(messages(two.tryApprove()), new RegExp(`"ann" .*missed.* on item "T-1".*${seq}`));
  assert.deepEqual(refusals(two.tryApprove(seen(seq - 1))), ["grant-denied /given/revocation"]);
  two.approve(seen(seq));
  // it stands, and was given after the withdrawal: a repeated call changes nothing
  assert.equal(must(two.tryApprove()), two.s);
  // the last one counts, wherever it was
  two.s = must(back(two));
  const last = two.s.events.at(-1)!.seq;
  r.s = two.s;
  assert.deepEqual(refusals(r.tryApprove({ given: { ...r.word().given, revocation: seq } })), [
    "grant-denied /given/revocation",
  ]);
  r.approve({ given: { ...r.word().given, revocation: last } });
  assert.equal(must(revokeApproval(r.s, word1, LATER)), r.s);
  // also when it is on the item that had the first one
  r.s = must(back(r));
  const third = r.s.events.at(-1)!.seq;
  const by = (revocation: number) => ({ given: { ...r.word().given, revocation } });
  assert.deepEqual(refusals(r.tryApprove(by(last))), ["grant-denied /given/revocation"]);
  assert.ok(r.tryApprove(by(third)).ok);
  // another text was never taken back
  const other = r.twin("T-3", 300).toPass({ ...NEXT, author: "adam" });
  assert.deepEqual(refusals(other.tryApprove()), []);
});

test("NE27: an approval of before a withdrawal on another item has not seen it", () => {
  const r = approved();
  const two = r.twin("T-2", 200).toPass(NEXT).approve();
  r.s = two.s;
  two.s = must(back(r));
  assert.deepEqual(refusals(two.tryApprove({ by: "ann" })), ["grant-denied /given/revocation"]);
  // the approval itself was not taken back, and stands
  assert.deepEqual(refusals(standing(two.s, "T-2", two.site)), []);
});

test("NE27: a withdrawal that was never there is not named", () => {
  const r = new PromotionRun(kanban, sha).baseline().toPass(NEXT);
  const given = { ...r.word().given, revocation: 7 };
  assert.deepEqual(refusals(r.tryApprove({ given })), ["grant-denied /given/revocation"]);
});

test("NE30: a withdrawal and an activation at once: the one stored first wins", () => {
  const r = approved();
  const taken = must(back(r));
  const active = must(activation(r)).state;
  r.s = taken;
  assert.deepEqual(refusals(activation(r)), ["grant-denied /approval"]);
  r.s = active;
  assert.deepEqual(refusals(back(r)), ["unsupported-transition /item"]);
});
