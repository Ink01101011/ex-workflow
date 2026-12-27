import { test } from "node:test";
import assert from "node:assert/strict";
import { PROFILES_DEFINITIONS } from "../../schema/generated.ts";
import { validate } from "../../schema/validate.ts";
import { RISK_LEVELS } from "../risk/options.ts";
import { refusedProfiles, sampleProfile } from "./fixtures.ts";
import { LEVELS, MODEL_NAMES, TOPICS } from "./practices.ts";
import { readProfile, TASK_CLASSES } from "./read.ts";

const SCHEMA = { $ref: "#/definitions/Profile", definitions: PROFILES_DEFINITIONS };
const codes = (value: unknown) => {
  const r = readProfile(value);
  return r.ok ? [] : r.rejections.map((x) => `${x.code} ${x.path}`);
};
const messages = (over: object) => {
  const r = readProfile({ ...sampleProfile(), ...over });
  return r.ok ? [] : r.rejections.map((x) => x.message);
};

test("the closed words are frozen, and the levels are those of the risk assessment", () => {
  assert.deepEqual(LEVELS, RISK_LEVELS);
  for (const list of [LEVELS, TOPICS, MODEL_NAMES, TASK_CLASSES, ...Object.values(TOPICS)])
    assert.ok(Object.isFrozen(list));
  assert.deepEqual(PROFILES_DEFINITIONS.TaskClass?.enum, [...TASK_CLASSES]);
});

test("a profile with every kind of practice is read as an equal copy", () => {
  const input = sampleProfile();
  const r = readProfile(input);
  assert.ok(r.ok);
  assert.deepEqual(r.value, input);
  assert.notEqual(r.value.practices[0], input.practices[0]);
  assert.deepEqual(validate(SCHEMA, input), []);
});

test("N1, N2, N3, N4, N5: every document of the corpus is refused with its code and pointer", () => {
  const corpus = refusedProfiles();
  assert.ok(corpus.length > 150);
  for (const { name, value, code, path } of corpus)
    assert.ok(codes(value).includes(`${code} ${path}`), `${name}: ${codes(value).join("; ")}`);
});

test("one missing field is one refusal", () => {
  assert.deepEqual(codes(sampleProfile({ applies: {} })), ["invalid-shape /applies/classes"]);
  assert.deepEqual(codes({ ...sampleProfile(), practices: [{ kind: "check" }] }), [
    "invalid-shape /practices/0/evidence",
  ]);
});

test("what the schema refuses, the reader refuses", () => {
  let refused = 0;
  for (const { name, value } of refusedProfiles()) {
    if (validate(SCHEMA, value).length === 0) continue;
    refused++;
    assert.ok(codes(value).length > 0, name);
  }
  assert.ok(refused > 80, String(refused));
});

test("N2: a getter, undefined, a function, a cycle, a hole and a class instance are no throw", () => {
  const getter = Object.defineProperty({ ...sampleProfile() }, "title", {
    enumerable: true,
    get: () => "A sample",
  });
  assert.deepEqual(codes(getter), ["invalid-shape /title"]);
  assert.deepEqual(codes(sampleProfile({ title: undefined })), ["invalid-shape /title"]);
  assert.deepEqual(codes(sampleProfile({ model: undefined })), ["invalid-shape /model"]);
  assert.deepEqual(codes(sampleProfile({ title: () => "a" })), ["invalid-shape /title"]);
  assert.deepEqual(codes(sampleProfile({ version: Number.NaN })), ["invalid-shape /version"]);
  const cycle: Record<string, unknown> = { ...sampleProfile() };
  cycle.applies = cycle;
  assert.match(codes(cycle)[0] ?? "", /^invalid-shape \/applies\/applies/);
  const holes: unknown[] = [{ kind: "acceptance" }];
  holes.length = 2;
  assert.deepEqual(codes(sampleProfile({ practices: holes })), ["invalid-shape /practices"]);
  const namedList = Object.assign([{ kind: "acceptance" }], { extra: 1 });
  assert.deepEqual(codes(sampleProfile({ practices: namedList })), ["invalid-shape /practices"]);
  assert.deepEqual(codes(sampleProfile({ applies: new Date(0) })), ["invalid-shape /applies"]);
  assert.deepEqual(codes(new Map()), ["invalid-shape /"]);
  const thrower = new Proxy(
    {},
    {
      ownKeys: () => {
        throw new Error("no");
      },
    },
  );
  assert.deepEqual(codes(thrower), ["invalid-shape /"]);
});

test("N2: a pair of characters is one, half of one is refused", () => {
  assert.deepEqual(codes(sampleProfile({ title: "a \u{1f600} b" })), []);
  for (const title of ["a\ud83d", "a\ud83db", "\ude00a", "\ud83d\ud83d", "\ud83d\uffee"])
    assert.deepEqual(codes(sampleProfile({ title })), ["invalid-shape /title"]);
});

test("a message shows unknown input in quotes, on one line and cut", () => {
  assert.deepEqual(messages({ "a\u2028b": 1 }), ['unknown key "a\\u2028b"']);
  assert.deepEqual(messages({ ["k".repeat(300)]: 1 }), [`unknown key "${"k".repeat(100)}..."`]);
  const [message] = messages({ applies: { classes: ["x\u202e"] } });
  assert.match(message ?? "", /^"x\\u202e" is not one of bug-fix, /);
});

test("N3: a longer word that holds a model name is no model name", () => {
  const text = "The octopuses opusculum in a magnum-opuses llamas claudette way.";
  assert.deepEqual(codes(sampleProfile({ practices: [{ kind: "advice", text }] })), []);
});

test("a text of the longest size passes, and a text may read like the key of a guardrail", () => {
  const practices = [
    { kind: "acceptance" },
    { kind: "check", evidence: "e".repeat(100) },
    { kind: "constraint", text: "acceptance" },
    { kind: "advice", text: "t".repeat(500) },
    { kind: "record", evidence: "e".repeat(100) },
    { kind: "review", evidence: "security-review" },
  ];
  assert.deepEqual(codes(sampleProfile({ practices, id: "i".repeat(100) })), []);
});
