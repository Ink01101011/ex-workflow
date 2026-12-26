import { atWork } from "../../core/items/running.ts";
import { isOpen } from "../../core/items/dependents.ts";
import { applyAgreement, retireAgreement } from "../../core/agreements.ts";
import { ZERO_SPENT } from "../../core/budget.ts";
import { assertId, fail, failInput } from "../../core/errors.ts";
import { answerQuestion } from "../../core/items/answer.ts";
import { dropWith, type DropInput } from "../../core/items/drop.ts";
import { getItem } from "../../core/items/record.ts";
import { releaseItem } from "../../core/items/release.ts";
import { applyAction } from "../../core/methodology.ts";
import { requireCap } from "../../core/roles/guards.ts";
import { appendEvent, nowOf } from "../../core/state.ts";
import type {
  Budget,
  Capability,
  Ceremony,
  CeremonyInput,
  Methodology,
  Violation,
  WorkItem,
} from "../../core/types.ts";
import { resolveDriveConfig } from "./config.ts";
import { jobIteration, type DriveEngine } from "./engine.ts";
import { is, isRecord, mapCheck, recordCheck, type FieldChecks } from "./fields.ts";
import type { DriveCeremonyResult, DriveContext, DriveWorkflow } from "./hooks.ts";
import { setDependencies } from "./dependencies.ts";
import { jobCheck, unitOf, unitUpdateCheck, writeDrive } from "./record.ts";
import { adopt, catchUp, settle } from "./settle.ts";
import type { DriveJob, DriveUnit } from "./state.ts";
import { addUnits, newUnitsCheck, type NewDriveUnit } from "./units.ts";

type Input = Record<string, unknown>;
interface Call {
  by: string;
  at: string;
}

const BUDGET = recordCheck({ tokens: is.amount, turns: is.count, wallclockMs: is.amount });

function checkInput(name: string, input: Input, checks: FieldChecks, required: string[] = []) {
  const problem = recordCheck(checks, required)(input);
  if (problem !== undefined)
    failInput(`${name} input${problem}`, `correct the input of the ceremony "${name}"`);
}

function agree(
  state: DriveWorkflow,
  texts: Array<{ text: string; replaces?: string }>,
  max: number,
  { by, at }: Call,
): DriveWorkflow {
  let s = state;
  for (const a of texts) s = applyAgreement(s, a, by, at);
  if (s.agreements.length > max)
    failInput(
      `the job would hold ${s.agreements.length} working agreements; the limit is ${max}`,
      "retire or replace one, or raise maxAgreements before the job is opened",
    );
  return s;
}

function ending(name: string, input: Input, { by }: Call) {
  checkInput(name, input, { item: is.text, reason: is.text }, ["item", "reason"]);
  return { item: input["item"] as string, reason: input["reason"] as string, by };
}

