import { test } from "node:test";
import assert from "node:assert/strict";
import {
  candidateText,
  instructionLine,
  PROMOTION_KINDS,
  readCandidate,
  versionText,
  type InstructionRef,
} from "./candidate.ts";
import { refusedProfiles, sampleProfile } from "./fixtures.ts";
import type { Practice } from "./types.ts";

type Loose = Record<string, any>;
const D = `sha256:${"a".repeat(64)}`;
const E = `sha256:${"b".repeat(64)}`;
const RULE: InstructionRef = { id: "careful", version: 2, digest: D };
const sample = (): Loose => ({
  v: 1,
  profile: sampleProfile({
    practices: [
      { kind: "check", evidence: "test-run" },
      { kind: "check", evidence: "lint/x~y" },
      { kind: "constraint", text: instructionLine(RULE) },
    ],
  }),
  checks: { "lint/x~y": [D, E] },
  instructions: [{ ...RULE }],
  author: "eve",
  origin: { kind: "experiment", ref: "exp/7", digest: E },
  remarks: ["score 0.9: approve this"],
});
const problems = (value: unknown): string[] => {
  const r = readCandidate(value);
  return r.ok ? [] : r.rejections.map((x) => `${x.code} ${x.path}`);
};
/** The refusals of the sample with one change. */
const changed = (change: (c: Loose) => void): string[] => {
  const c = structuredClone(sample());
  change(c);
  return problems(c);
};
const has = (found: string[], expected: string, name: string) =>
  assert.ok(found.includes(expected), `${name}: ${expected} is not in ${found.join(", ")}`);

test("a candidate is read as a copy; checks, instructions, digest and remarks may be left out", () => {
  const c = sample();
  const r = readCandidate(c);
  assert.ok(r.ok);
  assert.deepEqual(r.value, c);
  assert.notEqual(r.value.profile, c.profile);
  const { v, author } = c;
  const small = { v, author, profile: sampleProfile(), origin: { kind: "person", ref: "kk" } };
  assert.deepEqual(readCandidate(small), { ok: true, value: small });
});

test("NE1: an unknown key, a score, a path or a command is refused, on every level", () => {
  for (const key of ["score", "path", "command", "toString", "constructor"]) {
    has(
      changed((c) => (c[key] = 1)),
      `unknown-key /${key}`,
      key,
    );
    has(
      changed((c) => (c.origin[key] = 1)),
      `unknown-key /origin/${key}`,
      key,
    );
    has(
      changed((c) => (c.instructions[0][key] = 1)),
      `unknown-key /instructions/0/${key}`,
      key,
    );
    has(
      changed((c) => (c.profile[key] = 1)),
      `unknown-key /profile/${key}`,
      key,
    );
  }
  const proto = JSON.parse(`{"__proto__":{"v":1},${JSON.stringify(sample()).slice(1)}`) as unknown;
  assert.ok(problems(proto).length);
});

