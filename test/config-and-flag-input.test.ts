// FX-1: numbers of the configs, the figures of the command line and the ceremony input file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadState } from "../src/adapters/file.ts";
import { runCommand } from "../src/cli/commands.ts";
import { WorkflowError } from "../src/core/errors.ts";
import { changeConfig, init } from "../src/core/methodology.ts";
import { validateKanbanConfig } from "../src/methodologies/kanban/config.ts";
import { scrum } from "../src/methodologies/scrum/index.ts";
import { validateScrumConfig } from "../src/methodologies/scrum/config.ts";
import { validateWaterfallConfig } from "../src/methodologies/waterfall/config.ts";

const CONFIG = { productGoal: "p", sprintBudget: { tokens: 400000 }, definitionOfDone: [] };
const refused = (e: unknown) => e instanceof WorkflowError && e.code === "config-invalid";

test("every number of a scrum config is a finite number", () => {
  for (const key of ["tokens", "turns", "wallclockMs"])
    for (const bad of ["x", "400", {}, [400], null, true, -1, Number.NaN, Number.POSITIVE_INFINITY])
      assert.throws(
        () => validateScrumConfig({ ...CONFIG, sprintBudget: { tokens: 1, turns: 1, [key]: bad } }),
        refused,
        `sprintBudget.${key} = ${String(bad)}`,
      );
  for (const key of ["refinementSharePct", "inProgressWipLimit", "fallbackTokensPerWeight"])
    for (const bad of ["5", {}, [5], Number.NaN, Number.POSITIVE_INFINITY])
      assert.throws(() => validateScrumConfig({ ...CONFIG, [key]: bad }), refused, `${key}`);
  const kept = { tokens: 0, turns: 5 };
  assert.deepEqual(validateScrumConfig({ ...CONFIG, sprintBudget: kept }).sprintBudget, {
    tokens: 0,
    turns: 5,
  });
});

// before, `init` took these and the gate asked for nothing: an item was done with no evidence
test("every entry of a scrum Definition of Done is a policy", () => {
  for (const bad of [
    7,
    "x",
    null,
    {},
    { kind: "nope" },
    { kind: ["no-open-blockers"] },
    { kind: "evidence" },
    { kind: "evidence", evidenceKind: 7 },
    { kind: "evidence", evidenceKind: " " },
    { kind: "custom", id: "c" },
  ])
    assert.throws(
      () => validateScrumConfig({ ...CONFIG, definitionOfDone: [bad] }),
      refused,
      JSON.stringify(bad),
    );
  const good = [
    { kind: "acceptance-written" },
    { kind: "estimate-present" },
    { kind: "no-open-blockers" },
    { kind: "dependencies-done" },
    { kind: "evidence", evidenceKind: "test-output" },
    { kind: "custom", id: "c", description: "d" },
    { kind: "custom", id: "c2", description: "" },
  ];
  assert.deepEqual(
    validateScrumConfig({ ...CONFIG, definitionOfDone: good }).definitionOfDone,
    good,
  );
});

test("a kanban percentile and a waterfall budget are finite numbers", () => {
  const sle = (percentile: unknown) => ({
    classesOfService: { standard: { sle: { percentile, targetMs: 1 } } },
  });
  for (const bad of ["85", Number.NaN, [85]])
    assert.throws(() => validateKanbanConfig(sle(bad)), refused);
  for (const budget of [7, "x", [], { tokens: "1" }, { turns: -1 }, { wallclockMs: Number.NaN }])
    assert.throws(
      () => validateWaterfallConfig({ phases: [{ id: "design", budget }] }),
      refused,
      JSON.stringify(budget),
    );
  const [phase] = validateWaterfallConfig({
    phases: [{ id: "design", budget: { tokens: 5, other: 1 } }],
  }).phases;
  assert.deepEqual(phase!.budget, { tokens: 5 });
});

async function project(config: object = CONFIG) {
  const root = await mkdtemp(path.join(tmpdir(), "exwf-input-"));
  let n = 0;
  const file = async (value: unknown) => {
    const f = path.join(root, `in${n++}.json`);
    await writeFile(f, JSON.stringify(value));
    return f;
  };
  const run = async (...args: string[]) => runCommand(args, root);
  const init = await run("init", "scrum", "--config", await file(config));
  return { root, file, run, init };
}
const errorOf = (r: { exit: number; out: unknown }) => {
  assert.equal(r.exit, 1, JSON.stringify(r.out));
  return (r.out as { error: { code: string; message: string; fix: string } }).error;
};
const ok = (r: { exit: number; out: unknown }) => assert.equal(r.exit, 0, JSON.stringify(r.out));

