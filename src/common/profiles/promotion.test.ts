import { test } from "node:test";
import assert from "node:assert/strict";
import type { LogEvent } from "../adlc/evidence-book.ts";
import { sampleProfile } from "./fixtures.ts";
import { harnessOf, presentOf, readPromotionBook, versionsOf } from "./promotion.ts";

type Loose = Record<string, any>;
const AT = "2026-12-28T09:00:00.000Z";
const digest = (c: string) => `sha256:${c.repeat(64)}`;
const profile = (id: string, version: number) => sampleProfile({ id, version });
const old = (id: string, version: number, c: string) => ({
  profile: profile(id, version),
  checks: {},
  instructions: [],
  digest: digest(c),
  author: null,
});
const WORD = { by: "kk", reason: "it is better" };

/**
 * a@1 and b@1 run, T-1 brings a@2, T-2 brings a new c@1; a goes back to 1 with a@2
 * withdrawn, and c is taken out and removed.
 */
const sample = (): Loose => {
  const base = { ref: "a@1", digest: digest("1"), since: 2 };
  const candidate = (id: string, version: number, checks: Loose = {}) => ({
    v: 1,
    profile: {
      ...profile(id, version),
      practices: [
        { kind: "check", evidence: "test-run" },
        ...Object.keys(checks).map((evidence) => ({ kind: "check", evidence })),
      ],
    },
    ...(Object.keys(checks).length ? { checks } : {}),
    author: "eve",
    origin: { kind: "person", ref: "kk" },
  });
  const two = candidate("a", 2, { lint: [digest("e")] });
  const three = candidate("c", 1);
  const approval = (of: number, seq: number, c: string, on: Loose | null) => ({
    candidate: of,
    digest: digest(c),
    base: on,
    pass: seq - 1,
    reports: ["r-1"],
    ...WORD,
    rows: on ? ["acceptance", "check:x"] : [],
    seq,
    at: AT,
  });
  const activate = (c: Loose, item: string, of: number, seq: number, d: string, from: unknown) => ({
    act: "activate",
    id: c.profile.id,
    from,
    to: `${c.profile.id}@${c.profile.version}`,
    item,
    approval: of,
    version: {
      profile: c.profile,
      checks: c.checks ?? {},
      instructions: [],
      digest: digest(d),
      author: "eve",
    },
    seq,
    at: AT,
  });
  return {
    version: 1,
    candidates: {
      "T-1": [
        { candidate: { ...two, author: "adam" }, base, by: "kk", seq: 3, at: AT },
        { candidate: two, base, by: "kk", seq: 4, at: AT },
      ],
      "T-2": [{ candidate: three, base: null, by: "kk", seq: 5, at: AT }],
    },
    approvals: { "T-1": [approval(4, 8, "2", base)], "T-2": [approval(5, 9, "3", null)] },
    acts: [
      {
        act: "baseline",
        versions: [old("a", 1, "1"), old("b", 1, "b"), old("b", 2, "c")],
        active: ["a@1", "b@1"],
        harness: { "test-run": [digest("d")] },
        ...WORD,
        seq: 2,
        at: AT,
      },
      activate(two, "T-1", 8, 10, "2", "a@1"),
      activate(three, "T-2", 9, 11, "3", null),
      {
        act: "rollback",
        id: "a",
        from: "a@2",
        to: "a@1",
        ...WORD,
        rows: ["check:lint"],
        withdraw: true,
        seq: 12,
        at: AT,
      },
      {
        act: "rollback",
        id: "c",
        from: "c@1",
        to: null,
        ...WORD,
        rows: [],
        withdraw: false,
        seq: 14,
        at: AT,
      },
      { act: "withdraw", ref: "b@2", ...WORD, seq: 15, at: AT },
      { act: "remove", ref: "c@1", ...WORD, seq: 16, at: AT },
    ],
  };
};
const logOf = (b: Loose): LogEvent[] => {
  const out: LogEvent[] = [{ type: "item.added", seq: 1, payload: null }];
  for (const [part, type] of [
    ["candidates", "candidate.recorded"],
    ["approvals", "candidate.approved"],
    ["revocations", "candidate.revoked"],
  ] as const)
    for (const [item, records] of Object.entries<Loose[]>(b[part] ?? {}))
      for (const r of records) out.push({ type, seq: r.seq, payload: { item, ...r } });
  for (const a of b.acts) out.push({ type: `promotion.${a.act}`, seq: a.seq, payload: a });
  return out;
};
const problems = (value: unknown, log: LogEvent[]): string[] => {
  const r = readPromotionBook(value, log);
  return r.ok ? [] : r.rejections.map((x) => `${x.code} ${x.path}`);
};
/** The refusals of a book that was changed together with its log. */
const changed = (change: (b: Loose) => void): string[] => {
  const b = structuredClone(sample());
  change(b);
  let log: LogEvent[] = [];
  try {
    log = logOf(b);
  } catch {
    // no records to write a log from
  }
  return problems(b, log);
};
const good = () => {
  const r = readPromotionBook(sample(), logOf(sample()));
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
};

