// Size of a drive state, and time of one next() plus one complete(), for a job of n units (default
// 300; design spec section 33.3). Run: pnpm exec tsx scripts/measure-drive-state.ts [n] [concurrency] [chains]
import { performance } from "node:perf_hooks";
import { complete, init, next } from "../src/index.ts";
import { drive, type DriveWorkflow } from "../src/methodologies/drive/index.ts";

const n = Number(process.argv[2] ?? 300);
const concurrency = Number(process.argv[3] ?? 10);
const chains = Number(process.argv[4] ?? 10);
const now = "2026-12-25T00:00:00.000Z";
const id = (i: number) => `U${i}`;
const text = (length: number) => "The unit changed one module and its test. ".repeat(20).slice(0, length);

let s: DriveWorkflow = init({ methodology: drive(), config: { concurrency }, now }).state;
const units = Array.from({ length: n }, (_, i) => ({
  item: {
    id: id(i),
    title: `Unit ${i} of the job`,
    // `chains` chains side by side
    dependsOn: i < chains ? [] : [id(i - chains)],
    acceptance: [text(80)],
  },
  unit: { brief_path: `briefs/${id(i)}.md`, verify: "run the tests", touches: [`src/m${i}.ts`] },
}));
const t0 = performance.now();
s = drive().ceremonies["open"]!(s, {
  by: "planner",
  now,
  job: { id: "job1", goal: "Ship it", constraints: [text(200)] },
  budget: { tokens: 1e9 },
  units,
}).state;
const open = performance.now() - t0;

const times: number[] = [];
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
const atOpen = bytes(s);
const running: string[] = [];
let finished = 0;
while (finished < n) {
  const t = performance.now();
  const r = next(s, drive(), { now });
  running.push(...r.briefs.map((b) => b.item.id));
  const item = running.shift();
  if (item === undefined) throw new Error(`nothing runs, ${finished} of ${n} finished`);
  const role = r.state.items[item]!.role!;
  s = complete(
    r.state,
    drive(),
    { item, role, produced: [{ kind: "commit", ref: "0".repeat(40) }], notes: text(600), do_not: [], open_questions: [] },
    { item, role, model: "m", tokensIn: 200_000, tokensOut: 5_000, durationMs: 2_000_000, startedAt: now, endedAt: now },
    now,
  ).state;
  times.push(performance.now() - t);
  finished += 1;
}
const mean = (xs: number[]) => Number((xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2));
const byType: Record<string, number> = {};
for (const e of s.events) byType[e.type] = (byType[e.type] ?? 0) + bytes(e);
console.log(
  JSON.stringify(
    {
      units: n,
      concurrency,
      openMs: Math.round(open),
      nextPlusCompleteMs: {
        mean: mean(times),
        first20: mean(times.slice(0, 20)),
        last20: mean(times.slice(-20)),
        // oxlint-disable-next-line unicorn/no-array-sort
        max: Number([...times].sort((a, b) => b - a)[0]!.toFixed(2)),
      },
      stateBytes: { atOpen, atEnd: bytes(s), items: bytes(s.items), events: bytes(s.events), accounting: bytes(s.accounting), drive: bytes(s.ext) },
      eventBytes: byType,
    },
    null,
    2,
  ),
);
