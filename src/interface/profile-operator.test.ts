// D1 spec section 5 (N43): the operator of a plan has made nothing of the item.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { drive } from "../methodologies/drive/index.ts";
import { methodologyFactory } from "../registry.ts";
import { EVIDENCE_KEY, recordSubject } from "./evidence-state.ts";
import { writeExt } from "./ext.ts";
import { operatorProblems } from "./profile-operator.ts";
import { ARTIFACT, COMMIT } from "../common/adlc/fixtures.ts";
import { HOSTS, must, NOW, Run, site, type Worker } from "./profiles.fixtures.ts";

const { flowOf } = site(methodologyFactory, drive, readFileSync);
const LEAD: Worker = { role: "lead", actor: "agent-lead" };
const problems = (run: Run, by = "lead") =>
  operatorProblems(run.s, run.item, by).map((r) => `${r.code} ${r.path} ${r.message}`);
const MADE = /^grant-denied \/operator\/by role "lead" has made a part of "T-1": ask a person/;
/** The author starts; `sent` says who else was sent into that run. */
const started = (sent: (r: Run) => unknown = () => {}): Run => {
  const run = new Run(flowOf("kanban")).ground().plan().next().sent();
  sent(run);
  return run.finish({ produced: [{ kind: "test-output", ref: "ci" }] });
};

test("N43: a role that was sent into the run of the author is no operator, whatever it was sent for", () => {
  for (const kinds of [undefined, ["design-note"], ["code-review"]]) {
    const run = started((r) => r.sent(LEAD, "h-1", kinds));
    assert.equal(problems(run).length, 1, String(kinds));
    assert.match(problems(run)[0]!, MADE);
    // the way out: a person
    assert.deepEqual(problems(run, "human"), []);
  }
  // sent when the work was done already, it made nothing
  assert.deepEqual(problems(started()), []);
  assert.deepEqual(problems(started().next().sent(LEAD, "h-1", ["code-review"])), []);
});

test("N43: who delivered the artifact is no operator", () => {
  const run = started().next();
  const deliver = (by: Worker, digit = "") => {
    const input = {
      item: run.id,
      commit: digit ? digit.repeat(40) : COMMIT,
      artifactDigest: digit ? (`sha256:${digit.repeat(64)}` as const) : ARTIFACT,
      stage: "delivered" as const,
      hostId: "host-1",
      by,
    };
    run.s = must(recordSubject(run.s, input, HOSTS, NOW));
  };
  deliver(run.worker);
  assert.deepEqual(problems(run), []);
  deliver(LEAD, "7");
  assert.match(problems(run)[0]!, MADE);
});

test("N43: an author whose run has no record leaves only roles that were never sent, and a person", () => {
  const run = new Run(flowOf("kanban")).ground().plan().next();
  run.finish({ produced: [{ kind: "test-output", ref: "ci" }] });
  assert.deepEqual(problems(run), []);
  run.next().sent(LEAD, "h-1", ["code-review"]);
  assert.match(problems(run)[0]!, MADE);
  assert.deepEqual(problems(run, "human"), []);
});

test("N43: an evidence book that cannot be read says nothing about a role", () => {
  const run = started();
  run.s = writeExt(run.s, EVIDENCE_KEY, null);
  assert.match(problems(run)[0]!, /^invalid-shape \/book/);
  assert.deepEqual(problems(run, "human"), []);
});