test("a book with all five acts that agrees with its log is read as a copy; none is an empty one", () => {
  const b = sample();
  const r = readPromotionBook(b, logOf(b));
  assert.deepEqual(r, { ok: true, value: b });
  assert.ok(r.ok && r.value.acts !== b.acts);
  assert.deepEqual(readPromotionBook(undefined, [{ type: "item.added", seq: 1, payload: {} }]), {
    ok: true,
    value: { version: 1, candidates: {}, approvals: {}, acts: [] },
  });
});

test("the acts say what is present, what is in the set and which harnesses count", () => {
  const book = good();
  const { version, ...a } = presentOf(book, "a")!;
  assert.deepEqual(a, { ref: "a@1", digest: digest("1"), since: 12 });
  assert.equal(version.author, null);
  assert.equal(presentOf(book, "b")!.since, 2);
  assert.equal(presentOf(book, "c"), undefined);
  assert.equal(presentOf(book, "toString"), undefined);
  assert.deepEqual(
    versionsOf(book).map((v) => [
      `${v.version.profile.id}@${v.version.profile.version}`,
      v.active,
      v.withdrawn,
    ]),
    [
      ["a@1", true, false],
      ["a@2", false, true],
      ["b@1", true, false],
      ["b@2", false, true],
    ],
  );
  assert.deepEqual(harnessOf(book), { "test-run": [digest("d")], lint: [digest("e")] });
  const gone = sample();
  gone.acts.push({ act: "remove", ref: "a@2", ...WORD, seq: 17, at: AT });
  const r = readPromotionBook(gone, logOf(gone));
  assert.ok(r.ok);
  assert.deepEqual(Object.keys(harnessOf(r.value)), ["test-run"]);
});

const act = (n: number, over: Loose) => (b: Loose) => Object.assign(b.acts[n], over);
const own = (part: string, item: string, over: Loose) => (b: Loose) =>
  Object.assign(b[part][item].at(-1), over);