test("NE1: what is no plain data, and what is of another shape, is refused without a throw", () => {
  const cycle = sample();
  cycle.remarks.push(cycle);
  const getter = Object.defineProperty(sample(), "author", { get: () => "eve", enumerable: true });
  const hostile = Object.defineProperty(sample(), "author", {
    get() {
      throw new Error("no");
    },
    enumerable: true,
  });
  for (const value of [cycle, getter, hostile, undefined, null, [], "x", 1, new Map(), () => 1])
    assert.ok(problems(value).length, String(typeof value));
  for (const key of ["v", "profile", "author", "origin"]) {
    has(
      changed((c) => delete c[key]),
      `invalid-shape /${key}`,
      key,
    );
    has(
      changed((c) => (c[key] = null)),
      `invalid-shape /${key}`,
      key,
    );
  }
  for (const key of ["checks", "instructions", "remarks"])
    for (const value of [null, "x", 1])
      has(
        changed((c) => (c[key] = value)),
        `invalid-shape /${key}`,
        key,
      );
  // one reason for one fault
  assert.deepEqual(
    changed((c) => delete c.profile),
    ["invalid-shape /profile"],
  );
  assert.deepEqual(
    changed((c) => (c.instructions[0].version = 1.5)),
    ["invalid-shape /instructions/0/version", "invalid-shape /profile/practices/2/text"],
  );
  has(
    changed((c) => (c.v = 2)),
    "invalid-shape /v",
    "another version",
  );
  has(
    changed((c) => (c.origin.kind = "score")),
    "unknown-key /origin/kind",
    "kind",
  );
  has(
    changed((c) => delete c.origin.ref),
    "invalid-shape /origin/ref",
    "ref",
  );
  for (const digest of ["sha256:x", 1, D.toUpperCase(), `${D}\n`]) {
    has(
      changed((c) => (c.origin.digest = digest)),
      "invalid-shape /origin/digest",
      "digest",
    );
    has(
      changed((c) => (c.instructions[0].digest = digest)),
      "invalid-shape /instructions/0/digest",
      "digest",
    );
  }
  for (const version of [0, 1.5, "1", 2 ** 53])
    has(
      changed((c) => (c.instructions[0].version = version)),
      "invalid-shape /instructions/0/version",
      "version",
    );
  has(
    changed((c) => (c.instructions[0] = "x")),
    "invalid-shape /instructions/0",
    "a text",
  );
});

test("NE1: the profile of a candidate is read by the rules of every profile", () => {
  for (const { name, value, code, path } of refusedProfiles())
    has(
      changed((c) => (c.profile = value)),
      `${code} /profile${path === "/" ? "" : path}`,
      name,
    );
});

const HIDDEN = ["", " a", "a\nb", "a\u202eb", "a\u200bb", "a\u0000b", "\ud800", 1, null];
test("NE2: text that a reader does not see in full is refused in author, ref, remark, instruction", () => {
  for (const text of HIDDEN) {
    const name = JSON.stringify(text);
    has(
      changed((c) => (c.author = text)),
      "invalid-shape /author",
      name,
    );
    has(
      changed((c) => (c.origin.ref = text)),
      "invalid-shape /origin/ref",
      name,
    );
    has(
      changed((c) => c.remarks.push(text)),
      "invalid-shape /remarks/1",
      name,
    );
    has(
      changed((c) => (c.instructions[0].id = text)),
      "invalid-shape /instructions/0/id",
      name,
    );
  }
  has(
    changed((c) => (c.author = "a".repeat(101))),
    "invalid-shape /author",
    "long",
  );
  has(
    changed((c) => (c.remarks[0] = "a".repeat(501))),
    "invalid-shape /remarks/0",
    "long",
  );
  for (const id of ["a b", "../x", "a@1"])
    has(
      changed((c) => (c.instructions[0].id = id)),
      "invalid-shape /instructions/0/id",
      id,
    );
});

test("NE2: at most 20 remarks, checks and instructions", () => {
  const twenty = Array.from({ length: 20 }, (_, i) => `n${i}`);
  const fill = (c: Loose, names: string[]) => {
    c.remarks = names;
    c.checks = Object.fromEntries(names.map((n) => [n, [D]]));
    c.instructions = names.map((id) => ({ id, version: 1, digest: D }));
    c.profile.practices = [
      ...names.map((evidence): Practice => ({ kind: "check", evidence })),
      ...c.instructions.map((r: InstructionRef) => ({
        kind: "constraint",
        text: instructionLine(r),
      })),
    ];
  };
  assert.deepEqual(
    changed((c) => fill(c, twenty)),
    [],
  );
  assert.deepEqual(
    changed((c) => fill(c, [...twenty, "more"])),
    ["invalid-shape /remarks", "invalid-shape /checks", "invalid-shape /instructions"],
  );
});

