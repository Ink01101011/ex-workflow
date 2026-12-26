// Work that grows with its input, not faster: counted in executed blocks, never in time. The counter
// starts before the first import, because V8 counts a function that was compiled earlier in another way.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Session } from "node:inspector";
import { setFlagsFromString } from "node:v8";
import type { Accounting, Handoff } from "../src/core/types.ts";

interface Coverage {
  result: Array<{ url: string; functions: Array<{ ranges: Array<{ count: number }> }> }>;
}
// an optimized caller takes a small function in, and that one is not counted any more
for (const compiler of ["opt", "maglev", "sparkplug"]) setFlagsFromString(`--no-${compiler}`);
const session = new Session();
session.connect();
const post = (method: string, params: object = {}): unknown => {
  let answer: unknown;
  // a session of the own thread answers before `post` returns
  session.post(method, params, (error, result) => {
    if (error) throw error;
    answer = result;
  });
  return answer;
};
post("Profiler.enable");
post("Profiler.startPreciseCoverage", { callCount: true, detailed: true });

const { addEvidence, addItem, complete, init, next } = await import("../src/index.ts");
const { drive } = await import("../src/methodologies/drive/index.ts");
const { kanban, DEFAULT_COLUMNS } = await import("../src/methodologies/kanban/index.ts");
const { foldersBelow } = await import("../src/methodologies/drive/workspace-text.ts");