const SHAPE: [string, (b: Loose) => void, string][] = [
  ["another version of the book", (b) => (b.version = 2), "/book/version"],
  ["no candidates", (b) => delete b.candidates, "/book/candidates"],
  ["approvals as a list", (b) => (b.approvals = []), "/book/approvals"],
  ["acts as an object", (b) => (b.acts = {}), "/book/acts"],
  ["an item without a record", (b) => (b.candidates["T-3"] = []), "/book/candidates/T-3"],
  [
    "an item id that is none",
    (b) => (b.candidates["T 3"] = b.candidates["T-1"]),
    "/book/candidates",
  ],
  ["a record that is no object", (b) => (b.candidates["T-1"][0] = 1), "/book/candidates/T-1/0"],
  [
    "a candidate with a score",
    (b) => (b.candidates["T-2"][0].candidate.score = 1),
    "/book/candidates/T-2/0/candidate/score",
  ],
  [
    "a candidate that is none",
    own("candidates", "T-2", { candidate: 1 }),
    "/book/candidates/T-2/0/candidate",
  ],
  ["a base as a text", own("candidates", "T-2", { base: "a@1" }), "/book/candidates/T-2/0/base"],
  [
    "who recorded it with a line break",
    own("candidates", "T-2", { by: "a\nb" }),
    "/book/candidates/T-2/0/by",
  ],
  [
    "a record without a position",
    own("candidates", "T-2", { seq: "5" }),
    "/book/candidates/T-2/0/seq",
  ],
  [
    "a time that is none",
    own("candidates", "T-2", { at: "2026-12-28" }),
    "/book/candidates/T-2/0/at",
  ],
  [
    "a day that is not there",
    own("candidates", "T-2", { at: "2026-13-41T09:00:00.000Z" }),
    "/book/candidates/T-2/0/at",
  ],
  [
    "an approval of no digest",
    own("approvals", "T-2", { digest: "x" }),
    "/book/approvals/T-2/0/digest",
  ],
  [
    "an approval without its pass",
    own("approvals", "T-2", { pass: -1 }),
    "/book/approvals/T-2/0/pass",
  ],
  [
    "an approval without reports",
    own("approvals", "T-2", { reports: [] }),
    "/book/approvals/T-2/0/reports",
  ],
  [
    "an approval with a report without id",
    own("approvals", "T-2", { reports: [""] }),
    "/book/approvals/T-2/0/reports/0",
  ],
  ["an approval by nobody", own("approvals", "T-2", { by: "" }), "/book/approvals/T-2/0/by"],
  [
    "an approval without a reason",
    own("approvals", "T-2", { reason: "" }),
    "/book/approvals/T-2/0/reason",
  ],
  [
    "an approval base as a text",
    own("approvals", "T-2", { base: "x" }),
    "/book/approvals/T-2/0/base",
  ],
  [
    "rows that are not sorted",
    own("approvals", "T-1", { rows: ["b", "a"] }),
    "/book/approvals/T-1/0/rows/1",
  ],
  ["a row twice", own("approvals", "T-1", { rows: ["a", "a"] }), "/book/approvals/T-1/0/rows/1"],
  [
    "a row that is no text",
    own("approvals", "T-1", { rows: ["a", 1] }),
    "/book/approvals/T-1/0/rows/1",
  ],
  ["an act that is no object", (b) => (b.acts[6] = 1), "/book/acts/6"],
  ["an unknown act", act(6, { act: "delete" }), "/book/acts/6/act"],
  ["an act of every object", act(6, { act: "toString" }), "/book/acts/6/act"],
  ["an act with a key more", act(6, { force: true }), "/book/acts/6/force"],
  ["an act without a reason", act(5, { reason: " " }), "/book/acts/5/reason"],
  ["an act without a position", act(5, { seq: 1.5 }), "/book/acts/5/seq"],
  ["a ref that is none", act(5, { ref: "b" }), "/book/acts/5/ref"],
  ["an activation of no id", act(1, { id: "a b" }), "/book/acts/1/id"],
  ["an activation of no item", act(1, { item: "" }), "/book/acts/1/item"],
  ["an activation from no ref", act(1, { from: "a" }), "/book/acts/1/from"],
  ["an activation to no ref", act(1, { to: "a@0" }), "/book/acts/1/to"],
  ["an activation without approval", act(1, { approval: null }), "/book/acts/1/approval"],
  ["an activation without a version", act(1, { version: null }), "/book/acts/1/version"],
  ["an activation without a profile", act(1, { version: {} }), "/book/acts/1/version"],
  ["a rollback of no id", act(3, { id: "" }), "/book/acts/3/id"],
  ["a rollback from no ref", act(3, { from: null }), "/book/acts/3/from"],
  ["a rollback to no ref", act(3, { to: "x" }), "/book/acts/3/to"],
  ["a rollback without rows", act(3, { rows: null }), "/book/acts/3/rows"],
  ["withdraw as a text", act(3, { withdraw: "no" }), "/book/acts/3/withdraw"],
  ["a baseline without versions", act(0, { versions: [] }), "/book/acts/0/versions"],
  [
    "a baseline version that is no object",
    (b) => (b.acts[0].versions[2] = null),
    "/book/acts/0/versions/2",
  ],
  [
    "a baseline version with a key more",
    (b) => (b.acts[0].versions[2].x = 1),
    "/book/acts/0/versions/2/x",
  ],
  [
    "a baseline version that is no profile",
    (b) => (b.acts[0].versions[2].profile.title = ""),
    "/book/acts/0/versions/2/profile/title",
  ],
  [
    "a baseline version of no digest",
    (b) => (b.acts[0].versions[2].digest = 1),
    "/book/acts/0/versions/2/digest",
  ],
  [
    "a baseline version with an author",
    (b) => (b.acts[0].versions[2].author = "eve"),
    "/book/acts/0/versions/2",
  ],
  ["an active ref that is none", act(0, { active: ["a@1", "b"] }), "/book/acts/0/active/1"],
  ["a harness as a list", act(0, { harness: [] }), "/book/acts/0/harness"],
  ["a harness without digest", act(0, { harness: { x: [] } }), "/book/acts/0/harness"],
  ["a harness of no digest", act(0, { harness: { x: ["y"] } }), "/book/acts/0/harness"],
  [
    "a harness of a hidden kind",
    act(0, { harness: { "a\u200b": [digest("a")] } }),
    "/book/acts/0/harness",
  ],
];
for (const [name, change, path] of SHAPE)
  test(`NE9: malformed: ${name}`, () => {
    const found = changed(change);
    assert.ok(
      found.some((f) => f.endsWith(` ${path}`)),
      `${path} is not in ${found.join(", ")}`,
    );
  });

