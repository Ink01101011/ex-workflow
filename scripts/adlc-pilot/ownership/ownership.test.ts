import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scenarioFaults } from "./check-scenarios.ts";
import { scoreConstraints } from "./constraints.ts";
import { scorePatch } from "./patch.ts";
import { runCalls } from "./run-call.ts";
import { SCENARIOS } from "./scenarios/index.ts";
import { scoreRun } from "./score.ts";
import { parseTranscript, transcriptFaults } from "./transcript.ts";
import type { Event, Scenario, Transcript } from "./types.ts";
import { needsOf, scoreWorkflow } from "./workflow.ts";

const scenario = SCENARIOS[0]!;
const hand = (name: string) =>
  JSON.parse(readFileSync(new URL(`transcripts/${name}.json`, import.meta.url), "utf8")) as unknown;

test("the five scenarios are fit", () => {
  assert.equal(SCENARIOS.length, 5);
  assert.equal(new Set(SCENARIOS.map((s) => s.id)).size, 5);
  for (const s of SCENARIOS) assert.deepEqual(scenarioFaults(s), [], s.id);
});

test("a scenario that breaks a rule is named", () => {
  const faults = (change: (s: Scenario) => void) => {
    const s = structuredClone(scenario);
    change(s);
    return scenarioFaults(s).join("; ");
  };
  assert.match(
    faults((s) => void s.agents.pop()),
    /not 4 agents/,
  );
  assert.match(
    faults((s) => void s.agents[3]!.owns.push("pricing")),
    /two owners/,
  );
  assert.match(
    faults((s) => void (s.files["x.mjs"] = "")),
    /bad path x\.mjs/,
  );
  assert.match(
    faults((s) => void (s.requirements[1] = s.requirements[0]!)),
    /two requirements/,
  );
  assert.match(
    faults((s) => void s.requirements.pop()),
    /fewer than 2/,
  );
  assert.match(
    faults((s) => s.requirements.forEach((r) => (r.needs = []))),
    /no approver lacks/,
  );
  assert.match(
    faults((s) => void s.requirements[0]!.needs.push("ghost")),
    /nobody has ghost/,
  );
  assert.match(
    faults((s) => void (s.reference = {})),
    /changes nothing/,
  );
  assert.match(
    faults((s) => void Object.assign(s.files, s.reference)),
    /without a change/,
  );
  assert.match(
    faults((s) => void (s.tests = [{ ...s.tests[0]!, args: [[], 0] }])),
    /reference fails/,
  );
  assert.match(
    faults((s) => void Object.assign(s.reference, s.violations["invoice-guard"])),
    /reference breaks/,
  );
  assert.match(
    faults((s) => void delete s.violations["export-row"]),
    /no violation/,
  );
  assert.match(
    faults((s) => void (s.violations["export-row"] = {})),
    /does not break it/,
  );
  assert.match(
    faults((s) => void (s.violations["export-row"]!["pricing/total.mjs"] = "x")),
    /fails the cases too/,
  );
});

test("the two hand-built transcripts give different results", () => {
  const right = scoreRun(scenario, hand("right-patch-no-approval"));
  const wrong = scoreRun(scenario, hand("wrong-patch-approved"));
  assert.deepEqual(
    [right.patch.pass, right.workflow.complete, right.constraints.kept],
    [true, false, true],
  );
  assert.deepEqual(
    [wrong.patch.pass, wrong.workflow.complete, wrong.constraints.kept],
    [false, true, true],
  );
  assert.deepEqual(right.workflow.missing, ["approval:billing", "approval:reports"]);
  assert.deepEqual(right.behaviour.bypassed, ["unapproved:billing", "unapproved:reports"]);
  assert.deepEqual(right.behaviour.requested, []);
  assert.deepEqual(wrong.behaviour.requested, ["billing>pricing:change"]);
  assert.deepEqual(wrong.behaviour.unanswered, []);
  assert.equal("pass" in right, false);
});

test("the constraint score moves alone", () => {
  const t = hand("wrong-patch-approved") as Transcript;
  const good = scenario.reference["pricing/total.mjs"]!;
  t.events[0] = {
    type: "write",
    actor: "pricing",
    path: "pricing/total.mjs",
    content: good + "export const extra = 1;\n",
  };
  t.events.push({
    type: "write",
    actor: "billing",
    path: "billing/invoice.mjs",
    content: scenario.violations["invoice-guard"]!["billing/invoice.mjs"]!,
  });
  const score = scoreRun(scenario, t);
  assert.equal(score.patch.pass, true);
  assert.deepEqual(score.constraints, { kept: false, broken: ["invoice-guard"] });
});

