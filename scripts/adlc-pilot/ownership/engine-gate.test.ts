// A probe of the gate that the engine has today, to say what this pilot has to score itself.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkGate } from "../../../src/core/gates.ts";
import { addEvidence } from "../../../src/core/items/evidence.ts";
import { addItem, getItem } from "../../../src/core/items/record.ts";
import { init } from "../../../src/core/methodology.ts";
import type { Gate, Role } from "../../../src/core/types.ts";
import { kanban } from "../../../src/methodologies/kanban/index.ts";

const now = "2026-12-29T00:00:00.000Z";
const owner = (id: string): Role => ({
  id,
  name: id,
  modelTier: "small",
  capabilities: ["approve-gate"],
  canApprove: ["owners"],
  inputs: [],
  outputs: [],
  do_not: [],
});
const roles = [
  ...kanban().defaultRoles(kanban().validateConfig({})),
  owner("billing"),
  owner("reports"),
];
const gate: Gate = {
  id: "owners",
  requires: [{ capability: "approve-gate" }, { capability: "approve-gate" }],
  evidence: ["diff"],
  onFail: { action: "block" },
};
let state = init({ methodology: kanban(), config: {}, roles, now }).state;
state = addItem(state, { id: "T-1", title: "t", acceptance: ["a"] }, "human", now);
const check = (s: typeof state, by: string) => checkGate(s, getItem(s, "T-1"), gate, by).outcome;

test("the gate asks for evidence on the item, not for evidence that the approver saw", () => {
  assert.equal(check(state, "billing"), "fail");
  const given = addEvidence(state, "T-1", { kind: "diff", ref: "d1", by: "pricing" }, now);
  // nothing records that billing opened d1
  assert.equal(check(given, "billing"), "pass");
});

test("one approver passes a gate that lists two requirements", () => {
  const given = addEvidence(state, "T-1", { kind: "diff", ref: "d1", by: "pricing" }, now);
  assert.equal(check(given, "billing"), "pass");
  assert.equal(check(given, "reports"), "pass");
});