test("NE9: what is no plain data is refused without a throw", () => {
  const cycle = sample();
  cycle.acts.push(cycle);
  for (const value of [null, [], "x", 1, cycle, new Map(), { ...sample(), more: 1 }])
    assert.ok(problems(value, logOf(sample())).length);
  // it says where
  assert.match(problems(cycle, logOf(sample()))[0]!, /^invalid-shape \/book\/./);
});

test("NE9: a record and its event are both there, at one position, with one content", () => {
  const b = sample();
  const log = logOf(b);
  assert.deepEqual(problems(b, []).length, 12);
  for (const [i, e] of log.entries()) {
    if (i === 0) continue;
    const { seq } = e;
    const without = log.filter((x) => x !== e);
    assert.equal(problems(b, without).length, 1, `no event ${seq}`);
    const edited = { ...e, payload: { ...(e.payload as Loose), at: "2026-12-28T09:00:00.001Z" } };
    assert.equal(problems(b, [...without, edited]).length, 1, `edited ${seq}`);
    assert.equal(problems(b, [...without, { ...e, type: "promotion.other" }]).length, 1);
    // the same event at another position
    assert.equal(problems(b, [...without, { ...e, seq: 99 }]).length, 2);
  }
  // the book was taken away or cut, and the log still knows
  assert.equal(problems(undefined, log).length, 12);
  const cut = sample();
  cut.acts.pop();
  assert.deepEqual(problems(cut, log), ["invalid-shape /events/16"]);
  const unknown = { type: "candidate.other", seq: 20, payload: {} };
  assert.deepEqual(problems(b, [...log, unknown]), ["invalid-shape /events/20"]);
});

