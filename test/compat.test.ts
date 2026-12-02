import { test } from "node:test";
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadState, saveState, statePath, WORKFLOW_DIR } from "../src/adapters/file.ts";
import { clearBlocker, complete, decide, next, openIteration } from "../src/index.ts";
import { experimentation } from "../src/methodologies/experimentation/index.ts";
import { investigation } from "../src/methodologies/investigation/index.ts";
import { kanban } from "../src/methodologies/kanban/index.ts";
import { scrum } from "../src/methodologies/scrum/index.ts";
import { waterfall } from "../src/methodologies/waterfall/index.ts";
import type { Methodology, WorkflowState } from "../src/index.ts";
import { readExt } from "../src/interface/ext.ts";

const T_NOW = "2026-11-03T00:00:00.000Z";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "compat");
const METHODOLOGIES: Record<string, () => Methodology> = {
  scrum: scrum as () => Methodology,
  kanban: kanban as () => Methodology,
  waterfall: waterfall as () => Methodology,
  investigation: investigation as () => Methodology,
  experimentation: experimentation as () => Methodology,
};

// no Array#toSorted: it needs Node 20 and the tests run on Node 18
// oxlint-disable-next-line unicorn/no-array-sort
const sorted = (xs: string[]): string[] => xs.sort();
const dirs = (p: string) =>
  readdir(p, { withFileTypes: true }).then((es) =>
    sorted(es.filter((e) => e.isDirectory()).map((e) => e.name)),
  );

const versions = await dirs(FIXTURES);
assert.ok(versions.length > 0, "no compat fixtures found; run scripts/gen-compat-fixtures.mjs");

