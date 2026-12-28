import { test } from "node:test";
import assert from "node:assert/strict";
import type { BriefContext, Gate } from "../../core/types.ts";
import { briefText, canonicalJson, profileText, RELEVANT_ITEM_FIELDS } from "./canonical.ts";
import type { ProfileInput } from "./canonical.ts";
import { sampleDispatch } from "./fixtures.ts";
import type { Checked, DispatchEnvelope } from "./types.ts";

type Brief = DispatchEnvelope["brief"];

const text = (r: Checked<string>): string => {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.ok ? r.value : "";
};
const refused = (r: Checked<string>): [string, string][] => {
  assert.equal(r.ok, false, JSON.stringify(r));
  return r.ok ? [] : r.rejections.map((x) => [x.code, x.path]);
};
const nested = (depth: number): unknown => {
  let v: unknown = 1;
  for (let i = 0; i < depth; i++) v = i % 2 ? [v] : { a: v };
  return v;
};

test("keys are sorted by UTF-16 code unit at every level, without white space", () => {
  const value = {
    b: [{ d: 1, c: "x y" }, null, true],
    "\ue000": 1,
    "\u{10000}": 2,
    B: 3,
    10: 1,
    9: 2,
  };
  assert.equal(
    text(canonicalJson(value)),
    '{"10":1,"9":2,"B":3,"b":[{"c":"x y","d":1},null,true],"\u{10000}":2,"\ue000":1}',
  );
});

test("strings and numbers are written as JSON.stringify writes them, without normalization", () => {
  const value = ["\u00e9", "e\u0301", "\ud800", '"\\\n\u0001', -0, 0.1 + 0.2, 1e21, 1e-7];
  assert.equal(
    text(canonicalJson(value)),
    '["\u00e9","e\u0301","\\ud800","\\"\\\\\\n\\u0001",0,0.30000000000000004,1e+21,1e-7]',
  );
});

test("own keys named like prototype members are kept as data", () => {
  const value: unknown = JSON.parse('{"toJSON":3,"constructor":2,"__proto__":{"a":1}}');
  assert.equal(text(canonicalJson(value)), '{"__proto__":{"a":1},"constructor":2,"toJSON":3}');
});

test("a key with value undefined is left out; a null prototype is a plain object", () => {
  const bare = Object.assign(Object.create(null) as Record<string, unknown>, {
    a: 1,
    b: undefined,
  });
  assert.equal(text(canonicalJson(bare)), '{"a":1}');
});

test("what JSON cannot say exactly is refused at its path", () => {
  for (const [name, v] of [
    ["NaN", NaN],
    ["Infinity", -Infinity],
    ["function", () => 1],
    ["symbol", Symbol("s")],
    ["bigint", 10n],
    ["Date", new Date(0)],
    ["Map", new Map([["a", 1]])],
    ["Set", new Set([1])],
    [
      "class instance",
      new (class A {
        a = 1;
      })(),
    ],
    ["boxed string", new String("x")],
    ["inherited fields", Object.create({ a: 1 }) as unknown],
  ] as const)
    assert.deepEqual(refused(canonicalJson({ "a/~b": v })), [["invalid-shape", "/a~1~0b"]], name);
  assert.deepEqual(refused(canonicalJson(undefined)), [["invalid-shape", "/"]]);
  assert.deepEqual(refused(canonicalJson({ toJSON: () => 1 })), [["invalid-shape", "/toJSON"]]);
});

test("an array keeps its order and may not hold undefined, a hole or a named property", () => {
  assert.equal(text(canonicalJson([2, 1])), "[2,1]");
  for (const [v, path] of [
    [[1, undefined], "/1"],
    // oxlint-disable-next-line no-sparse-arrays
    [[1, , 2], "/"],
    [Array(2), "/"],
  ] as const)
    assert.deepEqual(refused(canonicalJson(v)), [["invalid-shape", path]]);
  const named = Object.assign([1], { extra: 2 });
  assert.deepEqual(refused(canonicalJson(named)), [["invalid-shape", "/"]]);
});

test("nesting of 64 is written and 65 is refused; a cycle is refused", () => {
  assert.equal(canonicalJson(nested(64)).ok, true);
  assert.equal(canonicalJson(nested(65)).ok, false);
  const loop: Record<string, unknown> = {};
  loop.a = loop;
  loop.b = loop;
  assert.equal(canonicalJson(loop).ok, false);
});