const FOLLOW: [string, (b: Loose) => void, string][] = [
  [
    "two records at one position",
    own("candidates", "T-2", { seq: 4 }),
    "/book/candidates/T-2/0/seq",
  ],
  [
    "acts that are not in order",
    (b) => ([b.acts[5], b.acts[6]] = [b.acts[6], b.acts[5]]),
    "/book/acts/6/seq",
  ],
  ["a first act that is no baseline", (b) => b.acts.shift(), "/book/acts/0"],
  [
    "a second baseline",
    (b) => b.acts.push({ ...b.acts[0], versions: [old("z", 1, "9")], active: ["z@1"], seq: 17 }),
    "/book/acts/7",
  ],
  [
    "a candidate before the baseline",
    (b) => {
      b.candidates["T-2"][0].seq = 1;
      b.approvals["T-2"][0].candidate = 1;
    },
    "/book/candidates/T-2/0",
  ],
  [
    "a baseline with a version twice",
    (b) => b.acts[0].versions.push(old("b", 2, "c")),
    "/book/acts/0",
  ],
  [
    "a baseline that activates what is not there",
    act(0, { active: ["a@1", "b@1", "x@1"] }),
    "/book/acts/0",
  ],
  [
    "a baseline with two active versions of one id",
    act(0, { active: ["a@1", "b@1", "b@2"] }),
    "/book/acts/0",
  ],
  [
    "a base that was not active",
    (b) => (b.candidates["T-1"][1].base.since = 3),
    "/book/candidates/T-1/1",
  ],
  [
    "no base where one was active",
    (b) => (b.candidates["T-1"][1].base = null),
    "/book/candidates/T-1/1",
  ],
  [
    "an approval of an earlier candidate",
    own("approvals", "T-1", { candidate: 3 }),
    "/book/approvals/T-1/0",
  ],
  [
    "an approval with another base",
    own("approvals", "T-1", { base: null }),
    "/book/approvals/T-1/0",
  ],
  [
    "an approval of an item without candidate",
    (b) => (b.approvals["T-3"] = [{ ...b.approvals["T-2"][0], seq: 7 }]),
    "/book/approvals/T-3/0",
  ],
  ["an activation with the approval of another item", act(1, { approval: 9 }), "/book/acts/1"],
  ["an activation with an approval that is not there", act(1, { approval: 7 }), "/book/acts/1"],
  [
    "an activation of a candidate that was replaced",
    (b) => {
      // the same words again: only the position tells them apart
      b.candidates["T-1"].push({ ...b.candidates["T-1"][1], seq: 7 });
      b.approvals["T-1"][0].seq = 6;
      b.acts[1].approval = 6;
    },
    "/book/acts/1",
  ],
  ["an activation of another version", (b) => (b.acts[1].version.author = "adam"), "/book/acts/1"],
  [
    "an activation of another digest",
    (b) => (b.acts[1].version.digest = digest("9")),
    "/book/acts/1",
  ],
  ["an activation under another name", act(1, { to: "a@3" }), "/book/acts/1"],
  ["an activation of another id", act(1, { id: "b", from: "b@1" }), "/book/acts/1"],
  ["an activation from what was not active", act(1, { from: null }), "/book/acts/1"],
  ["two activations of one item", (b) => b.acts.push({ ...b.acts[1], seq: 17 }), "/book/acts/7"],
  ["a rollback from what was not active", act(3, { from: "a@1" }), "/book/acts/3"],
  ["a rollback to itself", act(3, { to: "a@2", withdraw: false }), "/book/acts/3"],
  ["a rollback to another id", act(3, { to: "b@1" }), "/book/acts/3"],
  ["a rollback to what is not there", act(3, { to: "a@7" }), "/book/acts/3"],
  [
    "a rollback to what was never active",
    (b) => b.acts.splice(3, 4, { ...b.acts[3], id: "b", from: "b@1", to: "b@2" }),
    "/book/acts/3",
  ],
  [
    "a rollback to what is withdrawn",
    (b) => b.acts.push({ ...b.acts[3], from: "a@1", to: "a@2", seq: 17 }),
    "/book/acts/7",
  ],
  ["a withdrawal of the active version", act(5, { ref: "b@1" }), "/book/acts/5"],
  ["a withdrawal twice", act(5, { ref: "a@2" }), "/book/acts/5"],
  ["a withdrawal of what is not there", act(5, { ref: "x@1" }), "/book/acts/5"],
  ["a removal of the active version", act(6, { ref: "a@1" }), "/book/acts/6"],
  ["a removal twice", (b) => b.acts.push({ ...b.acts[6], seq: 17 }), "/book/acts/7"],
];
for (const [name, change, path] of FOLLOW)
  test(`NE9: cannot follow: ${name}`, () => {
    const found = changed(change);
    assert.ok(found.includes(`invalid-shape ${path}`), `${path} is not in ${found.join(", ")}`);
  });

test("NE9: cannot follow: another candidate of an item that was activated", () => {
  const found = changed((b) => {
    const three = structuredClone(b.candidates["T-1"][1]);
    three.candidate.profile.version = 3;
    delete three.candidate.checks;
    three.candidate.profile.practices.pop();
    three.base.since = 12;
    b.candidates["T-1"].push({ ...three, seq: 17 });
    const { base } = three;
    b.approvals["T-1"].push({ ...b.approvals["T-1"][0], candidate: 17, base, seq: 18 });
    const { profile } = three.candidate;
    const version = { ...b.acts[1].version, profile, checks: {} };
    b.acts.push({ ...b.acts[1], to: "a@3", approval: 18, version, seq: 19 });
  });
  assert.deepEqual(found, ["invalid-shape /book/acts/7"]);
});

const revoked = (approval: number, seq: number) => ({ approval, ...WORD, seq, at: AT });
/** T-3 has the words of T-1 with an approval at 7, and nobody activated it. */
const unused = (b: Loose) => {
  b.candidates["T-3"] = [{ ...b.candidates["T-1"][1], seq: 6 }];
  b.approvals["T-3"] = [{ ...b.approvals["T-1"][0], candidate: 6, seq: 7 }];
};

test("an approval that was taken back is read with its event, and another one may follow it", () => {
  const change = (b: Loose) => {
    unused(b);
    b.revocations = { "T-3": [revoked(7, 13), revoked(17, 18)] };
    b.approvals["T-3"].push({ ...b.approvals["T-3"][0], seq: 17 });
  };
  assert.deepEqual(changed(change), []);
  const b = sample();
  change(b);
  const read = readPromotionBook(b, logOf(b));
  assert.ok(read.ok);
  assert.deepEqual(read.value.revocations, b.revocations);
  // a book of before has no such key, and gets none
  const old = readPromotionBook(sample(), logOf(sample()));
  assert.ok(old.ok && !("revocations" in old.value));
  // an activation after the second approval
  const again = changed((x) => {
    x.approvals["T-1"].push({ ...x.approvals["T-1"][0], seq: 7 });
    x.approvals["T-1"].reverse();
    x.approvals["T-1"][0].seq = 6;
    x.revocations = { "T-1": [revoked(6, 7)] };
  });
  assert.deepEqual(again, []);
});

