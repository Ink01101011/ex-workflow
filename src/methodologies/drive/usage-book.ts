// The book of runs (spec 33.5): what the job is charged when a run ends, and when its usage is
// corrected later. The hooks and ceremonies that call it are in usage.ts.
import { fail } from "../../core/errors.ts";
import { appendEvent } from "../../core/state.ts";
import type { Accounting, WorkItem } from "../../core/types.ts";
import { readExt } from "../../interface/ext.ts";
import { recordCheck } from "./fields.ts";
import type { DriveContext, DriveExit, DriveWorkflow } from "./hooks.ts";
import { writeDrive } from "./record.ts";
import {
  basisOf,
  FACTS,
  isRunning,
  lineOf,
  positionOf,
  reservationOf,
  sharesOf,
  type Correction,
  type DriveAccounting,
  type DriveRun,
  type Figures,
  type RunFacts,
} from "./usage-runs.ts";

function assertModel({ drive }: DriveContext, role: string | undefined, model: string) {
  const { models = {} } = drive.job;
  if (role === undefined || !Object.hasOwn(models, role) || models[role]!.includes(model)) return;
  fail(
    "accounting-invalid",
    `role "${role}" may not run on model "${model}"; allowed: ${models[role]!.join(", ")}`,
    "name the model that ran; if it is right, allow it with the ceremony update (job.models)",
  );
}

/** The runs that share a total with `run`: its agent's, or itself alone. */
const sameAgent = (runs: readonly DriveRun[], run: DriveRun) =>
  runs.filter((r) => (run.agent_id === undefined ? r.id === run.id : r.agent_id === run.agent_id));

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const figures = ({ tokensIn, tokensOut, durationMs }: Figures): Figures => ({
  tokensIn,
  tokensOut,
  durationMs,
});
const NOTHING: Figures = { tokensIn: 0, tokensOut: 0, durationMs: 0 };

/** What the job carries for a run in `was`: its line, else what was charged in its place. */
function chargeOf(was: DriveWorkflow, run: DriveRun, before: DriveRun | undefined): Figures {
  const line = was.accounting[positionOf(was, run)];
  if (line) return line;
  return { ...NOTHING, tokensIn: before?.coveredBy === undefined ? (before?.reserved ?? 0) : 0 };
}

/**
 * Stores `runs`, writes each share that `changed` moves into its line, and charges the job the
 * difference to what `was` carried. A line that was booked before and moves now is an
 * `accounting.corrected` event, as `correctAccounting` writes it.
 */
function book(
  ctx: DriveContext,
  was: DriveWorkflow,
  state: DriveWorkflow,
  runs: DriveRun[],
  changed: DriveRun,
  { by, at }: { by: string; at: string },
): DriveWorkflow {
  const before = new Map((ctx.drive.runs ?? []).map((r) => [r.id, r]));
  const old = before.get(changed.id);
  const shares = sharesOf(state, sameAgent(runs, changed));
  // a run that moves to another agent leaves a gap in the first one's total
  if (old?.agent_id !== undefined && old.agent_id !== changed.agent_id)
    for (const [id, share] of sharesOf(state, sameAgent(runs, old))) shares.set(id, share);

  const jobId = ctx.drive.job.id;
  const ended = state.iterations.find((it) => it.id === jobId)?.endedAt !== undefined;
  const accounting = [...state.accounting];
  const moved: Array<Record<string, unknown>> = [];
  let tokens = 0;
  let durationMs = 0;
  const stored = runs.map((run) => {
    const share = shares.get(run.id);
    if (!share) return run;
    const { coveredBy: _old, ...rest } = run;
    const now: DriveRun =
      share.coveredBy === undefined ? rest : { ...rest, coveredBy: share.coveredBy };
    // the line `complete()` has just written; core charged it, unless the job had ended
    const fresh = before.get(run.id)?.line === undefined && positionOf(was, run) >= 0;
    const carried = fresh && ended ? NOTHING : chargeOf(was, run, before.get(run.id));
    const position = positionOf(state, run);
    const line = accounting[position];
    const charged = line ? figures(share) : { ...NOTHING, tokensIn: share.tokensIn };
    const delta = {
      tokens: charged.tokensIn + charged.tokensOut - carried.tokensIn - carried.tokensOut,
      durationMs: charged.durationMs - carried.durationMs,
    };
    tokens += delta.tokens;
    durationMs += delta.durationMs;
    if (line) {
      accounting[position] = { ...line, ...charged };
      const previous = was.accounting[position];
      const a = { ...charged, model: line.model };
      const b = previous && { ...figures(previous), model: previous.model };
      if (b && !fresh && !same(a, b))
        moved.push({
          item: run.item,
          line: run.line,
          iteration: jobId,
          before: b,
          after: a,
          delta,
        });
    }
    return now;
  });
  let s = writeDrive(
    {
      ...state,
      accounting,
      iterations: state.iterations.map((it) =>
        it.id === jobId
          ? {
              ...it,
              spent: {
                ...it.spent,
                tokens: Math.max(0, it.spent.tokens + tokens),
                wallclockMs: Math.max(0, it.spent.wallclockMs + durationMs),
              },
            }
          : it,
      ),
    },
    { ...ctx.drive, runs: stored },
  );
  for (const m of moved) s = appendEvent(s, "accounting.corrected", by, m, at);
  return s;
}