test("a getter that throws is a refusal, not a throw", () => {
  const value = Object.defineProperty({}, "a", {
    enumerable: true,
    get: () => {
      throw new Error("boom");
    },
  });
  assert.deepEqual(refused(canonicalJson(value)), [["invalid-shape", "/"]]);
  const brief = Object.defineProperty({}, "item", {
    enumerable: true,
    get: () => {
      throw new Error("boom");
    },
  });
  assert.deepEqual(refused(briefText(brief as Brief, {})), [["invalid-shape", "/"]]);
  const input = Object.defineProperty({}, "stages", {
    get: () => {
      throw new Error("boom");
    },
  });
  assert.deepEqual(refused(profileText(input as ProfileInput)), [["invalid-shape", "/"]]);
});

const context: BriefContext = {
  revision: "abc",
  snapshot: "docs/context.md",
  assumptions: [],
  stale: [],
  by: "dev",
  unverified: [],
};
const gate: Gate = { id: "review", requires: ["human"], evidence: [], onFail: { action: "block" } };

function sampleBrief(): Brief {
  const brief = sampleDispatch().brief;
  Object.assign(brief.item, {
    description: "d",
    parent: "E-1",
    impactAnalysis: { summary: "s", reopen: [], weight: 1 },
    dependsOn: ["T-3", "T-2"],
    traces: ["R-2", "R-1"],
    affects: ["B-2", "B-1"],
  });
  brief.role.capabilities = ["review", "deliver"];
  brief.role.canApprove = ["b", "a"];
  brief.role.constraints = ["c"];
  brief.context = structuredClone(context);
  brief.gateAhead = structuredClone(gate);
  brief.upstream = [{ item: "T-2", by: "qa", produced: [], notes: "n" }];
  brief.parent = {
    item: "T-0",
    role: "dev",
    notes: "n",
    produced: [],
    open_questions: ["q"],
    do_not: [],
  };
  return brief;
}

// for the values the types forbid
const set = (target: object, key: string | number, value: unknown) => {
  Reflect.set(target, key, value);
};
const drop = (target: object, key: string | number) => {
  Reflect.deleteProperty(target, key);
};

const textOf = (change: (b: Brief) => void, facts: Record<string, unknown> = {}) => {
  const brief = sampleBrief();
  change(brief);
  return text(briefText(brief, facts));
};
const base = textOf(() => {});

test("the brief text is exactly the listed projection", () => {
  const b = sampleBrief();
  assert.deepEqual(JSON.parse(base), {
    adlc: "brief",
    v: 1,
    item: {
      id: "T-1",
      type: "task",
      title: "Add the parser",
      description: "d",
      parent: "E-1",
      stage: "build",
      acceptance: ["parses the sample"],
      impactAnalysis: b.item.impactAnalysis,
      dependsOn: ["T-2", "T-3"],
      traces: ["R-1", "R-2"],
      affects: ["B-1", "B-2"],
    },
    role: {
      id: "dev",
      capabilities: ["deliver", "review"],
      canApprove: ["a", "b"],
      inputs: [],
      outputs: [],
      do_not: [],
      constraints: ["c"],
    },
    do_not: [],
    acceptance: ["parses the sample"],
    upstream: b.upstream,
    gateAhead: gate,
    context: { revision: "abc", snapshot: "docs/context.md", assumptions: [], stale: [] },
    parent: b.parent,
    facts: {},
  });
  assert.equal(base, text(canonicalJson(JSON.parse(base))));
  assert.deepEqual(b.item.dependsOn, ["T-3", "T-2"], "the brief itself is not sorted");
});

