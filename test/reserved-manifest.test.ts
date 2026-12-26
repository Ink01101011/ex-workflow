import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadState, saveState } from "../src/adapters/index.ts";
import { next } from "../src/core/brief.ts";
import { WorkflowError } from "../src/core/errors.ts";
import { addItem } from "../src/core/items/record.ts";
import { init } from "../src/core/methodology.ts";
import { kanban } from "../src/methodologies/kanban/index.ts";

const T0 = "2026-12-26T00:00:00.000Z";

const m = kanban();

/** A project with the manifest `x.json` for a role `id`; `held`: the state holds such a role too. */
async function project(id: string, held: boolean): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "exwf-manifest-"));
  let s = init({ methodology: m, config: {}, now: T0 }).state;
  const deliverer = Object.values(s.roles).find((r) => r.capabilities.includes("deliver"))!;
  s = addItem(s, { id: "A", title: "a", acceptance: ["x"] }, "human", T0);
  s = m.ceremonies["replenishment"]!(s, { by: "human", now: T0, items: ["A"] }).state;
  const folder = path.join(root, ".workflow", "roles");
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "x.json"), JSON.stringify({ ...deliverer, id }));
  s = { ...s, items: { A: { ...s.items.A!, role: id } } };
  if (held) s = { ...s, roles: { ...s.roles, [id]: { ...deliverer, id } } };
  await saveState(root, s);
  return root;
}
const refuses = (text: RegExp) => (e: unknown) =>
  e instanceof WorkflowError && e.code === "invalid-input" && text.test(e.message);

test("a role manifest named human or system is refused when it is read", async () => {
  for (const id of ["human", "system"]) {
    const root = await project(id, false);
    try {
      await assert.rejects(
        loadState(root),
        refuses(new RegExp(`x\\.json: role id "${id}" is reserved`)),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("a state that holds such a role loads, and the role does no work", async () => {
  const root = await project("human", true);
  try {
    const s = await loadState(root);
    assert.throws(() => next(s, m, { now: T0 }), refuses(/"human" is reserved/));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