const invalid = (item: string, what: string, fix: string): never =>
  fail("accounting-invalid", `accounting for "${item}": ${what}`, fix, { items: [item] });

/** The run with its figures: the cumulative reading, or the raw line that `sharesOf` starts from. */
function withFigures(run: DriveRun, scope: RunFacts["scope"], raw: Figures): DriveRun {
  const { total: _total, ...rest } = run;
  if (scope !== "cumulative") return rest;
  if (run.agent_id === undefined)
    invalid(
      run.item,
      "a cumulative reading needs an agent_id",
      "name the agent, or give this run's own figures with scope segment",
    );
  return { ...rest, total: figures(raw) };
}

const nextId = (runs: readonly DriveRun[], item: string) =>
  `${item}#${runs.filter((r) => r.item === item).length + 1}`;

/** Start of the run of `item` that ended at `at`, or of the one still going when `at` is left out. */
function startOf(item: WorkItem, at?: string): string | undefined {
  let ended = at === undefined;
  for (const t of [...item.transitions].reverse()) {
    if (t.from.status === "in_progress" && t.to.status !== "in_progress")
      ended ||= Date.parse(t.at) <= Date.parse(at!);
    else if (ended && t.to.status === "in_progress" && t.from.status !== "in_progress") return t.at;
  }
  return undefined;
}

/** Ends a run that gave no usage: it is charged what it was expected to use, a past one nothing. */
function endUnknown(
  ctx: DriveContext,
  run: DriveRun,
  call: { by: string; at: string },
  past: boolean,
): DriveWorkflow {
  const reserved = past ? 0 : reservationOf(ctx, ctx.state.items[run.item]!);
  const ended: DriveRun = { ...run, endedAt: call.at, reserved };
  const runs = [...(ctx.drive.runs ?? []).filter((r) => r.id !== run.id), ended];
  return book(ctx, ctx.state, ctx.state, runs, ended, call);
}

/**
 * Books one exit; `again` gives the context of a changed state. `past`: the run was over before the
 * job came here (33.14), so its model is not judged and unknown usage is charged nothing.
 */
