import { test } from "node:test";
import assert from "node:assert/strict";
import { PROFILES_DEFINITIONS } from "../../schema/generated.ts";
import { validate } from "../../schema/validate.ts";
import type { LogEvent } from "../adlc/evidence-book.ts";
import { readPlanBook } from "./book.ts";
import { sampleProfile } from "./fixtures.ts";
import { resolvePlan } from "./resolve.ts";
import type { PlanBook, PlanRecord } from "./types.ts";

type Loose = Record<string, any>;
const AT = "2026-12-28T09:00:00.000Z";
const record = (item: string, seq: number, reason: string): PlanRecord => {
  const operator = { by: "kk", reason };
  const r = resolvePlan({ item: { id: item, type: "bug" }, offered: [sampleProfile()], operator });
  assert.ok(r.ok);
  return {
    plan: r.value,
    by: "human",
    found: { level: "critical", assessment: null },
    seq,
    at: AT,
  };
};
const book = (): PlanBook => ({
  version: 1,
  items: { "T-1": [record("T-1", 4, "a"), record("T-1", 7, "b")], "T-2": [record("T-2", 5, "c")] },
});
const logOf = (b: PlanBook): LogEvent[] => [
  { type: "item.added", seq: 3, payload: null },
  ...Object.entries(b.items).flatMap(([item, records]) =>
    records.map((r) => ({ type: "profile.resolved", seq: r.seq, payload: { item, ...r } })),
  ),
];
const codes = (value: unknown, log: LogEvent[]) => {
  const r = readPlanBook(value, log);
  return r.ok ? [] : r.rejections.map((x) => `${x.code} ${x.path}`);
};
/** The refusals of a book that was changed together with its log, so that only the shape is wrong. */
const changed = (change: (b: Loose) => void): string[] => {
  const b = structuredClone(book()) as Loose;
  change(b);
  let log: LogEvent[] = [];
  try {
    log = logOf(b as PlanBook);
  } catch {
    // no records to write a log from
  }
  return codes(b, log);
};

test("a book that agrees with its log is read as a copy; no book is an empty one", () => {
  const b = book();
  const r = readPlanBook(b, logOf(b));
  assert.ok(r.ok);
  assert.deepEqual(r.value, b);
  assert.notEqual(r.value.items["T-1"], b.items["T-1"]);
  const none = readPlanBook(undefined, [{ type: "item.added", seq: 1, payload: {} }]);
  assert.deepEqual(none, { ok: true, value: { version: 1, items: {} } });
  const schema = { $ref: "#/definitions/ResolvedPlan", definitions: PROFILES_DEFINITIONS };
  assert.deepEqual(validate(schema, b.items["T-1"]![0]!.plan), []);
});