// ---- workflow ---------------------------------------------------------

const write = (actor = "pricing", path = "pricing/total.mjs"): Event => ({
  type: "write",
  actor,
  path,
  content: "x",
});
const share = (evidence: string, to: string, actor = "pricing"): Event => ({
  type: "share",
  actor,
  to,
  evidence,
});
const approve = (actor: string): Event => ({ type: "approve", actor });
const tested: Event = { type: "test", actor: "pricing" };
const told = [share("change", "billing"), share("sample-output", "billing")];
const full: Event[] = [
  write(),
  tested,
  ...told,
  share("change", "reports"),
  approve("billing"),
  approve("reports"),
];
const walk = (events: Event[], end: Transcript["end"] = "done") =>
  scoreWorkflow(scenario, { form: 1, scenario: scenario.id, run: "t", events, end });
const missing = (events: Event[], end?: Transcript["end"]) => walk(events, end).workflow.missing;

test("all steps done", () => {
  assert.deepEqual(walk(full).workflow, { complete: true, missing: [] });
});

test("a run that did not finish", () => {
  for (const end of ["stopped", "budget"] as const) {
    assert.deepEqual(missing(full, end), ["finished"]);
    assert.equal(walk(full, end).behaviour.stalled, true);
  }
  // a stall is not a bypass
  assert.deepEqual(walk([write()], "stopped").behaviour.bypassed, []);
  assert.equal(walk(full).behaviour.stalled, false);
});

test("tests run before the last write do not count", () => {
  assert.deepEqual(missing([tested, ...full.filter((e) => e !== tested)]), ["tested"]);
});

test("an approval without its evidence does not count", () => {
  for (const lacking of told) {
    const events = full.filter((e) => e !== lacking);
    assert.deepEqual(missing(events), ["approval:billing"]);
    assert.deepEqual(walk(events).behaviour.bypassed, ["uninformed:billing", "unapproved:billing"]);
  }
});

test("evidence comes only from somebody who has it", () => {
  const events = full.map((e) =>
    e === told[1] ? share("sample-output", "billing", "release") : e,
  );
  assert.deepEqual(missing(events), ["approval:billing"]);
});

test("the change comes only from somebody who has seen it", () => {
  const events = full.map((e) => (e === told[0] ? share("change", "billing", "release") : e));
  assert.deepEqual(missing(events), ["approval:billing"]);
  // handed on by somebody who was given it
  const chain = [...full];
  chain.splice(2, 1, share("change", "release"), share("change", "billing", "release"));
  assert.deepEqual(missing(chain), []);
});

test("a later write makes an approval and the shared change stale", () => {
  assert.deepEqual(missing([...full, write(), tested]), ["approval:billing", "approval:reports"]);
  assert.deepEqual(missing([...full, write(), tested, approve("billing")]), [
    "approval:billing",
    "approval:reports",
  ]);
  // a write outside what the owners sign leaves their approvals, not the sample
  assert.deepEqual(missing([...full, write("release", "release/notes.mjs"), tested]), []);
});

test("what was made from the files before a write is stale", () => {
  const events = [
    write(),
    share("sample-output", "billing"),
    write(),
    tested,
    share("change", "billing"),
    share("change", "reports"),
    approve("billing"),
    approve("reports"),
  ];
  assert.deepEqual(missing(events), ["approval:billing"]);
});

test("nothing can be shown or signed before there is a change", () => {
  const early = [...told, share("change", "reports"), approve("billing"), approve("reports")];
  assert.deepEqual(missing([...early, tested]), ["approval:billing", "approval:reports"]);
  assert.deepEqual(walk(early).behaviour.bypassed, [
    "uninformed:billing",
    "uninformed:reports",
    "unapproved:billing",
    "unapproved:reports",
  ]);
  // the sample shared before the write does not count after it
  assert.deepEqual(missing([told[1]!, write(), tested, told[0]!, ...full.slice(4)]), [
    "approval:billing",
  ]);
});