export function bookExit(
  ctx: DriveContext,
  exit: DriveExit,
  again: (state: DriveWorkflow) => DriveContext,
  past: boolean,
): DriveWorkflow {
  const { item: id, how, at } = exit;
  const item = ctx.state.items[id]!;
  // dropping an item that waits ends no run, and neither does a person's answer
  const waiting =
    how === "answered" ||
    (how === "dropped" && item.transitions.at(-1)?.from.status !== "in_progress");
  const startedAt = startOf(item, at) ?? at;
  const open = (ctx.drive.runs ?? []).find((r) => r.item === id && isRunning(r));
  // the open run stopped without an exit: the host raised a blocker or moved the item
  if (open && (waiting || open.startedAt !== startedAt))
    return bookExit(again(endUnknown(ctx, open, exit, past)), exit, again, past);
  if (waiting) return ctx.state;
  const runs = ctx.drive.runs ?? [];
  if (how === "released" || how === "dropped") {
    const role = item.role === undefined ? {} : { role: item.role };
    const run = open ?? { id: nextId(runs, id), item: id, ...role, startedAt };
    return endUnknown(ctx, run, exit, past);
  }
  return bookLine(ctx, open, exit, past);
}

/** Books the accounting line that `complete()` has just written for the item. */
function bookLine(
  ctx: DriveContext,
  open: DriveRun | undefined,
  exit: DriveExit,
  past: boolean,
): DriveWorkflow {
  const id = exit.item;
  const { state } = ctx;
  const runs = ctx.drive.runs ?? [];
  const line = 1 + Math.max(0, ...runs.map((r) => (r.item === id ? (r.line ?? 0) : 0)));
  const key = open?.id ?? nextId(runs, id);
  const position = positionOf(state, { id: key, item: id, line });
  const { run: facts = {}, ...rest } = state.accounting[position] as DriveAccounting;
  const problem = recordCheck(FACTS)(facts);
  if (problem !== undefined) invalid(id, `run${problem}`, "correct the named field");
  const tokens = rest.tokensIn + rest.tokensOut;
  const basis =
    facts.basis ?? (rest.estimate !== true ? "actual" : tokens === 0 ? "unknown" : "estimated");
  if ((basis === "unknown") !== (tokens === 0))
    invalid(
      id,
      `${tokens} tokens with basis "${basis}"`,
      'give the tokens with basis "actual" or "estimated", or 0 tokens with "unknown"',
    );
  checkSplit(id, facts.split, rest.tokensOut);
  if (!past) assertModel(ctx, rest.role, rest.model);
  const { basis: _basis, scope, ...about } = facts;
  const kept = open && { agent_id: open.agent_id, note: open.note };
  const run = withFigures(
    {
      id: key,
      item: id,
      ...defined({ ...kept, ...about }),
      line,
      ...(basis === "unknown" ? { reserved: past ? 0 : reservationOf(ctx, state.items[id]!) } : {}),
    },
    scope,
    rest,
  );
  const { estimate: _estimate, ...measured } = rest;
  const accounting = [...state.accounting];
  accounting[position] = basis === "actual" ? measured : { ...measured, estimate: true };
  return book(
    ctx,
    state,
    { ...state, accounting },
    [...runs.filter((r) => r !== open), run],
    run,
    exit,
  );
}

function checkSplit(id: string, split: RunFacts["split"], tokensOut: number) {
  if (split === "unknown" && tokensOut !== 0)
    invalid(id, "an unknown split with output tokens", "put the whole total in tokensIn");
}

const defined = <T extends object>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

/** Names who runs an item in progress, so that a run that never reports is not anonymous. */
export function assignRun(
  ctx: DriveContext,
  id: string,
  who: Pick<DriveRun, "agent_id" | "model" | "note">,
): { state: DriveWorkflow; run: string } {
  const item = ctx.state.items[id]!;
  if (item.status !== "in_progress")
    fail(
      "invalid-transition",
      `item "${id}" is ${item.status}, not in_progress`,
      "start it with next() first",
      { items: [id] },
    );
  if (who.model !== undefined) assertModel(ctx, item.role, who.model);
  const runs = ctx.drive.runs ?? [];
  const startedAt = startOf(item)!;
  const open = runs.find((r) => r.item === id && isRunning(r) && r.startedAt === startedAt);
  const role = item.role === undefined ? {} : { role: item.role };
  const run: DriveRun = {
    ...(open ?? { id: nextId(runs, id), item: id, ...role, startedAt }),
    ...who,
  };
  return {
    state: writeDrive(ctx.state, {
      ...ctx.drive,
      runs: open ? runs.map((r) => (r === open ? run : r)) : [...runs, run],
    }),
    run: run.id,
  };
}