test("a left-out field or the order of a set does not change the brief text", () => {
  const changes: ((b: Brief) => void)[] = [
    (b) => set(b.item, "status", "todo"),
    (b) => set(b.item, "priority", 1),
    (b) => set(b.item, "weight", 1),
    (b) => set(b.item, "deadline", "2026-01-01"),
    (b) => set(b.item, "classOfService", "expedite"),
    (b) => set(b.item, "tags", ["x"]),
    (b) => set(b.item, "iteration", "i-1"),
    (b) => set(b.item, "phase", "p"),
    (b) => set(b.item, "evidence", [{ kind: "k" }]),
    (b) => set(b.item, "blockers", [{ reason: "r" }]),
    (b) => set(b.item, "transitions", [{ to: "x" }]),
    (b) => set(b, "run", 2),
    (b) => set(b, "modelTier", "high"),
    (b) => set(b.role, "modelTier", "high"),
    (b) => set(b.role, "name", "other"),
    (b) => set(b, "invariants", ["12 tokens left"]),
    (b) => set(b, "budgetRemaining", { tokens: 1 }),
    (b) => set(b, "priorHandoffs", [{ notes: "n" }]),
    (b) => set(b, "relatedBugs", [{ id: "B-9" }]),
    (b) => set(b.context!, "by", "qa"),
    (b) => set(b.context!, "unverified", ["c"]),
    (b) => set(b.item, "dependsOn", ["T-2", "T-3"]),
    (b) => set(b.item, "traces", ["R-1", "R-2"]),
    (b) => set(b.item, "affects", ["B-1", "B-2"]),
    (b) => set(b.role, "capabilities", ["deliver", "review"]),
    (b) => set(b.role, "canApprove", ["a", "b"]),
  ];
  for (const change of changes) assert.equal(textOf(change), base, String(change));
});

test("a relevant change gives another brief text", () => {
  const seen = new Set([base]);
  const changes: ((b: Brief) => void)[] = [
    (b) => set(b.item, "id", "T-9"),
    (b) => set(b.item, "type", "bug"),
    (b) => set(b.item, "title", "other"),
    (b) => drop(b.item, "description"),
    (b) => set(b.item, "description", ""),
    (b) => set(b.item, "parent", "E-2"),
    (b) => set(b.item, "stage", "review"),
    (b) => b.item.acceptance.push("x"),
    (b) => set(b.item.impactAnalysis!, "weight", 2),
    (b) => b.item.dependsOn.pop(),
    (b) => b.item.traces!.pop(),
    (b) => b.item.affects!.pop(),
    (b) => set(b.role, "id", "qa"),
    (b) => b.role.capabilities.pop(),
    (b) => b.role.canApprove.pop(),
    (b) => b.role.inputs.push("x"),
    (b) => b.role.outputs.push("x"),
    (b) => b.role.do_not.push("x"),
    (b) => b.role.constraints!.push("x"),
    (b) => b.do_not.push("x"),
    (b) => drop(b, "do_not"),
    (b) => b.acceptance.push("x"),
    (b) => set(b.upstream[0]!, "notes", "m"),
    (b) => set(b.gateAhead!, "requires", []),
    (b) => drop(b, "gateAhead"),
    (b) => set(b.context!, "revision", "def"),
    (b) => set(b.context!, "snapshot", "s"),
    (b) => set(b.context!.assumptions, 0, { id: "a" }),
    (b) => b.context!.stale.push("src/a.ts"),
    (b) => drop(b, "context"),
    (b) => set(b, "context", {}),
    (b) => set(b.parent!, "notes", "m"),
  ];
  for (const change of changes) {
    const t = textOf(change);
    assert.ok(!seen.has(t), String(change));
    seen.add(t);
  }
  assert.ok(!seen.has(textOf(() => {}, { job: "J-1" })));
});

test("a brief without its item, role, acceptance lists or facts is refused", () => {
  const cases: [(b: Brief) => void, string][] = [
    [(b) => drop(b, "item"), "/item"],
    [(b) => set(b, "item", "T-1"), "/item"],
    [(b) => set(b, "item", []), "/item"],
    [(b) => drop(b.item, "id"), "/item/id"],
    [(b) => set(b.item, "id", ""), "/item/id"],
    [(b) => drop(b.item, "acceptance"), "/item/acceptance"],
    [(b) => drop(b, "role"), "/role"],
    [(b) => set(b, "role", "dev"), "/role"],
    [(b) => drop(b.role, "id"), "/role/id"],
    [(b) => drop(b, "acceptance"), "/acceptance"],
    [(b) => set(b, "acceptance", "all"), "/acceptance"],
    [(b) => set(b, "context", "stale"), "/context"],
    [(b) => set(b, "context", null), "/context"],
    [(b) => set(b, "context", new Map()), "/context"],
    [(b) => set(b.item, "dependsOn", "T-2"), "/item/dependsOn"],
    [(b) => set(b.item, "traces", [1]), "/item/traces"],
    [(b) => set(b.item, "affects", Array(1)), "/item/affects"],
    [(b) => set(b.role, "capabilities", null), "/role/capabilities"],
    [(b) => set(b.role, "canApprove", {}), "/role/canApprove"],
  ];
  for (const [change, path] of cases) {
    const brief = sampleBrief();
    change(brief);
    assert.deepEqual(refused(briefText(brief, {})), [["invalid-shape", path]], String(change));
  }
  for (const facts of [undefined, null, [], "x", new Map()])
    assert.deepEqual(
      refused(briefText(sampleBrief(), facts as unknown as Record<string, unknown>)),
      [["invalid-shape", "/facts"]],
    );
  for (const brief of [undefined, null, "x"])
    assert.deepEqual(refused(briefText(brief as unknown as Brief, {})), [["invalid-shape", "/"]]);
});

