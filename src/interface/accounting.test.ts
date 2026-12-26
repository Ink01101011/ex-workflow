import { test } from "node:test";
import assert from "node:assert/strict";
import { complete, correctAccounting, init, next } from "../index.ts";
import { drive } from "../methodologies/drive/index.ts";

const T0 = "2026-12-26T00:00:00.000Z";
const m = drive();

/** A job with one finished unit "A" that ran on "m1". */
function finished(models?: Record<string, string[]>) {
  const { state } = init({ methodology: m, config: {}, now: T0 });
  const job = { id: "j", goal: "g", ...(models && { models }) };
  const units = [{ item: { id: "A", title: "a" } }];
  const opened = m.ceremonies["open"]!(state, { by: "planner", now: T0, job, units }).state;
  const s = next(opened, m, { now: T0 }).state;
  const { role } = s.items["A"]!;
  return complete(
    s,
    m,
    { item: "A", role: role!, produced: [], notes: "", do_not: [], open_questions: [] },
    {
      item: "A",
      role: role!,
      model: "m1",
      tokensIn: 5,
      tokensOut: 0,
      durationMs: 1,
      startedAt: T0,
      endedAt: T0,
    },
    T0,
  ).state;
}

test("a corrected model must be one the job allows for the role", () => {
  const s = finished({ implementer: ["m1", "m2"] });
  assert.equal(s.accounting[0]!.role, "implementer");
  assert.throws(() => correctAccounting(s, "A", { model: "m3" }, "human", T0), {
    code: "accounting-invalid",
    message: 'role "implementer" may not run on model "m3"; allowed: m1, m2',
  });
  assert.equal(correctAccounting(s, "A", { model: "m2" }, "human", T0).accounting[0]!.model, "m2");
  // figures alone say nothing about the model
  assert.equal(correctAccounting(s, "A", { tokensIn: 9 }, "human", T0).accounting[0]!.tokensIn, 9);
});

test("without a list for the role any model may be named", () => {
  for (const s of [finished(), finished({ reviewer: ["m1"] })])
    assert.equal(
      correctAccounting(s, "A", { model: "m3" }, "human", T0).accounting[0]!.model,
      "m3",
    );
});

test("only a model that is given is checked, for the role of the line it is given for", () => {
  const s = finished({ implementer: ["m1"], reviewer: ["m2"] });
  // the job allows another model since the line was written, and there is a second line
  const later = structuredClone(s) as unknown as {
    ext: { drive: { job: { models: Record<string, string[]> } } };
  } & typeof s;
  later.ext.drive.job.models = { implementer: ["m3"], reviewer: ["m2", "m4"] };
  later.accounting.push({ ...s.accounting[0]!, role: "reviewer", model: "m2" });
  const fix = (patch: object, line?: number) =>
    correctAccounting(later, "A", patch, "human", T0, line).accounting;
  assert.equal(fix({ tokensIn: 9 }, 1)[0]!.tokensIn, 9);
  assert.equal(fix({ model: "m3" }, 1)[0]!.model, "m3");
  assert.equal(fix({ model: "m4" })[1]!.model, "m4");
  assert.throws(() => fix({ model: "m3" }), /role "reviewer" may not run on model "m3"/);
});