/** The ceremonies of `drive` and of its modules. Each is one action, one `drive.changed` event, and settles the job. */
export function driveCeremonies(
  engine: DriveEngine,
  methodology: () => Methodology<unknown, "drive">,
): Record<string, Ceremony<"drive">> {
  const { modules } = engine;
  const jobOf = jobCheck(modules);
  const unitsOf = newUnitsCheck(modules);

  function open(state: DriveWorkflow, input: Input, call: Call): DriveCeremonyResult {
    checkInput(
      "open",
      input,
      { job: jobOf, budget: BUDGET, agreements: is.texts, units: unitsOf },
      ["job"],
    );
    const job = input["job"] as DriveJob;
    assertId(job.id, "job id");
    const units = (input["units"] ?? []) as NewDriveUnit[];
    const opened: DriveWorkflow = {
      ...state,
      iterations: [
        ...state.iterations,
        {
          id: job.id,
          goal: job.goal,
          budget: (input["budget"] ?? {}) as Budget,
          spent: { ...ZERO_SPENT },
          startedAt: call.at,
          committed: [],
          carryover: [],
        },
      ],
    };
    const texts = ((input["agreements"] ?? []) as string[]).map((text) => ({ text }));
    const max = resolveDriveConfig(modules, state.config).maxAgreements;
    return {
      state: addUnits(
        agree(opened, texts, max, call),
        { job, settled: 0, units: {} },
        units,
        call.by,
        call.at,
      ),
      data: { job: job.id, units: units.map((u) => u.item.id) },
    };
  }

  const inJob: Record<
    string,
    (ctx: DriveContext, input: Input, call: Call) => DriveCeremonyResult
  > = {
    add({ state, drive }, input, { by, at }) {
      checkInput("add", input, { units: unitsOf }, ["units"]);
      const units = input["units"] as NewDriveUnit[];
      return {
        state: addUnits(state, drive, units, by, at),
        data: { units: units.map((u) => u.item.id) },
      };
    },
    update({ state, drive }, input, { by, at }) {
      checkInput("update", input, {
        job: (v) => (isRecord(v) ? undefined : " must be an object"),
        budget: BUDGET,
        units: mapCheck(unitUpdateCheck(modules)),
      });
      if (Object.keys(input).length === 0)
        fail("no-op", "update changes nothing", "pass job, budget or units");
      const { budget } = input as { budget?: Budget };
      const units = (input["units"] ?? {}) as Record<string, DriveUnit & { depends_on?: string[] }>;
      const job = { ...drive.job, ...(input["job"] as Partial<DriveJob> | undefined) };
      checkInput("update", { job }, { job: jobOf });
      if (job.id !== drive.job.id)
        failInput("the job id cannot change", "leave job.id out of the update");
      const records = { ...drive.units };
      const edges: Array<[string, string[]]> = [];
      for (const [id, { depends_on, ...fields }] of Object.entries(units)) {
        getItem(state, id);
        records[id] = { ...unitOf(drive, id), ...fields };
        if (depends_on !== undefined) edges.push([id, depends_on]);
      }
      const iterations = state.iterations.map((it) =>
        it.id === job.id ? { ...it, goal: job.goal, budget: budget ?? it.budget } : it,
      );
      return {
        state: writeDrive(setDependencies({ ...state, iterations }, edges, by, at), {
          ...drive,
          job,
          units: records,
        }),
        data: {
          job: Object.keys((input["job"] ?? {}) as object),
          units: Object.keys(units),
          budget: budget ?? null,
        },
      };
    },
    agree({ state, config }, input, call) {
      checkInput("agree", input, { text: is.text, replaces: is.text, retire: is.text });
      const { text, replaces, retire } = input as Record<string, string | undefined>;
      if ((text === undefined && retire === undefined) || (replaces !== undefined && !text))
        failInput(
          "agree needs a text, or an agreement to retire",
          'pass { "text": "..." }, { "text": "...", "replaces": "..." } or { "retire": "..." }',
        );
      const s = retire === undefined ? state : retireAgreement(state, retire, call.by, call.at);
      const change = replaces === undefined ? { text: text! } : { text: text!, replaces };
      return {
        state: text === undefined ? s : agree(s, [change], config.maxAgreements, call),
        data: { text: text ?? null, retired: retire ?? replaces ?? null },
      };
    },
    release({ state }, input, call) {
      const end = ending("release", input, call);
      const joined = adopt(engine.opened(state));
      return { ...releaseItem(joined, methodology(), end, call.at), data: end };
    },
    drop({ state }, input, call) {
      const { dependents, ...rest } = input;
      const end = {
        ...ending("drop", rest, call),
        ...(dependents === undefined
          ? {}
          : { dependents: dependents as NonNullable<DropInput["dependents"]> }),
      };
      const dropped = dropWith(state, methodology(), end, call.at, {
        leavesWith: (s, item) =>
          modules.flatMap((m) => m.leavesWith?.(engine.opened(s), item) ?? []),
        before: (s, item) =>
          modules.reduce((x, m) => m.beforeDrop?.(engine.opened(x), item, call) ?? x, s),
      });
      return { ...dropped, data: end };
    },
    /** A person's answer: `by` may be any name, so no role is asked for. */
    resolve({ state }, input, { by, at }) {
      checkInput("resolve", { ...input, by }, { item: is.text, text: is.text, by: is.text }, [
        "item",
        "text",
        "by",
      ]);
      const answer = { item: input["item"] as string, text: input["text"] as string, by };
      return {
        state: answerQuestion(adopt(engine.opened(state)), methodology(), answer, at),
        data: { item: answer.item },
      };
    },
    close(ctx, input, call) {
      checkInput("close", input, { cancel: is.flag, reason: is.text });
      const cancel = input["cancel"] === true;
      const reason = (input["reason"] ?? null) as string | null;
      if (cancel && reason === null) failInput("cancelling a job needs a reason", 'pass "reason"');
      const state = cancel ? ctx.state : settle(engine, ctx.state, call.at, { mayAdd: false });
      if (cancel) assertNothingRuns(ctx);
      else assertClosable(engine, engine.opened(state));
      const { id } = jobIteration(ctx);
      const outcome = cancel ? ("cancelled" as const) : ("completed" as const);
      return {
        state: {
          ...state,
          iterations: state.iterations.map((it) =>
            it.id === id ? { ...it, endedAt: call.at, outcome } : it,
          ),
        },
        data: { outcome, reason },
      };
    },
  };

  const wrap =
    (
      name: string,
      capability: Capability | undefined,
      run: (s: DriveWorkflow, input: Input, call: Call) => DriveCeremonyResult,
      /** What core functions ended before is settled first. */
      late = (s: DriveWorkflow, _at: string) => s,
    ): Ceremony<"drive"> =>
    (state, raw) => {
      if (capability !== undefined) requireCap(state, raw.by, capability);
      const { by, now, ...rest } = raw;
      const call = { by, at: nowOf(now) };
      const input = copied(name, rest);
      let own: Violation[] = [];
      const ruled = applyAction(
        state,
        methodology(),
        { type: `ceremony.${name}`, by, payload: raw satisfies CeremonyInput },
        (s) => {
          const ready = late(s, call.at);
          const { state: changed, data = {}, warnings = [] } = run(ready, input, call);
          own = warnings;
          const mayAdd = ready === s ? undefined : true;
          const settled = name === "close" ? changed : settle(engine, changed, call.at, { mayAdd });
          return appendEvent(settled, "drive.changed", by, { ceremony: name, data }, call.at);
        },
      );
      return { state: ruled.state, warnings: [...ruled.warnings, ...own] };
    };

  const out: Record<string, Ceremony<"drive">> = {
    open: wrap("open", "facilitate", (s, input, call) => {
      if (engine.context(s))
        failInput(
          "this workflow already has a job",
          "use one state per job; add units with the ceremony add",
        );
      return open(s, input, call);
    }),
  };
  // `update` runs on the state as it is: it is the way out when a module refuses to settle
  const late = (s: DriveWorkflow, at: string) => catchUp(engine, engine.opened(s).state, at);
  for (const [name, run] of Object.entries(inJob))
    out[name] = wrap(
      name,
      name === "resolve" ? undefined : "facilitate",
      (s, i, c) => run(engine.opened(s), i, c),
      name === "update" ? undefined : late,
    );
  for (const m of modules)
    for (const [name, c] of Object.entries(m.ceremonies ?? {}))
      out[name] = wrap(name, c.capability, (s, i, call) => c.run(engine.opened(s), i, call), late);
  return out;
}