for (const version of versions) {
  for (const name of await dirs(path.join(FIXTURES, version))) {
    test(`${version}/${name}`, async () => {
      const root = await mkdtemp(path.join(tmpdir(), "exwf-compat-"));
      try {
        // fixtures are stored as <dir>/state.json (+ roles/); lay them out as a project's .workflow/
        const wf = path.join(root, WORKFLOW_DIR);
        await mkdir(wf, { recursive: true });
        await cp(path.join(FIXTURES, version, name), wf, { recursive: true });

        const state = await loadState(root); // runs the schema validation
        assert.equal(state.version, 1);
        assert.equal(state.methodology, name);

        const m = METHODOLOGIES[name]!();
        const metrics = m.metrics(state);
        assert.equal(typeof metrics, "object");
        assert.notEqual(metrics, null);
        if (m.report) {
          const report = m.report(state);
          assert.equal(typeof report, "object");
          assert.notEqual(report, null);
        }
        // planning is pure: no I/O, the loaded state is untouched
        const before = JSON.stringify(state);
        const res = next(state, m, { max: 1, now: new Date().toISOString() });
        assert.ok(Array.isArray(res.briefs));
        assert.equal(JSON.stringify(state), before);

        // round trip
        const out = await mkdtemp(path.join(tmpdir(), "exwf-compat-out-"));
        try {
          await saveState(out, state);
          assert.ok(statePath(out).length > 0);
          assert.deepEqual(await loadState(out), state);
        } finally {
          await rm(out, { recursive: true, force: true });
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  }
}

// Depth (#30, design spec section 29): a Scrum, Kanban or Waterfall fixture is a project in flight, written
// by the published CLI through completions, a blocker, a retrospective and, for Waterfall, a gate decision
// and a traceability gate. Each one is then continued with today's engine.
const numbers = (v: string) => v.split("-")[0]!.split(".").map(Number);
const atLeast = (version: string, min: string): boolean => {
  const [a, b] = [numbers(version), numbers(min)];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return true;
};
const kinds = (s: WorkflowState) => new Set(s.events.map((e) => e.type));
const has = (s: WorkflowState, ...types: string[]) => {
  const seen = kinds(s);
  for (const t of types) assert.ok(seen.has(t), `the fixture has no ${t} event`);
};
/** One minute after the fixture's last event: the continuation never runs before the state it continues. */
const after = (s: WorkflowState) =>
  new Date(Date.parse(s.events[s.events.length - 1]!.at) + 60_000).toISOString();
const DEPTH: Record<string, (s: WorkflowState, m: Methodology, version: string) => void> = {
  scrum(s, m) {
    const now = after(s);
    has(s, "item.completed", "blocker.raised", "blocker.cleared", "sprint.closed", "retro");
    assert.equal(s.iterations.length, 2);
    assert.deepEqual(s.iterations[0]!.carryover, ["A2"]);
    assert.equal(openIteration(s)?.id, s.iterations[1]!.id, "the second sprint is open");
    assert.deepEqual(s.agreements, ["acceptance names the evidence it expects"]);
    assert.deepEqual(
      s.lessons.map((l) => l.status),
      ["adopted", "adopted"],
    );
    // the dispatched item of the open sprint completes under today's rules
    assert.equal(s.items["A2"]!.status, "in_progress");
    const done = complete(
      s,
      m,
      {
        item: "A2",
        role: "developer",
        produced: [{ kind: "test-output", ref: "ci/A2" }],
        notes: "A2 built",
        do_not: [],
        open_questions: [],
      },
      {
        item: "A2",
        role: "developer",
        model: "small-worker",
        tokensIn: 600,
        tokensOut: 400,
        durationMs: 1000,
        startedAt: now,
        endedAt: now,
      },
      now,
    ).state;
    assert.equal(done.items["A2"]!.stage, "review");
    assert.equal(done.accounting.length, s.accounting.length + 1);
  },
  kanban(s, m, version) {
    has(s, "item.completed", "blocker.raised", "cadence.service-delivery-review");
    // lessons are adopted by the review since 1.0.0 (#27); an older state keeps the lesson raised
    const adopts = atLeast(version, "1.0.0");
    assert.deepEqual(
      s.lessons.map((l) => l.status),
      adopts ? ["adopted", "adopted"] : ["raised"],
    );
    assert.deepEqual(s.agreements, adopts ? ["acceptance names the evidence it expects"] : []);
    assert.equal(s.items["A1"]!.status, "done");
    // the open blocker clears and the card is pulled again
    const blocked = s.items["A2"]!;
    assert.equal(blocked.status, "blocked");
    const open = blocked.blockers.filter((b) => b.clearedAt === undefined);
    assert.equal(open.length, 1);
    const now = after(s);
    const cleared = clearBlocker(s, "A2", open[0]!.id, "service-delivery-manager", now);
    assert.deepEqual(
      next(cleared, m, { max: 1, now }).briefs.map((b) => b.item.id),
      ["A2"],
    );
  },
  waterfall(s, m) {
    has(s, "item.completed", "phase.baselined", "pending.decided", "phase.retrospective");
    has(s, "traceability.computed", "phase.gate-pending");
    assert.deepEqual(s.agreements, ["acceptance names the evidence it expects"]);
    assert.deepEqual(
      (s.baselines ?? []).map((b) => [b.phase, b.version]),
      [["requirements", 1]],
    );
    assert.equal(s.baseline?.phase, "requirements");
    // the design gate decision is still pending; approving it today baselines the phase
    assert.deepEqual(
      s.pending.map((p) => [p.kind, p.gate]),
      [["gate", "design-gate"]],
    );
    const approved = decide(s, s.pending[0]!.id, "approve", "human", "design ok", after(s), m);
    assert.deepEqual(approved.pending, []);
    assert.deepEqual(
      (approved.baselines ?? []).map((b) => b.phase),
      ["requirements", "design"],
    );
  },
};
for (const version of versions) {
  for (const name of await dirs(path.join(FIXTURES, version))) {
    const depth = DEPTH[name];
    if (!depth) continue;
    test(`${version}/${name}: the fixture is a project in flight and continues`, async () => {
      const root = await mkdtemp(path.join(tmpdir(), "exwf-depth-"));
      try {
        const wf = path.join(root, WORKFLOW_DIR);
        await mkdir(wf, { recursive: true });
        await cp(path.join(FIXTURES, version, name), wf, { recursive: true });
        const state = await loadState(root);
        assert.ok(state.accounting.length >= 3, "at least three accounting lines");
        assert.ok(
          Object.values(state.items).some((i) => i.evidence.length > 0),
          "an item carries evidence",
        );
        depth(state, METHODOLOGIES[name]!(), version);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  }
}

// Dual-write (design spec section 26, "Extension state"): a 1.1.1 state has only the legacy
// top-level record; the first ceremony after loading writes ext.<name> and mirrors the legacy field.
const DUAL_WRITE_PROBES = {
  investigation: { ceremony: "stop", input: { by: "investigator", reason: "compat probe" } },
  experimentation: {
    ceremony: "provision",
    input: { by: "coordinator", candidate: "A2", workspace: "w-A2", isolated: true },
  },
} as const;
for (const name of ["investigation", "experimentation"] as const) {
  test(`1.1.1/${name}: a ceremony after load writes ext.${name} and the equal legacy mirror`, async () => {
    const root = await mkdtemp(path.join(tmpdir(), "exwf-dual-"));
    try {
      const wf = path.join(root, WORKFLOW_DIR);
      await mkdir(wf, { recursive: true });
      await cp(path.join(FIXTURES, "1.1.1", name), wf, { recursive: true });
      const loaded = await loadState(root);
      assert.equal(Object.hasOwn(loaded, "ext"), false, "a 1.1.1 state has no ext");
      const legacy = loaded[name];
      assert.ok(legacy, `the fixture carries the legacy ${name} record`);
      // the accessor falls back to the legacy record
      assert.deepEqual(readExt(loaded, name), legacy);

      const m = METHODOLOGIES[name]!();
      const probe = DUAL_WRITE_PROBES[name];
      const baseSha = readExt(loaded, "experimentation")?.baseSha;
      const res = m.ceremonies[probe.ceremony]!(loaded, {
        ...probe.input,
        ...(baseSha ? { baseSha } : {}),
        now: T_NOW,
      });
      await saveState(root, res.state);
      const saved = await loadState(root);
      assert.ok(saved.ext && Object.hasOwn(saved.ext, name), `saved state has ext.${name}`);
      assert.deepEqual(saved.ext[name], saved[name]);
      assert.notDeepEqual(saved[name], legacy, "the ceremony changed the record");

      // on disk only ext.<name> (U10 F1): the legacy mirror is rebuilt on load, by reference
      const onDisk = JSON.parse(await readFile(statePath(root), "utf8")) as Record<string, unknown>;
      assert.equal(Object.hasOwn(onDisk, name), false, `state.json carries no top-level ${name}`);
      assert.equal(saved[name], saved.ext[name], "the mirror is the ext record itself");

      // a hand-edited file carrying both: ext wins
      await writeFile(statePath(root), JSON.stringify({ ...onDisk, [name]: legacy }));
      const both = await loadState(root);
      assert.equal(both[name], both.ext?.[name]);
      assert.notDeepEqual(both[name], legacy);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}
