import { test } from "node:test";
import assert from "node:assert/strict";
import { guidanceChanges, loosenedTo, rowChanges } from "./dry-run.ts";
import { loosened } from "./loosened.ts";
import type { Practice, Profile } from "./types.ts";

const of = (practices: Practice[], classes: Profile["applies"]["classes"] = ["bug-fix"]) =>
  ({ id: "p", version: 1, title: "p", applies: { classes }, practices }) as Profile;
const TEST: Practice = { kind: "check", evidence: "test-run" };
const deploy = (maxTtlMs: number, use: "once" | "attempt"): Practice => ({
  kind: "action",
  action: "deploy",
  issuer: { capability: "release" },
  use,
  maxTtlMs,
});
const FLOOR = ["approval", "review:security-review"];

test("NE38: a version against itself, and nothing against nothing, has no difference", () => {
  const p = of([TEST, deploy(5, "once"), { kind: "advice", text: "x" }]);
  assert.deepEqual([rowChanges(p, p), guidanceChanges(p, p)], [[], []]);
  assert.deepEqual([rowChanges(null, null), guidanceChanges(null, null)], [[], []]);
});

test("PE10: each guardrail that differs has its change, and before and after in words", () => {
  const was = of([TEST, { kind: "check", evidence: "old" }, deploy(5, "once")]);
  const now = of([
    { ...TEST, from: "high" },
    { kind: "record", evidence: "log" },
    deploy(5, "once"),
  ]);
  assert.deepEqual(rowChanges(was, now), [
    { key: "check:old", change: "gone", before: "from low" },
    { key: "check:test-run", change: "looser", before: "from low", after: "from high" },
    { key: "record:log", change: "new", after: "from low" },
  ]);
  const optional: Practice = { ...TEST, optional: true };
  assert.deepEqual(rowChanges(of([optional]), of([TEST])), [
    { key: "check:test-run", change: "stricter", before: "from low, optional", after: "from low" },
  ]);
  const [action] = rowChanges(of([deploy(5, "attempt")]), of([deploy(9, "once")]));
  assert.deepEqual(action, {
    key: "action:deploy",
    change: "looser",
    before: 'from low, approved by a role with "release", use attempt, for 5 ms at most',
    after: 'from low, approved by a role with "release", use once, for 9 ms at most',
  });
  const human = { ...deploy(5, "once"), issuer: "human" } as Practice;
  assert.match(rowChanges(of([deploy(5, "once")]), of([human]))[0]!.after!, /by a person/);
});

test("PE10: classes come and go by name, sorted with the rows", () => {
  assert.deepEqual(rowChanges(of([TEST], ["bug-fix"]), of([TEST], ["feature"])), [
    { key: "class:bug-fix", change: "gone" },
    { key: "class:feature", change: "new" },
  ]);
});

test("PE10: guidance is word for word, and another value of a choice is one gone and one new", () => {
  const design = (value: string): Practice => ({ kind: "choice", topic: "design", value });
  const was = of([design("one"), { kind: "constraint", text: "a" }]);
  const now = of([design("alternatives"), { kind: "advice", text: "a" }]);
  assert.deepEqual(guidanceChanges(was, now), [
    { change: "gone", kind: "choice", text: "design: one" },
    { change: "gone", kind: "constraint", text: "a" },
    { change: "new", kind: "advice", text: "a" },
    { change: "new", kind: "choice", text: "design: alternatives" },
  ]);
});

test("NE34: to nothing every row and class gets looser, but what the floor asks alone", () => {
  const own = of([TEST, { kind: "approval", by: "human", from: "high" }]);
  assert.deepEqual(loosenedTo(own, null), ["check:test-run", "class:bug-fix"]);
  assert.deepEqual(loosenedTo(own, of([])), loosened(own, of([])));
  const all = of([TEST]);
  assert.deepEqual(
    rowChanges(null, all).map((r) => r.key),
    ["check:test-run", "class:bug-fix"],
  );
  assert.ok(!rowChanges(all, null).some((r) => FLOOR.includes(r.key)));
});

test("PE10: the level from which the profile applies counts for each row", () => {
  const was = of([TEST]);
  const now = { ...was, applies: { ...was.applies, from: "medium" as const } };
  assert.deepEqual(rowChanges(was, now), [
    { key: "check:test-run", change: "looser", before: "from low", after: "from medium" },
  ]);
});