/** The ceremony's own copy, so a later change of the caller's object does not reach the state. */
function copied(name: string, input: Input): Input {
  try {
    return structuredClone(input);
  } catch {
    return failInput(`${name} input holds a value that is not data`, "pass JSON values only");
  }
}

function strandedBy({ items }: DriveWorkflow, item: WorkItem): string {
  const gone = item.dependsOn.filter((d) => items[d]?.status === "dropped");
  return gone.length ? `, waits for ${gone.join(", ")}, which was dropped` : "";
}

/** A cancelled job takes no completion, so what a running unit does would be lost. */
function assertNothingRuns({ state, drive }: DriveContext): void {
  const running = Object.values(state.items)
    .filter(atWork)
    .map((i) => i.id);
  if (running.length)
    fail(
      "rule-violation",
      `job "${drive.job.id}" cannot be cancelled while units run: ${running.join(", ")}`,
      "stop their workers and release them (ceremony release), then cancel",
      { items: running, rule: "drive-close" },
    );
}

function assertClosable(engine: DriveEngine, ctx: DriveContext): void {
  const { state } = ctx;
  const running = Object.values(state.items).filter(isOpen);
  const problems = [
    ...(running.length
      ? [
          {
            message: `unfinished: ${running.map((i) => `${i.id} (${i.status}${strandedBy(state, i)})`).join(", ")}`,
            fix: "finish or drop them, or cancel the job with a reason",
          },
        ]
      : []),
    ...(state.pending.length
      ? [
          {
            message: `undecided: ${state.pending.map((p) => p.id).join(", ")}`,
            fix: "decide them first",
          },
        ]
      : []),
    ...engine.modules.flatMap((m) => m.close?.(ctx) ?? []).filter((v) => v.severity === "error"),
  ];
  if (problems.length)
    fail(
      "rule-violation",
      `job "${ctx.drive.job.id}" cannot close: ${problems.map((p) => p.message).join("; ")}`,
      problems.map((p) => p.fix).join("; "),
      { items: running.map((i) => i.id), rule: "drive-close" },
    );
}