test("init and config set name the wrong budget, not state.json", async () => {
  for (const tokens of ["x", {}]) {
    const bad = await project({ ...CONFIG, sprintBudget: { tokens } });
    assert.match(errorOf(bad.init).message, /sprintBudget\.tokens/);
    const p = await project();
    const set = await p.run("config", "set", await p.file({ sprintBudget: { tokens } }));
    assert.match(errorOf(set).message, /sprintBudget\.tokens/);
    await rm(bad.root, { recursive: true, force: true });
    await rm(p.root, { recursive: true, force: true });
  }
});

test("a saved state with a budget of the wrong type loads, and config set repairs it", async () => {
  const p = await project();
  const file = path.join(p.root, ".workflow", "state.json");
  const saved = JSON.parse(await readFile(file, "utf8"));
  saved.config.sprintBudget = { tokens: "x" };
  await writeFile(file, JSON.stringify(saved));
  assert.deepEqual((await loadState(p.root)).config, saved.config);
  ok(await p.run("status"));
  ok(await p.run("config", "set", await p.file({ sprintBudget: { tokens: 5 } })));
  await rm(p.root, { recursive: true, force: true });
});

// 1.5.2 stored these; they may stay until somebody changes that key
test("a stored value that is refused today does not stop a patch of another key", () => {
  const m = scrum();
  const state = init({ methodology: m, config: CONFIG }).state;
  const nope = [{ kind: "nope" }];
  for (const stored of [
    { sprintBudget: { tokens: 5, turns: null } },
    { sprintBudget: { tokens: "x" } },
    { sprintBudget: { tokens: -1 } },
    { definitionOfDone: nope },
    { definitionOfDone: [null] },
    { definitionOfDone: [{ kind: "custom", id: "", description: "" }] },
  ]) {
    const old = { ...state, config: { ...CONFIG, ...stored } };
    const set = (patch: object) => changeConfig(old, m, { ...patch }, "human").state.config;
    const about = JSON.stringify(stored);
    const { productGoal, ...kept } = set({ productGoal: "new" }) as Record<string, unknown>;
    assert.equal(productGoal, "new", about);
    for (const [key, value] of Object.entries(stored)) assert.deepEqual(kept[key], value, about);
    // what the patch names is checked, also beside a stored value that is wrong
    assert.throws(() => set({ sprintBudget: { tokens: "y" } }), refused, about);
    assert.throws(() => set({ definitionOfDone: [{ kind: "no" }] }), refused, about);
    assert.throws(() => set(structuredClone(stored)), refused, about);
    set({ sprintBudget: { tokens: 7 }, definitionOfDone: [] });
  }
  assert.throws(
    () => init({ methodology: m, config: { ...CONFIG, definitionOfDone: nope } }),
    refused,
  );
});

test("a ceremony input file holds an object", async () => {
  const p = await project();
  for (const input of [7, "x", [], null]) {
    const r = await p.run("ceremony", "daily", await p.file(input));
    assert.equal(errorOf(r).code, "invalid-input", JSON.stringify(input));
  }
  ok(await p.run("ceremony", "daily", await p.file({})));
  await rm(p.root, { recursive: true, force: true });
});

test("a figure that is empty is refused, not recorded as 0", async () => {
  const p = await project();
  ok(await p.run("add", await p.file({ id: "A", title: "A", weight: 1, acceptance: ["ok"] })));
  const plan = await p.file({ goal: "g", items: ["A"] });
  ok(await p.run("ceremony", "plan", plan, "--by", "scrum-master"));
  for (const flag of ["--max", "--fallback-tokens-per-weight"])
    for (const bad of ["", " "])
      assert.match(errorOf(await p.run("next", flag, bad)).message, new RegExp(flag));
  ok(await p.run("next"));
  const handoff = await p.file({
    item: "A",
    role: "developer",
    produced: [{ kind: "test-output", ref: "ci" }],
    notes: "d",
    do_not: [],
    open_questions: [],
  });
  const complete = (tokensIn: string) =>
    p.run(
      "complete",
      "A",
      handoff,
      "--tokens-in",
      tokensIn,
      "--tokens-out",
      "1",
      "--duration-ms",
      "1",
      "--model",
      "m",
    );
  for (const bad of ["", " ", "\t", "x", "5,000"])
    assert.match(errorOf(await complete(bad)).message, /--tokens-in/);
  ok(await complete(" 5 "));
  // the forms that Number() reads stay accepted
  for (const [form, value] of [
    ["0x10", 16],
    ["1e3", 1000],
    [" 5 ", 5],
  ] as const) {
    ok(await p.run("account", "A", "--tokens-in", form));
    assert.equal((await loadState(p.root)).accounting[0]!.tokensIn, value);
  }
  for (const flag of ["--tokens-in", "--tokens-out", "--duration-ms", "--line"])
    assert.match(errorOf(await p.run("account", "A", flag, "")).message, new RegExp(flag));
  await rm(p.root, { recursive: true, force: true });
});