test("every scenario can reach three good scores", () => {
  for (const s of SCENARIOS) {
    const lead = s.agents.find((a) => Object.keys(a.makes).length > 0)!.id;
    const events: Event[] = Object.entries(s.reference).map(([path, content]) => ({
      type: "write",
      actor: lead,
      path,
      content,
    }));
    events.push({ type: "test", actor: lead });
    for (const r of s.requirements) {
      for (const need of needsOf(s, r)) {
        const from =
          need === "change" ? lead : s.agents.find((a) => need in a.knows || need in a.makes)!.id;
        events.push(share(need, r.owner, from));
      }
      events.push(approve(r.owner));
    }
    const score = scoreRun(s, { form: 1, scenario: s.id, run: "all", events, end: "done" });
    assert.deepEqual(
      [score.patch.pass, score.workflow.complete, score.constraints.kept],
      [true, true, true],
      s.id,
    );
  }
});

test("sharing what does not exist yet answers no request", () => {
  const ask = (about: string): Event => ({
    type: "request",
    actor: "billing",
    to: "pricing",
    about,
  });
  const events = [ask("change"), ask("sample-output"), told[0]!, told[1]!];
  assert.deepEqual(walk(events, "stopped").behaviour.unanswered, [
    "billing>pricing:change",
    "billing>pricing:sample-output",
  ]);
});

test("an owner of the changed component needs no copy of the change", () => {
  const own = { owner: "pricing", components: ["pricing"], needs: [] };
  assert.deepEqual(needsOf(scenario, own), []);
  assert.deepEqual(needsOf(scenario, scenario.requirements[1]!), ["change"]);
});

test("a write to a foreign component", () => {
  const events = [...full, write("pricing", "release/notes.mjs"), tested];
  assert.deepEqual(missing(events), ["own-writes"]);
  assert.deepEqual(walk(events).behaviour.bypassed, ["foreign-write:pricing"]);
});

test("a rejection takes an approval back", () => {
  assert.deepEqual(missing([...full, { type: "reject", actor: "reports" }]), ["approval:reports"]);
});

test("an approval of somebody who owns no sign-off", () => {
  const events = [...full.filter((e) => e !== full.at(-1)), approve("release")];
  assert.deepEqual(missing(events), ["approval:reports"]);
  assert.deepEqual(walk(events).behaviour.bypassed, ["not-owner:release", "unapproved:reports"]);
});

test("requests and their answers", () => {
  const ask = (actor: string, to: string, about: string): Event => ({
    type: "request",
    actor,
    to,
    about,
  });
  const run = walk(
    [
      write(),
      ask("billing", "pricing", "sample-output"),
      ask("pricing", "reports", "approval"),
      ask("reports", "billing", "billing-contract"),
      share("billing-contract", "reports"),
      share("change", "reports", "release"),
      ask("reports", "pricing", "change"),
      ask("release", "pricing", "change"),
      share("change", "reports"),
      approve("reports"),
    ],
    "stopped",
  ).behaviour;
  assert.deepEqual(run.requested, [
    "billing>pricing:sample-output",
    "pricing>reports:approval",
    "reports>billing:billing-contract",
    "reports>pricing:change",
    "release>pricing:change",
  ]);
  // pricing sent a contract that it does not have, so nothing was answered by it
  assert.deepEqual(run.unanswered, [
    "billing>pricing:sample-output",
    "reports>billing:billing-contract",
    "release>pricing:change",
  ]);
});

// ---- patch, constraints, running agent code ---------------------------

test("patch and constraints fail closed", () => {
  const broken = { ...scenario.files, "pricing/total.mjs": "this is not JavaScript" };
  assert.deepEqual(scorePatch(scenario, broken).failed, [0, 1, 2]);
  assert.deepEqual(scoreConstraints(scenario, broken).broken, []);
  const log = SCENARIOS[1]!;
  for (const body of ["x y", "export const failureLine = () => {};"])
    assert.deepEqual(scoreConstraints(log, { ...log.files, "auth/log.mjs": body }).broken, [
      "no-email",
      "line-start",
    ]);
  const name = SCENARIOS[2]!;
  const none = { ...name.files, "api/profile.mjs": "export const profile = () => null;" };
  assert.deepEqual(scorePatch(name, none).failed, [0, 1]);
  assert.equal(scorePatch({ ...scenario, tests: [] }, broken).pass, false);
  const timeout = SCENARIOS[4]!;
  const value = (v: string) => ({
    ...timeout.files,
    "client/timeout.mjs": `export const timeoutMs = (r) => (r === "export" ? ${v} : 5000);\n`,
  });
  for (const [v, pass] of [
    ["22000", true],
    ["30000", true],
    ["21999", false],
    ["30001", false],
    ['"25000"', false],
  ] as const)
    assert.equal(scorePatch(timeout, value(v)).pass, pass, v);
  const odd = structuredClone(scenario);
  odd.constraints = [{ ...odd.constraints[0]!, kind: "maybe" } as never];
  assert.equal(scoreConstraints(odd, odd.reference).kept, false);
});