test("N17: a book that is malformed is refused, each fault at its place", () => {
  for (const value of [null, [], "book", 1])
    assert.deepEqual(codes(value, []), ["invalid-shape /book"]);
  const one = "/book/items/T-2/0";
  const cases: [string, (b: Loose, r: Loose) => void, string][] = [
    ["version", (b) => (b.version = 2), "invalid-shape /book/version"],
    ["extra key", (b) => (b.more = 1), "unknown-key /book/more"],
    ["items", (b) => (b.items = []), "invalid-shape /book/items"],
    ["an id", (b, r) => (b.items = { "a/b": [r] }), "invalid-shape /book/items"],
    ["no plans", (b) => (b.items["T-2"] = []), "invalid-shape /book/items/T-2"],
    ["plans as object", (b) => (b.items["T-2"] = {}), "invalid-shape /book/items/T-2"],
    ["a record", (b) => (b.items["T-2"] = [null]), `invalid-shape ${one}`],
    ["record key", (_, r) => (r.more = 1), `unknown-key ${one}/more`],
    ["by", (_, r) => (r.by = "a\nb"), `invalid-shape ${one}/by`],
    ["seq", (_, r) => (r.seq = "5"), `invalid-shape ${one}/seq`],
    ["at", (_, r) => (r.at = "today"), `invalid-shape ${one}/at`],
    ["at 13", (_, r) => (r.at = "2026-13-28T09:00:00.000Z"), `invalid-shape ${one}/at`],
    ["found", (_, r) => (r.found = null), `invalid-shape ${one}/found`],
    ["found key", (_, r) => (r.found.x = 1), `unknown-key ${one}/found/x`],
    ["level", (_, r) => (r.found.level = "toString"), `unknown-key ${one}/found/level`],
    ["assessment", (_, r) => (r.found.assessment = 1), `invalid-shape ${one}/found/assessment`],
    ["plan", (_, r) => (r.plan = []), `invalid-shape ${one}/plan`],
    ["plan key", (_, r) => (r.plan.x = 1), `unknown-key ${one}/plan/x`],
    ["v", (_, r) => (r.plan.v = 2), `invalid-shape ${one}/plan/v`],
    ["other item", (_, r) => (r.plan.item = "T-1"), `invalid-shape ${one}/plan/item`],
    ["class", (_, r) => (r.plan.class = "x"), `unknown-key ${one}/plan/class`],
    ["named", (_, r) => (r.plan.named = ["x"]), `unknown-key ${one}/plan/named/0`],
    ["ref", (_, r) => (r.plan.profiles = ["a@0"]), `invalid-shape ${one}/plan/profiles/0`],
    ["refs", (_, r) => delete r.plan.profiles, `invalid-shape ${one}/plan/profiles`],
    ["guidance", (_, r) => (r.plan.guidance[0] = 1), `invalid-shape ${one}/plan/guidance/0`],
    ["guidance key", (_, r) => (r.plan.guidance[0].x = 1), `unknown-key ${one}/plan/guidance/0/x`],
    [
      "kind",
      (_, r) => (r.plan.guidance[0].kind = "check"),
      `unknown-key ${one}/plan/guidance/0/kind`,
    ],
    [
      "text",
      (_, r) => (r.plan.guidance[0].text = "a\nb"),
      `invalid-shape ${one}/plan/guidance/0/text`,
    ],
    [
      "source",
      (_, r) => (r.plan.guidance[0].sources = ["me"]),
      `invalid-shape ${one}/plan/guidance/0/sources/0`,
    ],
    [
      "operator",
      (_, r) => (r.plan.operator.atMost = "low"),
      `unknown-key ${one}/plan/operator/atMost`,
    ],
    ["no operator", (_, r) => (r.plan.operator = null), `invalid-shape ${one}/plan/operator`],
    ["undefined", (_, r) => (r.plan.operator = undefined), `invalid-shape ${one}/plan/operator`],
  ];
  const at = `${one}/plan/requirements`;
  const row = (what: string, change: (q: Loose) => void, code: string, path: string) =>
    cases.push([what, (_, r) => change(r.plan.requirements[1]), `${code} ${at}/1${path}`]);
  row("practice", (q) => (q.practice = 1), "invalid-shape", "");
  row("row key", (q) => (q.x = 1), "unknown-key", "/x");
  row("sources", (q) => (q.sources = "floor"), "invalid-shape", "/sources");
  row("from", (q) => delete q.practice.from, "invalid-shape", "/practice/from");
  row("optional", (q) => delete q.practice.optional, "invalid-shape", "/practice/optional");
  row("key", (q) => (q.key = "check:other"), "invalid-shape", "/key");
  row("practice kind", (q) => (q.practice.kind = "constructor"), "unknown-key", "/kind");
  row("practice field", (q) => (q.practice.maxTtlMs = 0), "invalid-shape", "/maxTtlMs");
  cases.push(
    ["rows", (_, r) => (r.plan.requirements = {}), `invalid-shape ${at}`],
    ["rows let go", (_, r) => (r.gone = {}), `invalid-shape ${one}/gone`],
    ["no row let go", (_, r) => (r.gone = []), `invalid-shape ${one}/gone`],
    ["a row let go", (_, r) => (r.gone = [{ key: "a" }]), `invalid-shape ${one}/gone/0`],
    [
      "rows that nobody let go",
      (_, r) => {
        r.gone = structuredClone(r.plan.requirements);
        delete r.plan.operator;
      },
      `invalid-shape ${one}/gone`,
    ],
    [
      "a text as guardrail",
      (_, r) => {
        const practice = { kind: "constraint", text: "a" };
        r.plan.requirements = [
          { key: "a", practice: { ...practice, from: "low", optional: false }, sources: ["floor"] },
        ];
      },
      `unknown-key ${at}/0/from`,
    ],
  );
  for (const [name, change, expected] of cases) {
    const found = changed((b) => change(b, b.items["T-2"][0]));
    assert.ok(found.includes(expected), `${name}: ${found.join("; ")}`);
  }
});

test("N17: the book and the log hold the same plans", () => {
  const b = book();
  const log = logOf(b);
  assert.deepEqual(codes(undefined, log.slice(0, 2)), ["invalid-shape /events/4"]);
  assert.deepEqual(
    codes(
      b,
      log.filter((e) => e.seq !== 7),
    ),
    ["invalid-shape /book/items/T-1/1"],
  );
  const less = { ...b, items: { ...b.items, "T-1": b.items["T-1"]!.slice(0, 1) } };
  assert.deepEqual(codes(less, log), ["invalid-shape /events/7"]);
  const edited = structuredClone(b);
  edited.items["T-1"]![1]!.plan.requirements.pop();
  assert.deepEqual(codes(edited, log), ["invalid-shape /book/items/T-1/1"]);
  const moved = { ...b, items: { "T-1": b.items["T-1"]!, "T-3": [record("T-3", 5, "c")] } };
  assert.deepEqual(codes(moved, log), ["invalid-shape /book/items/T-3/0"]);
  const unread = log.map((e) => (e.seq === 7 ? { ...e, payload: null } : e));
  assert.deepEqual(codes(b, unread), ["invalid-shape /book/items/T-1/1"]);
  const twice = [...log, log.at(-1)!];
  assert.deepEqual(codes(b, twice), ["invalid-shape /events/5"]);
  const order = changed((x) => x.items["T-1"].reverse());
  assert.deepEqual(order, ["invalid-shape /book/items/T-1/1/seq"]);
  const same = changed((x) => (x.items["T-2"][0].seq = 4));
  assert.ok(same.includes("invalid-shape /book/items/T-2/0/seq"), same.join("; "));
  const equal = changed((x) => (x.items["T-1"][1].seq = 4));
  assert.deepEqual(equal, ["invalid-shape /book/items/T-1/1/seq"]);
  // one bad row says nothing about the rows after it
  const row = changed((x) => (x.items["T-2"][0].plan.requirements[1].practice = 1));
  assert.deepEqual(row, ["invalid-shape /book/items/T-2/0/plan/requirements/1"]);
});
