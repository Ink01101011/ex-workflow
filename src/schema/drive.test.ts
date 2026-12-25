import { test } from "node:test";
import assert from "node:assert/strict";
import { init } from "../index.ts";
import { openJob, T0 } from "../methodologies/drive/fixtures.ts";
import { drive } from "../methodologies/drive/index.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { driveStateSchema, validate, workflowStateSchema } from "./index.ts";

const at = (v: unknown) =>
  validate(driveStateSchema, JSON.parse(JSON.stringify(v))).map((e) => `${e.path} ${e.keyword}`);
const job = openJob([{ item: { id: "A", title: "a" }, unit: { touches: ["src"] } }]);

test("driveStateSchema takes a drive state before and after open", () => {
  assert.deepEqual(at(init({ methodology: drive(), config: {}, now: T0 }).state), []);
  assert.deepEqual(at(job), []);
});

test("driveStateSchema refuses the state of another methodology, also a renamed one", () => {
  const board = init({ methodology: kanban(), config: {}, now: T0 }).state;
  assert.ok(at(board).includes("/methodology const"));
  assert.ok(at({ ...board, methodology: "drive" }).some((e) => e.startsWith("/config/")));
  assert.deepEqual(at({ ...job, methodology: "scrum" }), ["/methodology const"]);
});

test("driveStateSchema looks into the config and ext.drive", () => {
  assert.deepEqual(at({ ...job, config: { concurrency: "3" } }), ["/config/concurrency type"]);
  const record = job.ext!["drive"] as object;
  assert.deepEqual(at({ ...job, ext: { drive: { ...record, runs: [{ id: "A#1" }] } } }), [
    "/ext/drive/runs/0/item required",
  ]);
  assert.deepEqual(at({ ...job, ext: { drive: { ...record, zz: 1 } } }), [
    "/ext/drive/zz additionalProperties",
  ]);
});

test("the document resolves every $ref and leaves workflowStateSchema as it was", () => {
  for (const [, name] of JSON.stringify(driveStateSchema).matchAll(/#\/definitions\/([^"]+)/g))
    assert.ok(Object.hasOwn(driveStateSchema.definitions, name!), name);
  assert.ok(validate(workflowStateSchema, job).some((e) => e.path === "/methodology"));
});
