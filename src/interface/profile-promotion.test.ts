import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Digest } from "../common/adlc/types.ts";
import { recordRepoChange } from "../common/context/repo-change.ts";
import { PROMOTION_KEY } from "../common/profiles/promotion.ts";
import { WorkflowError } from "../core/errors.ts";
import { dropItem } from "../core/items/drop.ts";
import { releaseItem } from "../core/items/release.ts";
import { init } from "../core/methodology.ts";
import { appendEvent } from "../core/state.ts";
import { drive } from "../methodologies/drive/index.ts";
import { methodologyFactory } from "../registry.ts";
import { PROMOTION_KINDS, promotionOptions, withPromotion } from "./profile-promotion.ts";
import {
  candidateOf,
  CHECKS,
  nextOf,
  PromotionRun,
  promotionSite,
  type PromotionSetup,
} from "./profile-promotion.fixtures.ts";
import { AUDITOR, GATE, HARNESS, HOSTS, NOW, site, type Flow } from "./profiles.fixtures.ts";
import { withTrustedEvidence } from "./trusted-evidence.ts";

type Loose = Record<string, any>;
const { FLOWS, flowOf } = site(methodologyFactory, drive, readFileSync);
const sha = (text: string): Digest => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const OTHER = `sha256:${"9".repeat(64)}` as Digest;
const KINDS = [...CHECKS, PROMOTION_KINDS.review];

/** The item at the gate with its candidate and its subject, at the lowest risk. */
const ready = (flow: Flow, setup: PromotionSetup = {}) =>
  new PromotionRun(flow, sha, setup)
    .baseline()
    .candidate(candidateOf(nextOf(flow.examples[0]!)))
    .toGate()
    .candidateSubject()
    .assess("low");
const code = (e: unknown) => e instanceof WorkflowError && e.code;
/** The gate lets nothing through: completing is refused, or a person cannot approve. */
const refused = (r: PromotionRun, name: string) => {
  assert.throws(
    () => r.finish().decide(),
    (e) => ["gate-unmet", "rule-violation"].includes(String(code(e))),
    name,
  );
  assert.equal(r.passed, false, name);
};

for (const flow of FLOWS) {
  test(`NE13: ${flow.name}: at low risk each of the four kinds is asked for, and a person`, () => {
    for (const missing of KINDS)
      refused(ready(flow).proven(KINDS.filter((k) => k !== missing)), `without ${missing}`);
    const r = ready(flow).proven().finish();
    assert.equal(r.item.status, "awaiting_human");
    assert.equal(r.passed, false);
    r.decide();
    assert.equal(r.passed, true);
    assert.equal(r.events("gate.trusted").length, 1);
  });

  test(`NE14: ${flow.name}: a role with the right to approve the gate cannot open it at low`, () => {
    const r = ready(flow).proven().finish();
    assert.throws(() => r.decide("lead"), WorkflowError);
    assert.equal(r.passed, false);
  });
}

const kanban = flowOf("kanban");
/** Good evidence of all kinds but one, which is changed. */
const oneBad = (kind: string, change: (e: Loose) => void, setup: PromotionSetup = {}) => {
  const r = ready(kanban, setup).proven(KINDS.filter((k) => k !== kind));
  const who = kind === PROMOTION_KINDS.review ? AUDITOR : undefined;
  return r.evidence(kind, who, (e) => {
    e.artifactDigest = sha(r.text);
    change(e);
  });
};
for (const kind of KINDS)
  test(`NE13: ${kind} that did not succeed does not count`, () => {
    for (const result of ["failed", "inconclusive"])
      refused(
        oneBad(kind, (e) => (e.result = result)),
        result,
      );
    // the same way with a good result opens the gate
    assert.equal(
      oneBad(kind, () => {})
        .finish()
        .decide().passed,
      true,
    );
  });

for (const [kind, key] of [
  [PROMOTION_KINDS.heldOut, "heldOut"],
  [PROMOTION_KINDS.regression, "regression"],
  [PROMOTION_KINDS.security, "security"],
] as const)
  test(`NE13: ${kind} counts only from the harness that the site pins`, () => {
    refused(
      oneBad(kind, (e) => (e.harnessDigest = OTHER)),
      "another harness in the run",
    );
    const pinned = promotionSite(kanban);
    const moved = { ...pinned, harness: { ...pinned.harness, [key]: [OTHER] } };
    refused(ready(kanban, { site: moved }).proven(), "another harness at the site");
  });

test("NE13: evidence from a host that the site does not name, or that is stale, does not count", () => {
  const other = promotionSite(kanban, { trustedHosts: HOSTS.slice(1) });
  refused(ready(kanban, { site: other }).proven(), "another host");
  const r = ready(kanban).proven();
  r.s = recordRepoChange(r.s, r.m, {
    revision: "f".repeat(40),
    paths: ["a"],
    by: "human",
    now: NOW,
  }).state;
  refused(r, "the repository moved");
  const again = ready(kanban).proven();
  again.candidate(candidateOf(nextOf(kanban.examples[0]!), { author: "adam" })).candidateSubject();
  refused(again, "another candidate");
});

