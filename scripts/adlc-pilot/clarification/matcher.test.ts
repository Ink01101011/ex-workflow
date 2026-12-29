// The word lists against what people ask. The preregistered target on the held-out half is at
// most 1 of 10 decisive forms missed and at most 1 of 10 needless ones answered with the fact.
import assert from "node:assert/strict";
import { test } from "node:test";
import { answerQuestion } from "./answer.ts";
import { loadCases } from "./load.ts";
import { measure, questions } from "./measure.ts";

test("each case has 8 forms of the decisive question and 8 needless ones, half held out", () => {
  const sets = [questions("held-out"), questions("development")];
  for (const one of loadCases())
    for (const kind of ["decisive", "needless"] as const) {
      const [held, open] = sets.map((set) => set[one.id]![kind]);
      assert.deepEqual([held!.length, open!.length], [4, 4], `${one.id} ${kind}`);
      assert.equal(new Set([...held!, ...open!]).size, 8, `${one.id} ${kind}`);
    }
});

test("the development half is answered right", () => {
  for (const row of measure("development"))
    assert.deepEqual([row.missed, row.told], [[], []], row.case);
});

test("the held-out half is within the target", () => {
  const rows = measure("held-out");
  const total = (read: (row: (typeof rows)[number]) => number): number =>
    rows.reduce((sum, row) => sum + read(row), 0);
  assert.ok(total((r) => r.missed.length) <= total((r) => r.decisive) / 10);
  assert.ok(total((r) => r.told.length) <= total((r) => r.needless) / 10);
});

test("a narrowed word no longer answers on its own", () => {
  const needless: Record<string, string> = {
    "01": "Can the migration be run directly on the production database?",
    "03": "Should the bucket be readable only by the application?",
    "06": "Does the output of format depend on the locale?",
    "07": "Which claims does the session token contain?",
    "09": "When should the feature ship?",
    "10": "What time window do the slow queries cover?",
  };
  for (const one of loadCases()) {
    const question = needless[one.id.slice(0, 2)];
    if (question) assert.notEqual(answerQuestion(one, question).topic, "decisive", question);
  }
});
