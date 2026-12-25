import { test } from "node:test";
import assert from "node:assert/strict";
import { WorkflowError } from "../errors.ts";
import { createState } from "../state.ts";
import { requireRole } from "./require.ts";

const role = {
  id: "dev",
  name: "dev",
  modelTier: "small" as const,
  capabilities: [],
  canApprove: [],
  inputs: [],
  outputs: [],
  do_not: [],
};
const state = (roles: (typeof role)[]) =>
  createState({
    methodology: "kanban",
    config: {},
    stages: [],
    roles,
    now: "2026-12-25T00:00:00.000Z",
  });

test("an unknown role is refused with the registered ones; a prototype name is unknown", () => {
  assert.equal(requireRole(state([role]), "dev").id, "dev");
  for (const [roles, id, known] of [
    [[role], "constructor", "dev"],
    [[], "dev", "(none)"],
  ] as const)
    assert.throws(
      () => requireRole(state([...roles]), id),
      (e) =>
        e instanceof WorkflowError &&
        e.code === "unknown-role" &&
        e.message === `role "${id}" does not exist` &&
        e.fix === `registered roles: ${known}`,
    );
});