/** Usage that arrives late, or was wrong: changes the one named run, and what follows from it. */
export function correctRun(
  ctx: DriveContext,
  id: string,
  patch: Correction,
  call: { by: string; at: string },
): DriveWorkflow {
  const { state } = ctx;
  const runs = ctx.drive.runs ?? [];
  const old =
    runs.find((r) => r.id === id) ??
    fail(
      "invalid-input",
      `there is no run "${id}"`,
      `name one of the runs that report() lists, such as ${runs.at(-1)?.id ?? "A#1"}`,
    );
  if (isRunning(old))
    fail("invalid-input", `run "${id}" has not ended`, "complete or release its item first");
  const line = lineOf(state, old);
  const { tokensIn, tokensOut, durationMs, model, basis, scope, ...about } = patch;
  const given = tokensIn !== undefined || tokensOut !== undefined;
  const wasUnknown = basisOf(old, line) === "unknown";
  const known = given || !wasUnknown;
  if (!known && basis !== undefined)
    invalid(old.item, `basis "${basis}" without tokens`, "give tokensIn and tokensOut too");
  const had = old.total ?? line ?? NOTHING;
  // a pair of figures that turns out to be one total keeps its sum
  const joined = patch.split !== undefined && !given;
  const raw: Figures = {
    tokensIn: tokensIn ?? (wasUnknown ? 0 : had.tokensIn + (joined ? had.tokensOut : 0)),
    tokensOut: tokensOut ?? (wasUnknown || patch.split !== undefined ? 0 : had.tokensOut),
    durationMs: durationMs ?? had.durationMs,
  };
  if (known && raw.tokensIn + raw.tokensOut === 0)
    invalid(old.item, "the correction leaves 0 tokens", "give the host's usage figures");
  const { reserved, coveredBy: _covered, ...rest } = old;
  let run: DriveRun = { ...rest, ...(known ? {} : { reserved }), ...about };
  // new tokens say themselves whether they are split
  if (given && patch.split === undefined) delete run.split;
  checkSplit(old.item, run.split, raw.tokensOut);
  const ranOn = model ?? line?.model ?? old.model;
  if (model !== undefined) assertModel(ctx, line?.role ?? old.role, model);

  const accounting = [...state.accounting];
  if (line || known) {
    const named =
      ranOn ?? invalid(old.item, `run "${id}" has no model`, "add the model that ran it");
    const { estimate, ...base } = line ?? {
      item: old.item,
      role: old.role ?? "",
      startedAt: old.startedAt ?? call.at,
      endedAt: old.endedAt ?? call.at,
    };
    const basisNow = basis ?? (given || estimate !== true ? "actual" : "estimated");
    const next: Accounting = { ...base, ...raw, model: named };
    if (!known || basisNow === "estimated") next.estimate = true;
    if (line) accounting[positionOf(state, old)] = next;
    else {
      accounting.push(next);
      const { role: _role, model: _model, startedAt: _start, endedAt: _end, ...bare } = run;
      run = { ...bare, line: accounting.filter((a) => a.item === old.item).length };
    }
  } else {
    if (durationMs !== undefined)
      invalid(old.item, "a duration without tokens", "give tokensIn and tokensOut too");
    if (model !== undefined) run = { ...run, model };
  }
  run = withFigures(run, scope ?? (old.total ? "cumulative" : "segment"), raw);
  const s = book(
    ctx,
    state,
    { ...state, accounting },
    runs.map((r) => (r === old ? run : r)),
    run,
    call,
  );
  if (same(s.accounting, state.accounting) && same(readExt(s, "drive"), ctx.drive))
    fail("no-op", `run "${id}" already has these figures`, "give at least one different value");
  return s;
}
