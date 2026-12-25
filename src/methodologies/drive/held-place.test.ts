// A held unit and the concurrency of the job (spec 33.10), and what `order.ts` still does (33.4).
import { test } from "node:test";
import assert from "node:assert/strict";
import { preview } from "../../core/preview.ts";
import { openJob, start, T0 } from "./fixtures.ts";
import type { DriveModule } from "./hooks.ts";
import { composeDrive } from "./methodology.ts";

const holds = (held: (id: string) => boolean): DriveModule => ({
  id: "claims",
  unit: {},
  job: {},
  record: {},
  config: {},
  hold: (_ctx, item) => (held(item.id) ? { reason: "held", fix: "wait" } : undefined),
});
const units = (...ids: string[]) =>
  ids.map((id, n) => ({ item: { id, title: id, priority: 100 - n } }));

test("with concurrency 1 a held unit that comes first leaves the place to the next one", () => {
  const m = composeDrive([holds((id) => id === "R")]);
  const s = openJob(units("R", "A"), { m, config: { concurrency: 1 } });
  assert.deepEqual(
    start(s, m).briefs.map((b) => b.item.id),
    ["A"],
  );
});

test("with concurrency 2 both free units start, and preview says so", () => {
  const m = composeDrive([holds((id) => id === "R")]);
  const s = openJob(units("A", "R", "B"), { m, config: { concurrency: 2 } });
  assert.deepEqual(
    start(s, m).briefs.map((b) => b.item.id),
    ["A", "B"],
  );
  assert.deepEqual(preview(s, m, { now: T0 }).ready, ["A", "B"]);
});

test("held units stand last, so a job of many does not write them all into every plan", () => {
  const many = Array.from({ length: 40 }, (_, n) => `H${n}`);
  const m = composeDrive([holds((id) => id.startsWith("H"))]);
  const s = openJob(units(...many, "A", "B"), { m, config: { concurrency: 2 } });
  const r = start(s, m);
  assert.deepEqual(
    r.briefs.map((b) => b.item.id),
    ["A", "B"],
  );
  const event = r.state.events.filter((e) => e.type === "planner.resolved").at(-1)!;
  assert.deepEqual((event.payload as { skipped: unknown }).skipped, []);
});
