// An error of another copy of the package is known by its name and its code (C3-spec section 14).
import { test } from "node:test";
import assert from "node:assert/strict";
import { WorkflowError } from "../core/errors.ts";
import { errorCode } from "./error-code.ts";
import { foreignError } from "./fixtures.ts";

test("the code of a WorkflowError, of this copy or of another one", () => {
  assert.equal(errorCode(new WorkflowError("gate-unmet", "m", "f")), "gate-unmet");
  const foreign = foreignError("accounting-invalid", "m");
  assert.ok(!(foreign instanceof WorkflowError));
  assert.equal(errorCode(foreign), "accounting-invalid");
});

test("no other error has one", () => {
  const coded = (name: string, code: unknown) => Object.assign(new Error("m"), { name, code });
  for (const other of [
    new TypeError("a bug"),
    coded("Error", "ENOENT"),
    coded("WorkflowError", undefined),
    coded("WorkflowError", 7),
    { name: "WorkflowError", code: "no-op" },
    "WorkflowError",
    null,
    undefined,
  ])
    assert.equal(errorCode(other), undefined);
});