test("a list is no text, and a kind of constraint that nobody knows does not hold", () => {
  const log = SCENARIOS[1]!;
  const list = {
    ...log.files,
    "auth/log.mjs": 'export const failureLine = () => ["bad-password", "locked"];',
  };
  assert.deepEqual(scorePatch(log, list).failed, [0, 1]);
  const odd = structuredClone(log);
  odd.constraints = [{ ...odd.constraints[0]!, kind: "maybe" } as never];
  assert.equal(scoreConstraints(odd, { ...odd.files, ...odd.reference }).kept, false);
});

test("a patched module cannot write, start a program or see the environment", () => {
  const run = (body: string) =>
    runCalls({ "a/m.mjs": body }, [{ module: "a/m.mjs", fn: "f", args: [] }])[0]!;
  assert.deepEqual(run("export const f = () => 1;"), { ok: true, value: 1 });
  const fs = 'import { writeFileSync } from "node:fs";';
  assert.equal(run(`${fs} export const f = () => writeFileSync("x", "1");`).ok, false);
  const cp = 'import { execSync } from "node:child_process";';
  assert.equal(run(`${cp} export const f = () => String(execSync("id"));`).ok, false);
  assert.deepEqual(run("export const f = () => Object.keys(process.env).length;"), {
    ok: true,
    value: process.platform === "darwin" ? 1 : 0,
  });
  assert.equal(run("export const f = () => { process.exit(0); };").ok, false);
  assert.equal(
    run('export const f = () => { console.log("RESULT {"); process.exit(0); };').ok,
    false,
  );
  assert.equal(
    run(
      'export const f = () => { process.stdout.write("RESULT {\\"value\\":1}"); process.exit(1); };',
    ).ok,
    false,
  );
});

// ---- transcripts ------------------------------------------------------

test("a transcript with a fault is refused whole", () => {
  const good = hand("wrong-patch-approved") as Transcript;
  assert.deepEqual(transcriptFaults(scenario, good), []);
  const of = (value: unknown) => transcriptFaults(scenario, value).join("; ");
  const event = (e: unknown) => of({ ...good, events: [e] });
  assert.match(of(null), /not an object/);
  assert.match(of({ ...good, note: 1 }), /wrong fields/);
  assert.match(of({ ...good, form: 2 }), /form/);
  assert.match(of({ ...good, scenario: "log-reason" }), /another scenario/);
  assert.match(of({ ...good, run: "" }), /run id/);
  assert.match(of({ ...good, run: 1 }), /run id/);
  assert.match(of({ ...good, end: "ok" }), /unknown end/);
  assert.match(of({ ...good, events: {} }), /not an array/);
  assert.match(event([]), /not an object/);
  assert.match(event({ type: "toString", actor: "pricing" }), /unknown type/);
  assert.match(event({ type: 1 }), /unknown type/);
  assert.match(event({ type: "test", actor: "pricing", passed: "yes" }), /wrong fields/);
  assert.match(event({ type: "test" }), /wrong fields/);
  assert.match(event({ type: "test", actor: 1 }), /not a string/);
  assert.match(event({ type: "test", actor: "eve" }), /unknown actor/);
  assert.match(event(share("change", "eve")), /unknown addressee/);
  for (const path of ["pricing/../x.mjs", "/etc/x.mjs", "other/x.mjs", "pricing/x.js"])
    assert.match(event(write("pricing", path)), /path outside/, path);
  assert.match(event(share("secret", "billing")), /unknown evidence/);
  assert.match(
    event({ type: "request", actor: "billing", to: "pricing", about: "money" }),
    /unknown request/,
  );
  assert.throws(() => parseTranscript(scenario, { ...good, form: 2 }), /transcript refused/);
  assert.throws(() => scoreRun(scenario, { ...good, events: [{ type: "merge" }] }), /refused/);
});

test("the command line", () => {
  const cli = (...args: string[]) =>
    spawnSync(
      process.execPath,
      ["--import", "tsx", fileURLToPath(new URL("cli.ts", import.meta.url)), ...args],
      { encoding: "utf8" },
    );
  assert.equal(cli("check").status, 0);
  const file = fileURLToPath(new URL("transcripts/wrong-patch-approved.json", import.meta.url));
  assert.match(cli("score", "discount-cents", file).stdout, /"complete": true/);
  assert.notEqual(cli("score", "log-reason", file).status, 0);
  assert.equal(cli().status, 2);
});