let blocks = 0;
function counted<T>(work: () => T): T {
  post("Profiler.takePreciseCoverage");
  const answer = work();
  blocks = 0;
  for (const { url, functions } of (post("Profiler.takePreciseCoverage") as Coverage).result)
    if (/\/src\/(?:core|methodologies)\//.test(url))
      for (const { ranges } of functions) for (const { count } of ranges) blocks += count;
  return answer;
}

/** `run` gives named counts for a size; none may grow by more than `most` when the size doubles. */
function grows(sizes: number[], run: (n: number) => Record<string, number>, most = 2.3) {
  let before = run(sizes[0]!);
  for (const n of sizes.slice(1)) {
    const now = run(n);
    for (const [name, count] of Object.entries(now)) {
      assert.ok(count > n / 8, `${name} was not counted: ${count} blocks at ${n}`);
      const ratio = count / before[name]!;
      assert.ok(ratio <= most, `${name} grew x${ratio.toFixed(2)} from ${n / 2} to ${n}`);
    }
    before = now;
  }
}
const measured = () => blocks;
const at = (s: number) => new Date(Date.UTC(2026, 0, 5) + s * 1000).toISOString();
const handoff = (item: string, role: string, more: Partial<Handoff> = {}): Handoff => ({
  item,
  role,
  produced: [],
  notes: "n",
  do_not: [],
  open_questions: [],
  ...more,
});
const line = (item: string, role: string): Accounting => ({
  item,
  role,
  model: "m",
  tokensIn: 1000,
  tokensOut: 200,
  durationMs: 1000,
  startedAt: at(0),
  endedAt: at(1),
});

test("a text costs what its length costs, however its codes are nested", () => {
  const nested = (n: number) => `/w/job${"/b".repeat(n / 4)}%${"25".repeat(n / 4 - 5)}2fb`;
  const mixed = (n: number) => `j${"/b".repeat(n / 4)}\\?%${"25".repeat(n / 4 - 5)}2f\t b`;
  const places = (text: string) => {
    counted(() => foldersBelow(text, ["W", "JOB"], [["W", "JOB", "WT"]], 2));
    return measured();
  };
  grows([512, 1024, 2048, 4096], (n) => ({
    nested: places(nested(n)),
    mixed: places(mixed(n)),
    dots: places(`/w/job/x${". ".repeat(n / 2 - 5)}`),
    folders: places("/w/job".repeat(n / 6)),
  }));
});

const units = (n: number, touches: (i: number) => string[], config: object) => {
  const m = drive({ now: at(1e6) });
  const { state } = init({ methodology: m, config: { concurrency: 4, ...config }, now: at(0) });
  const opened = m.ceremonies["open"]!(state as never, {
    by: "planner",
    now: at(0),
    job: { id: "j", goal: "g", workspace_root: "/w/j" },
    units: Array.from({ length: n }, (_, i) => ({
      item: { id: `U${i}`, title: "t" },
      unit: { touches: touches(i), slot: "light" },
    })),
  }).state;
  return { m, state: opened };
};

test("drive: next and report over units that wait for a claim", () => {
  for (const [name, touches] of [
    ["one path", () => ["src/a"]],
    ["own paths", (i: number) => [`src/a${i}`]],
    ["half of them one path", (i: number) => [i % 2 ? "src/a" : `src/b${i}`]],
  ] as Array<[string, (i: number) => string[]]>)
    for (const claims of [{}, { maxWaitMs: 1000, lightSlots: 2 }])
      grows([100, 200, 400], (n) => {
        const { m, state } = units(n, touches, { claims });
        const first = counted(() => next(state as never, m as never, { now: at(1e6) }));
        const out = { [`first next, ${name}`]: measured() };
        counted(() => next(first.state, m as never, { now: at(1e6) }));
        out[`second next, ${name}`] = measured();
        counted(() => m.report!(first.state as never));
        out[`report, ${name}`] = measured();
        return out;
      });
});

test("drive: next over a chain of units", () => {
  grows([100, 200, 400], (n) => {
    const m = drive();
    const { state } = init({ methodology: m, config: {}, now: at(0) });
    const opened = m.ceremonies["open"]!(state as never, {
      by: "planner",
      now: at(0),
      job: { id: "j", goal: "g" },
      units: Array.from({ length: n }, (_, i) => ({
        item: { id: `U${i}`, title: "t", dependsOn: i ? [`U${i - 1}`] : [] },
      })),
    }).state;
    counted(() => next(opened as never, m as never, { now: at(1) }));
    return { next: measured() };
  });
});

test("drive: report over the runs of a few units", () => {
  grows([100, 200, 400], (n) => {
    const { m, state } = units(10, (i) => [`s/${i}`], {});
    let s = state;
    let clock = 1;
    for (let run = 0; run < n; ) {
      const planned = next(s as never, m as never, { now: at(clock++) });
      s = planned.state as never;
      for (const { item, role } of planned.briefs) {
        const partial = handoff(item.id, role.id, { verdict: "partial" });
        const own = { ...line(item.id, role.id), run: { agent_id: "a" } };
        s = complete(s as never, m as never, partial, own, at(clock++)).state as never;
        run++;
      }
    }
    counted(() => m.report!(s));
    return { report: measured() };
  });
});

test("kanban: replenishment, a next that starts every card, and metrics over many days", () => {
  grows([100, 200, 400], (n) => {
    const m = kanban();
    const evidence = { kind: "test-output", ref: "x" };
    // a card starts only with evidence, so each start reads the events
    const columns = DEFAULT_COLUMNS.map(({ wipLimit: _limit, ...column }) =>
      column.id === "ready"
        ? { ...column, policies: [{ kind: "evidence", evidenceKind: evidence.kind }] }
        : column,
    );
    let { state: s } = init({ methodology: m, config: { columns }, now: at(0) });
    const day = 90_000;
    const by = "service-request-manager";
    const ids = Array.from({ length: n }, (_, i) => `I${i}`);
    ids.forEach((id, i) => {
      s = addItem(s, { id, title: "t", acceptance: ["a"] }, by, at(i * day));
      s = addEvidence(s, id, { ...evidence, by }, at(i * day));
    });
    const out: Record<string, number> = {};
    const now = at(n * day);
    s = counted(() => m.ceremonies["replenishment"]!(s, { by, now, items: ids })).state;
    out["replenishment"] = measured();
    let planned = counted(() => next(s, m, { now }));
    out["next"] = measured();
    assert.equal(planned.briefs.length, n);
    s = planned.state;
    for (const { item, role } of planned.briefs)
      s = complete(
        s,
        m,
        handoff(item.id, role.id, { produced: [evidence] }),
        line(item.id, role.id),
        now,
      ).state;
    planned = counted(() => next(s, m, { now }));
    out["next, for review"] = measured();
    assert.equal(planned.briefs.length, n);
    counted(() => m.metrics(planned.state));
    out["metrics"] = measured();
    return out;
  });
});
