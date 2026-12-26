import { test } from "node:test";
import assert from "node:assert/strict";
import { complete } from "../src/core/complete.ts";
import { WorkflowError } from "../src/core/errors.ts";
import type { Accounting } from "../src/core/types.ts";
import { finish, openJob, start, T0 } from "../src/methodologies/drive/fixtures.ts";
import { drive } from "../src/methodologies/drive/index.ts";

const refused = (code: string, about: RegExp) => (e: unknown) =>
  e instanceof WorkflowError && e.code === code && about.test(e.message);

test("drive: the accounting is of the item and the role of the handoff", () => {
  const units = [{ item: { id: "A", title: "a" } }, { item: { id: "B", title: "b" } }];
  const job = { id: "j", goal: "g", models: { implementer: ["m1"] } };
  const s = start(openJob(units, { job })).state;
  const end = (line: Partial<Accounting>) =>
    complete(
      s,
      drive(),
      { item: "A", role: "implementer", produced: [], notes: "n", do_not: [], open_questions: [] },
      {
        item: "A",
        role: "implementer",
        model: "m1",
        tokensIn: 1,
        tokensOut: 0,
        durationMs: 1,
        startedAt: T0,
        endedAt: T0,
        ...line,
      },
      T0,
    ).state;
  const other = (line: Partial<Accounting>) =>
    assert.throws(() => end(line), refused("rule-violation", /accounting is of "/));
  other({ item: "B" });
  other({ role: "reviewer" });
  other({ role: "reviewer", model: "other" });
  other({ item: undefined as unknown as string });
  assert.throws(() => end({ model: "other" }), refused("accounting-invalid", /may not run on/));
  assert.equal(end({}).items.A!.status, "done");
});

test("drive: a ref of a handoff has a length limit, also without a workspace path", () => {
  const s = start(openJob([{ item: { id: "A", title: "a" } }])).state;
  const end = (length: number, verdict: "done" | "partial") =>
    finish(s, "A", { verdict, produced: [{ kind: "log", ref: "x".repeat(length) }] }).state;
  for (const verdict of ["done", "partial"] as const) {
    assert.throws(
      () => end(4097, verdict),
      (e) =>
        refused("rule-violation", /has 4097 characters/)(e) && (e as Error).message.length < 400,
    );
    assert.equal(end(4096, verdict).events.at(-1)!.type, "item.completed");
  }
});
