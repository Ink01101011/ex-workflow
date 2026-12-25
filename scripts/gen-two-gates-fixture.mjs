// Regenerates test/fixtures/two-gates/scrum.json: a sprint in which release 1.4.2 approved the first of
// two gate decisions about A, moved A on to its review and left the second decision open. B went back to
// work when a blocker was cleared, although a gate decision about it is open.
// The CLI cannot ask a decision, so this calls the library of that release.
// Run: pnpm exec tsx scripts/gen-two-gates-fixture.mjs <src/index.ts of a checkout of tag v1.4.2>
// Then run `pnpm format`; the file is never edited by hand.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const entry = process.argv[2];
if (!entry) throw new Error("name the src/index.ts of a checkout of tag v1.4.2");
const old = await import(pathToFileURL(resolve(entry)).href);
if (old.VERSION !== "1.4.2") throw new Error(`need release 1.4.2, got ${old.VERSION}`);
const { scrum } = await import(
  pathToFileURL(join(dirname(resolve(entry)), "methodologies", "scrum", "index.ts")).href
);

const at = (minute) => new Date(Date.UTC(2026, 11, 2, 9, minute)).toISOString();
const m = scrum();
const config = { sprintBudget: { tokens: 100000 }, productGoal: "ship", definitionOfDone: [] };
let s = old.init({ methodology: m, config, now: at(0) }).state;
for (const id of ["A", "B"])
  s = old.addItem(s, { id, title: id, weight: 1, acceptance: ["ok"] }, "product-owner", at(1));
s = m.ceremonies.plan(s, { by: "scrum-master", now: at(2), goal: "g", items: ["A", "B"] }).state;
s = old.next(s, m, { now: at(3) }).state;
for (const question of ["is the design right?", "is the cost right?"])
  s = old.raisePending(s, { kind: "gate", item: "A", question }, at(4));
s = old.decide(s, "p1", "approve", "human", "yes", at(5), m);
s = old.raisePending(s, { kind: "gate", item: "B", question: "is it safe?" }, at(6));
s = old.raiseBlocker(s, "B", "no access", "human", "human", at(7));
s = old.clearBlocker(s, "B", "B-b1", "human", at(8));

const out = join(dirname(fileURLToPath(import.meta.url)), "..", "test", "fixtures", "two-gates");
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "scrum.json"), JSON.stringify(s, null, 2));
const places = Object.values(s.items).map((i) => `${i.id} ${i.stage}/${i.status}`);
console.log(`${places.join(", ")}, open: ${s.pending.map((p) => p.id)}`);