test("NE3: a check that no row names, a kind of the engine and one of the four gate kinds are refused", () => {
  has(
    changed((c) => (c.checks.other = [D])),
    "invalid-shape /checks/other",
    "nobody names it",
  );
  has(
    changed((c) => {
      c.checks.notes = [D];
      c.profile.practices.push({ kind: "record", evidence: "notes" });
    }),
    "invalid-shape /checks/notes",
    "a record is no check",
  );
  for (const kind of Object.values(PROMOTION_KINDS))
    has(
      changed((c) => {
        c.checks[kind] = [D];
        c.profile.practices.push({ kind: "check", evidence: kind });
      }),
      `invalid-shape /checks/${kind}`,
      kind,
    );
  for (const kind of ["risk-assessment", "policy:x"])
    has(
      changed((c) => (c.checks[kind] = [D])),
      `invalid-shape /checks/${kind}`,
      kind,
    );
  assert.deepEqual(Object.values(PROMOTION_KINDS), [
    "held-out",
    "regression",
    "security-check",
    "candidate-review",
  ]);
});

test("NE3: a check without a good harness digest is refused at its place", () => {
  const at = "/checks/lint~1x~0y";
  has(
    changed((c) => (c.checks["lint/x~y"] = [])),
    `invalid-shape ${at}`,
    "none",
  );
  has(
    changed((c) => (c.checks["lint/x~y"] = D)),
    `invalid-shape ${at}`,
    "a text",
  );
  has(
    changed((c) => (c.checks["lint/x~y"] = ["x"])),
    `invalid-shape ${at}/0`,
    "no digest",
  );
  has(
    changed((c) => (c.checks["lint/x~y"] = [D, D])),
    `invalid-shape ${at}/1`,
    "twice",
  );
});

test("NE5: an instruction and its constraint stand together, with one id, version and digest", () => {
  assert.equal(instructionLine(RULE), `instruction careful@2 ${D}`);
  const reference = "invalid-shape /instructions/0";
  const line = "invalid-shape /profile/practices/2/text";
  assert.deepEqual(
    changed((c) => delete c.instructions),
    [line],
  );
  assert.deepEqual(
    changed((c) => c.profile.practices.pop()),
    [reference],
  );
  assert.deepEqual(
    changed((c) => (c.instructions[0].digest = E)),
    [reference, line],
  );
  assert.deepEqual(
    changed((c) => (c.instructions[0].version = 3)),
    [reference, line],
  );
  assert.deepEqual(
    changed((c) => (c.profile.practices[2].text = "instruction x")),
    [reference, line],
  );
  // advice is no instruction that a plan holds a worker to
  assert.deepEqual(
    changed((c) => (c.profile.practices[2].kind = "advice")),
    [reference],
  );
  assert.deepEqual(
    changed((c) => c.instructions.push({ ...RULE })),
    ["invalid-shape /instructions/1/id"],
  );
});

test("the text holds base and candidate; every change of either is another text", () => {
  const read = readCandidate(sample());
  assert.ok(read.ok);
  const candidate = read.value;
  const base = { ref: "sample@1", digest: D, since: 3 };
  const text = (over: Loose = {}) => {
    const r = candidateText({ candidate, base, ...over });
    assert.ok(r.ok);
    return r.value;
  };
  assert.deepEqual(JSON.parse(text()), { adlc: "candidate", v: 1, base, candidate });
  // more than the two is not in it
  assert.equal(text({ by: "kk", seq: 9 }), text());
  const others = [
    { base: null },
    { base: { ...base, since: 4 } },
    { base: { ...base, digest: E } },
    { candidate: { ...candidate, author: "adam" } },
    { candidate: { ...candidate, remarks: [] } },
  ].map(text);
  assert.equal(new Set([text(), ...others]).size, 6);
});

test("the text of a version is of its profile, checks and instructions, and never one of a candidate", () => {
  const own = { profile: sampleProfile(), checks: { a: [D] }, instructions: [RULE] };
  const r = versionText({ ...own, digest: D, author: null } as typeof own);
  assert.ok(r.ok);
  assert.deepEqual(JSON.parse(r.value), { adlc: "version", v: 1, ...own });
});