const BACK: [string, (b: Loose) => void, string[]][] = [
  [
    "without a reason",
    (b) => (b.revocations["T-3"][0].reason = ""),
    ["/book/revocations/T-3/0/reason"],
  ],
  ["without a name", (b) => (b.revocations["T-3"][0].by = ""), ["/book/revocations/T-3/0/by"]],
  [
    "of no position",
    (b) => (b.revocations["T-3"][0].approval = "7"),
    ["/book/revocations/T-3/0/approval"],
  ],
  ["without a time", (b) => (b.revocations["T-3"][0].at = "today"), ["/book/revocations/T-3/0/at"]],
  ["of an empty list", (b) => (b.revocations["T-3"] = []), ["/book/revocations/T-3"]],
  ["that is no object", (b) => (b.revocations = []), ["/book/revocations"]],
  [
    "of an approval that is not there",
    (b) => (b.revocations["T-3"][0].approval = 6),
    ["/book/revocations/T-3/0"],
  ],
  [
    "of the approval of another item",
    (b) => (b.revocations["T-3"][0].approval = 8),
    ["/book/revocations/T-3/0"],
  ],
  [
    "of an approval that is not the last one",
    (b) => {
      b.approvals["T-3"].push({ ...b.approvals["T-3"][0], seq: 17 });
      b.revocations["T-3"][0].seq = 18;
    },
    ["/book/revocations/T-3/0"],
  ],
  ["a second time", (b) => b.revocations["T-3"].push(revoked(7, 17)), ["/book/revocations/T-3/1"]],
  [
    "after the activation",
    (b) => (b.revocations["T-1"] = [revoked(8, 17)]),
    ["/book/revocations/T-1/0"],
  ],
];
for (const [name, change, paths] of BACK)
  test(`NE9: an approval taken back ${name}`, () => {
    const found = changed((b) => {
      unused(b);
      b.revocations = { "T-3": [revoked(7, 13)] };
      change(b);
    });
    assert.deepEqual(
      found,
      paths.map((path) => `invalid-shape ${path}`),
    );
  });

test("NE9: taken back with a key more; an older approval; an activation after it", () => {
  const more = changed((b) => {
    unused(b);
    b.revocations = { "T-3": [{ ...revoked(7, 13), force: true }] };
  });
  assert.deepEqual(more, ["unknown-key /book/revocations/T-3/0/force"]);
  // T-1 has two approvals, at 6 and at 8, and is activated at 10
  const two = (approval: number, used: number) => (b: Loose) => {
    b.approvals["T-1"].unshift({ ...b.approvals["T-1"][0], seq: 6 });
    b.acts[1].approval = used;
    b.revocations = { "T-1": [revoked(approval, approval + 1)] };
    if (approval === 8) for (const x of [b.approvals["T-2"][0], b.acts[2]]) shift(x);
  };
  const shift = (x: Loose) => {
    if (x.seq === 9) x.seq = 7;
    if (x.approval === 9) x.approval = 7;
  };
  // the rollback of the activation has nothing to go back from then
  const none = ["invalid-shape /book/acts/1", "invalid-shape /book/acts/3"];
  assert.deepEqual(changed(two(8, 8)), none);
  // the older one does not come back when the last one goes
  assert.deepEqual(changed(two(8, 6)), none);
  assert.deepEqual(changed(two(6, 8)), []);
});

test("a version stored again under its ref is refused, a removed one too", () => {
  // T-4 brings c@1 again after its removal
  const found = changed((b) => {
    const again = structuredClone(b.candidates["T-2"][0]);
    b.candidates["T-4"] = [{ ...again, seq: 17 }];
    b.approvals["T-4"] = [{ ...b.approvals["T-2"][0], candidate: 17, seq: 18 }];
    b.acts.push({ ...b.acts[2], item: "T-4", approval: 18, seq: 19 });
  });
  assert.deepEqual(found, ["invalid-shape /book/acts/7"]);
});
