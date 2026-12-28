// ADLC D1 (ex-workflow #63, docs/adlc/specs/D1-spec.md section 12): the example profiles.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readProfile, TASK_CLASSES } from "../src/common/profiles/read.ts";
import { resolvePlan } from "../src/common/profiles/resolve.ts";
import type { Profile } from "../src/common/profiles/types.ts";
import { activeAt } from "../src/common/profiles/view.ts";
import { PROFILES_DEFINITIONS } from "../src/schema/generated.ts";
import { validate } from "../src/schema/validate.ts";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "../docs/adlc/profiles");
const files = readdirSync(DIR);
const documents = files.map((f) => JSON.parse(readFileSync(path.join(DIR, f), "utf8")) as unknown);
const profiles = documents.map((d): Profile => {
  const r = readProfile(d);
  return r.ok ? r.value : assert.fail(JSON.stringify(r.rejections));
});

test("P11: each class has one example, valid by the schema and by the reader", () => {
  const schema = { $ref: "#/definitions/Profile", definitions: PROFILES_DEFINITIONS };
  for (const d of documents) assert.deepEqual(validate(schema, d), []);
  assert.deepEqual(
    files,
    profiles.map((p) => `${p.id}.json`),
  );
  assert.deepEqual(new Set(profiles.flatMap((p) => p.applies.classes)), new Set(TASK_CLASSES));
  assert.equal(profiles.length, TASK_CLASSES.length);
});

test("P11: each class gives a plan from its example", () => {
  for (const name of TASK_CLASSES) {
    const operator = { by: "kk", reason: "example", class: name };
    const r = resolvePlan({ item: { id: "T-1", type: "task" }, offered: profiles, operator });
    assert.ok(r.ok, name);
    assert.deepEqual(r.value.profiles, [`${name}@1`]);
  }
});

test("a story that is handed over as a release gets the table of section 12", () => {
  const operator = { by: "kk", reason: "hand over", class: "release" as const };
  const r = resolvePlan({ item: { id: "T-1", type: "story" }, offered: profiles, operator });
  assert.ok(r.ok);
  const plan = r.value;
  const at = (level: "low" | "medium" | "high" | "critical") =>
    activeAt(plan, level)
      .filter((q) => q.practice.kind !== "action")
      .map((q) => `${q.key} ${q.sources.join(", ")}`);
  const low = [
    "acceptance feature@1, release@1",
    "check:package-check release@1",
    "check:test-run feature@1, release@1",
    "review:code-review feature@1, release@1",
  ];
  const medium = [low[0]!, "approval:human floor, release@1", ...low.slice(1)];
  const high = [
    ...medium.slice(0, 3),
    "check:rollback-check release@1",
    ...medium.slice(3),
    "review:security-review floor",
  ];
  assert.deepEqual(at("low"), low);
  assert.deepEqual(at("medium"), medium);
  assert.deepEqual(at("high"), high);
  assert.deepEqual(at("critical"), high);
});