for (const flow of FLOWS)
  test(`NE17: ${flow.name}: a look that is out keeps the gate shut, and its report can still come`, () => {
    const kinds = [PROMOTION_KINDS.heldOut];
    const r = ready(flow).proven();
    const { worker } = r;
    r.sent(worker, "b-1", kinds).finish();
    assert.equal(r.item.status, "awaiting_human");
    const waits = r.s;
    assert.throws(
      () => r.decide(),
      (e) =>
        code(e) === "gate-unmet" &&
        /"run-1\/d-1\/b-1" on item "[^"]+" was sent for "held-out"/.test((e as Error).message),
    );
    // nothing was written: the question is there, and the failed report is stored
    assert.equal(r.s, waits);
    r.ended("b-1", "failed", { kinds, result: "failed" });
    assert.throws(() => r.decide(), /held-out/);
    // a person can say no at any time
    r.s = waits;
    r.decide("human", "reject");
    assert.equal(r.passed, false);
    // it is lost: its end is recorded, and a new look brings what it did not
    r.s = waits;
    r.ended("b-1", "crashed", { kinds });
    r.ended("b-2", "succeeded", { kinds, result: "succeeded" }).decide();
    assert.equal(r.passed, true);
  });

test("NE17: a look that is out on another item with the text keeps the gate shut too", () => {
  const r = ready(kanban).proven().finish();
  const other = r.twin("T-2", 100).candidate(candidateOf(nextOf(kanban.examples[0]!)));
  other.next().sent(AUDITOR, "b-1", [PROMOTION_KINDS.heldOut]);
  r.s = other.s;
  assert.throws(() => r.decide(), /b-1" on item "T-2"/);
});

test("NE17: the gate says the way that works: an end to store, or a new text when the item is closed", () => {
  const r = ready(kanban).proven().finish();
  const text = candidateOf(nextOf(kanban.examples[0]!));
  const other = r.twin("T-2", 100).candidate(text).toGate().candidateSubject();
  other.sent(AUDITOR, "b-1", [PROMOTION_KINDS.heldOut]);
  const fixOf = () => {
    try {
      r.decide();
    } catch (e) {
      const { fix, message } = e as WorkflowError;
      assert.ok(message.endsWith(fix), message);
      return fix;
    }
    return assert.fail("the gate opened");
  };
  // its own item is open as long as the gate is shut
  r.sent(r.worker, "a-1", [PROMOTION_KINDS.heldOut]);
  assert.match(fixOf(), /the end of run "run-1\/d-1\/a-1" on item "T-1".*crashed/);
  assert.doesNotMatch(fixOf(), /closed/);
  r.s = other.s;
  assert.match(fixOf(), /the end of run "run-1\/d-1\/b-1" on item "T-2".*crashed/);
  assert.doesNotMatch(fixOf(), /higher version/);
  const gone = { item: "T-2", by: "human", reason: "its host is gone" };
  const dropped = dropItem(releaseItem(r.s, r.m, gone, NOW).state, r.m, gone, NOW).state;
  r.s = dropped;
  assert.match(fixOf(), /"T-2" is closed.*new text, such as a higher version, on a new item/);
  assert.doesNotMatch(fixOf(), /the end of run|crashed/);
  // one of each: the open one, which comes first, is no way on
  r.sent(r.worker, "a-2", [PROMOTION_KINDS.heldOut]);
  assert.match(fixOf(), /new text/);
  assert.doesNotMatch(fixOf(), /the end of run/);
});

test("NE17: a gate that the policy of the runtime opens around it asks for the looks too", () => {
  const around: PromotionSetup["methodology"] = (plain, own) =>
    withTrustedEvidence(withPromotion(plain, own), promotionOptions(own));
  const r = ready(kanban, { methodology: around }).proven();
  r.sent(r.worker, "b-1", [PROMOTION_KINDS.heldOut]).finish();
  assert.throws(() => r.decide(), /b-1/);
});

test("NE17: what the methodology writes after a pass does not hide it", () => {
  const talks: PromotionSetup["methodology"] = (plain, own) =>
    withPromotion(
      {
        ...plain,
        afterDecide: (state, entry, _d, by, _n, now) =>
          appendEvent(state, "item.note", by, { id: entry.item }, now),
      },
      own,
    );
  const r = ready(kanban, { methodology: talks }).proven();
  r.sent(r.worker, "b-1", [PROMOTION_KINDS.heldOut]).finish();
  assert.throws(() => r.decide(), /b-1/);
});

test("NE9, NE17: with a book that cannot be read no gate opens; an item without a candidate has no looks", () => {
  const r = ready(kanban).proven().finish();
  const broken = structuredClone(r.s) as Loose;
  broken.ext[PROMOTION_KEY].candidates["T-1"][0].by = "somebody";
  r.s = broken as typeof r.s;
  assert.throws(
    () => r.decide(),
    (e) => code(e) === "gate-unmet" && /cannot be read/.test((e as Error).message),
  );
  const text = sha("an ordinary piece of work");
  const plain = new PromotionRun(kanban, sha).baseline().toGate().candidateSubject(text);
  for (const kind of KINDS)
    plain.evidence(kind, kind === PROMOTION_KINDS.review ? AUDITOR : undefined, (e) =>
      Object.assign(e, { artifactDigest: text }),
    );
  plain.assess("low").finish().decide();
  assert.equal(plain.passed, true);
});

test("NE15: a site that leaves something out, or has more, is refused", () => {
  const good = promotionSite(kanban);
  const wrong: [string, (s: Loose) => unknown][] = [
    ["no object", () => null],
    ["a function", (s) => (s.gates = () => 1)],
    ["a key more", (s) => (s.score = 1)],
    ["no gates", (s) => delete s.gates],
    ["empty gates", (s) => (s.gates = [])],
    ["gates as a text", (s) => (s.gates = GATE)],
    ["a gate as a text", (s) => (s.gates = [GATE])],
    ["a gate without a stage", (s) => delete s.gates[0].stage],
    ["a gate that is no id", (s) => (s.gates[0].id = "a b")],
    ["a stage that is no id", (s) => (s.gates[0].stage = "")],
    ["a gate with a key more", (s) => (s.gates[0].optional = true)],
    ["one gate on two stages", (s) => s.gates.push({ id: GATE, stage: "dev" })],
    ["two gates on one stage", (s) => s.gates.push({ id: "x", stage: "review" })],
    ["no hosts", (s) => delete s.trustedHosts],
    ["empty hosts", (s) => (s.trustedHosts = [])],
    ["no harness", (s) => delete s.harness],
    ["a harness more", (s) => (s.harness.score = [HARNESS])],
    ...["heldOut", "regression", "security"].flatMap((key): [string, (s: Loose) => unknown][] => [
      [`no ${key}`, (s) => delete s.harness[key]],
      [`empty ${key}`, (s) => (s.harness[key] = [])],
      [`${key} without a digest`, (s) => (s.harness[key] = ["x"])],
    ]),
  ];
  for (const [name, change] of wrong) {
    const s = structuredClone(good) as Loose;
    const given = name === "no object" ? null : (change(s), s);
    for (const use of [
      () => promotionOptions(given as never),
      () => withPromotion(kanban.plain(), given as never),
    ])
      assert.throws(use, (e) => code(e) === "invalid-input", name);
  }
});

test("NE15: the gate stands on a stage that is there and has no other gate", () => {
  const start = (flow: Flow, gates: { id: string; stage: string }[], plain = flow.plain()) => {
    const methodology = withPromotion(plain, promotionSite(flow, { gates }));
    return init({ methodology, config: flow.config, now: NOW }).state;
  };
  const refuses = (run: () => unknown, words: RegExp) =>
    assert.throws(run, (e) => code(e) === "invalid-input" && words.test((e as Error).message));
  refuses(() => start(kanban, [{ id: GATE, stage: "nowhere" }]), /unknown stage/);
  const has = (id: string) => {
    const plain = kanban.plain();
    return {
      ...plain,
      defaultStages: (c: unknown) =>
        plain.defaultStages(c).map((s) =>
          s.id === "review"
            ? {
                ...s,
                gate: {
                  id,
                  requires: [],
                  evidence: ["own"],
                  onFail: { action: "block" as const },
                },
              }
            : s,
        ),
    };
  };
  refuses(() => start(kanban, [{ id: GATE, stage: "review" }], has("own")), /has the gate "own"/);
  refuses(() => start(kanban, [{ id: "own", stage: "dev" }], has("own")), /has the gate "own"/);
  const phases = {
    phases: [
      {
        id: "requirements",
        gate: { id: GATE, requires: ["human"], evidence: [], onFail: { action: "block" } },
      },
    ],
  };
  const waterfall = { ...flowOf("waterfall"), config: phases };
  refuses(() => start(waterfall, [{ id: GATE, stage: "review" }]), /gate of a phase/);
  // a gate that is there keeps what it asks
  const own = start(kanban, [{ id: "own", stage: "review" }], has("own"));
  assert.deepEqual(own.stages.find((s) => s.id === "review")!.gate!.evidence, ["own"]);
});

test("the settings are the same for every site but digests, hosts and stages, and are a copy", () => {
  const given = promotionSite(kanban);
  const options = promotionOptions(given);
  assert.deepEqual(options, {
    gates: [GATE],
    checks: CHECKS.map((kind) => ({ kind, harness: [HARNESS] })),
    review: { kind: "candidate-review" },
    trustedHosts: HOSTS,
    highRisk: { levels: ["low", "medium", "high", "critical"], requires: ["human"] },
  });
  options.trustedHosts.push("other");
  options.checks[0]!.harness.push(OTHER);
  assert.deepEqual(given, promotionSite(kanban));
});