test("a value inside the brief that has no exact text is refused", () => {
  const brief = sampleBrief();
  assert.deepEqual(refused(briefText(brief, { when: new Date(0) })), [
    ["invalid-shape", "/facts/when"],
  ]);
});

const profile = (): ProfileInput => ({
  methodology: "scrum",
  config: { sprint: 2 },
  agreements: ["b", "a"],
  stages: [
    {
      id: "build",
      entryPolicy: [],
      exitPolicy: [{ kind: "evidence" }],
      gate,
      review: true,
      ...({ name: "Build", wipLimit: 3 } as object),
    },
    { id: "done", entryPolicy: [], exitPolicy: [] },
  ],
});

test("the profile text is the listed projection, with stages and agreements in order", () => {
  assert.equal(
    text(profileText(profile())),
    text(
      canonicalJson({
        adlc: "profile",
        v: 1,
        methodology: "scrum",
        config: { sprint: 2 },
        agreements: ["b", "a"],
        stages: [
          {
            id: "build",
            entryPolicy: [],
            exitPolicy: [{ kind: "evidence" }],
            gate,
            review: true,
          },
          { id: "done", entryPolicy: [], exitPolicy: [] },
        ],
      }),
    ),
  );
});

test("P7: a plan is a key of its own in the profile text, and without one the text is the old one", () => {
  const text = (p: ProfileInput) => {
    const r = profileText(p);
    return r.ok ? r.value : assert.fail();
  };
  const old = text(profile());
  assert.ok(!old.includes("practices"));
  assert.equal(text({ ...profile(), practices: undefined }), old);
  const planned = text({ ...profile(), practices: { v: 1 } });
  assert.equal(planned.replace('"practices":{"v":1},', ""), old);
  assert.deepEqual(refused(profileText({ ...profile(), practices: { at: Number.NaN } })), [
    ["invalid-shape", "/practices/at"],
  ]);
});

test("a profile without its methodology, agreements or stages is refused", () => {
  const cases: [(p: ProfileInput) => void, string][] = [
    [(p) => drop(p, "methodology"), "/methodology"],
    [(p) => set(p, "methodology", ""), "/methodology"],
    [(p) => drop(p, "agreements"), "/agreements"],
    [(p) => drop(p, "stages"), "/stages"],
    [(p) => set(p, "stages", {}), "/stages"],
    [(p) => set(p, "stages", ["build"]), "/stages/0"],
    [(p) => set(p, "stages", Array(1)), "/stages/0"],
    [(p) => drop(p.stages[1]!, "id"), "/stages/1"],
  ];
  for (const [change, path] of cases) {
    const input = profile();
    change(input);
    assert.deepEqual(refused(profileText(input)), [["invalid-shape", path]], String(change));
  }
  for (const input of [undefined, null, []])
    assert.deepEqual(refused(profileText(input as unknown as ProfileInput)), [
      ["invalid-shape", "/"],
    ]);
});

test("the relevant item fields are the ones of spec 3.2, frozen", () => {
  assert.deepEqual(RELEVANT_ITEM_FIELDS, [
    "acceptance",
    "affects",
    "dependsOn",
    "description",
    "impactAnalysis",
    "parent",
    "role",
    "title",
    "traces",
    "type",
  ]);
  assert.ok(Object.isFrozen(RELEVANT_ITEM_FIELDS));
});
