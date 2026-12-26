// The runs behind the rule module `usage` (spec 33.5): the record of a run and its share of an
// agent's total. A run with an accounting line keeps its figures there and nowhere else.
import { estimateTokens } from "../../core/budget.ts";
import { failInput } from "../../core/errors.ts";
import type { Accounting, WorkItem } from "../../core/types.ts";
import { is, listCheck, recordCheck, type ChecksOf, type FieldCheck } from "./fields.ts";
import type { DriveContext, DriveWorkflow } from "./hooks.ts";
import { unitOf } from "./record.ts";

export type UsageBasis = "actual" | "estimated" | "unknown";
export interface Figures {
  tokensIn: number;
  tokensOut: number;
  durationMs: number;
}

export const NOTHING: Figures = { tokensIn: 0, tokensOut: 0, durationMs: 0 };

/** What a host knows about a run beside its accounting line. */
export interface RunFacts {
  /** Who ran it; the same id again is the same agent, resumed. */
  agent_id?: string;
  /** Left out: `estimated` for a line marked `estimate`, `unknown` when it has 0 tokens, else `actual`. */
  basis?: UsageBasis;
  /** `cumulative`: every figure is the agent's total so far, not only this run's. Default `segment`. */
  scope?: "segment" | "cumulative";
  /** The host has one total: it is in `tokensIn`, and says nothing about input and output. */
  split?: "unknown";
  toolUses?: number;
  /** Part of the duration that the run waited. */
  waitedMs?: number;
  note?: string;
}
/** The accounting `complete()` takes for a `drive` unit; `run` moves to `ext.drive.runs`. */
export interface DriveAccounting extends Accounting {
  run?: RunFacts;
}

/** One run of an item, in the order they ended. It is running while it has neither `line` nor `endedAt`. */
export interface DriveRun extends Pick<
  RunFacts,
  "agent_id" | "split" | "toolUses" | "waitedMs" | "note"
> {
  /** `<item>#<n>`. */
  id: string;
  item: string;
  /** Its accounting line, 1-based among the item's lines. A run that gave no usage has none. */
  line?: number;
  /** Without a line: what the line would say. */
  role?: string;
  model?: string;
  startedAt?: string;
  endedAt?: string;
  /** A cumulative reading as given; the line holds only this run's share of it. */
  total?: Figures;
  /** Usage unknown: the tokens charged in its place. */
  reserved?: number;
  /** A later cumulative reading that contains this run's unknown usage, so nothing is charged here. */
  coveredBy?: string;
}

/** A finite number of at least 0. */
const least0: FieldCheck = (v) =>
  is.number(v) === undefined && (v as number) >= 0 ? undefined : " must be a number of at least 0";
const FIGURES = { tokensIn: least0, tokensOut: least0, durationMs: least0 };
const ABOUT = {
  agent_id: is.text,
  split: is.oneOf("unknown"),
  toolUses: is.whole,
  waitedMs: least0,
  note: is.text,
};
export const FACTS = {
  ...ABOUT,
  basis: is.oneOf("actual", "estimated", "unknown"),
  scope: is.oneOf("segment", "cumulative"),
} satisfies ChecksOf<RunFacts>;
/** The fields a correction may set. */
export const CORRECTION = {
  ...FACTS,
  ...FIGURES,
  basis: is.oneOf("actual", "estimated"),
  model: is.text,
};
export type Correction = Partial<Figures> & RunFacts & { model?: string };

export const runsCheck: FieldCheck = listCheck(
  recordCheck(
    {
      ...ABOUT,
      id: is.text,
      item: is.text,
      line: is.count,
      role: is.text,
      model: is.text,
      startedAt: is.date,
      endedAt: is.date,
      total: recordCheck(FIGURES, Object.keys(FIGURES)),
      reserved: least0,
      coveredBy: is.text,
    } satisfies ChecksOf<DriveRun>,
    ["id", "item"],
  ),
);

export const isRunning = (run: DriveRun) => run.line === undefined && run.endedAt === undefined;

/** What one run of the item is expected to use: the unit's estimate, else the planner's own guess. */
export const reservationOf = ({ state, drive }: DriveContext, item: WorkItem): number =>
  unitOf(drive, item.id).estimate?.tokens ?? estimateTokens(state, item.weight);

const books = new WeakMap<object, { size: number; lines: Map<string, number[]> }>();

/** Positions of the item's lines in `state.accounting`; read once per book, also for many runs. */
function linesOf({ accounting }: DriveWorkflow, item: string): number[] {
  let book = books.get(accounting);
  if (book?.size !== accounting.length) {
    book = { size: accounting.length, lines: new Map() };
    for (const [at, line] of accounting.entries()) {
      const own = book.lines.get(line.item);
      if (own) own.push(at);
      else book.lines.set(line.item, [at]);
    }
    books.set(accounting, book);
  }
  return book.lines.get(item) ?? [];
}

/** Position of the run's line in `state.accounting`; -1 when it has none. */
export const positionOf = (state: DriveWorkflow, run: DriveRun): number =>
  run.line === undefined ? -1 : (linesOf(state, run.item)[run.line - 1] ?? -1);

export function lineOf(state: DriveWorkflow, run: DriveRun): Accounting | undefined {
  const line = state.accounting[positionOf(state, run)];
  if (run.line !== undefined && !line)
    failInput(
      `run "${run.id}" names accounting line ${run.line} of "${run.item}", which does not exist`,
      "restore the state file",
    );
  return line;
}

export function basisOf(run: DriveRun, line: Accounting | undefined): UsageBasis {
  // a line settled by correctAccounting is measured, whatever the run said before
  if (line && line.estimate !== true) return "actual";
  return line && run.reserved === undefined ? "estimated" : "unknown";
}

export interface Share extends Figures {
  toolUses: number;
  waitedMs: number;
  coveredBy?: string;
}

/**
 * Each ended run's own part. `runs` are the runs of one agent in order: a cumulative reading counts
 * for what it adds to the agent's total so far, so the largest reading is the total.
 */
export function sharesOf(state: DriveWorkflow, runs: readonly DriveRun[]): Map<string, Share> {
  const sum = { tokens: 0, tokensOut: 0, durationMs: 0, toolUses: 0, waitedMs: 0 };
  const shares = new Map<string, Share>();
  const unknown: Share[] = [];
  for (const run of runs) {
    if (isRunning(run)) continue;
    const line = lineOf(state, run);
    const raw = run.total ?? line ?? NOTHING;
    const part = (key: keyof typeof sum, value: number) => {
      const own = run.total ? Math.max(0, value - sum[key]) : value;
      sum[key] += own;
      return own;
    };
    const share: Share = {
      tokensIn: 0,
      tokensOut: 0,
      durationMs: part("durationMs", raw.durationMs),
      toolUses: part("toolUses", run.toolUses ?? 0),
      waitedMs: part("waitedMs", run.waitedMs ?? 0),
    };
    if (basisOf(run, line) === "unknown") {
      share.tokensIn = run.reserved ?? 0;
      unknown.push(share);
    } else {
      const tokens = part("tokens", raw.tokensIn + raw.tokensOut);
      share.tokensOut = Math.min(tokens, part("tokensOut", raw.tokensOut));
      share.tokensIn = tokens - share.tokensOut;
      if (run.total)
        for (const u of unknown.splice(0)) Object.assign(u, { tokensIn: 0, coveredBy: run.id });
    }
    shares.set(run.id, share);
  }
  return shares;
}

/** The share of every ended run of the job. */
export function allShares({ state, drive }: DriveContext): Map<string, Share> {
  const groups = new Map<string, DriveRun[]>();
  for (const run of drive.runs ?? []) {
    const key = run.agent_id === undefined ? `run ${run.id}` : `agent ${run.agent_id}`;
    const group = groups.get(key);
    if (group) group.push(run);
    else groups.set(key, [run]);
  }
  return new Map([...groups.values()].flatMap((g) => [...sharesOf(state, g)]));
}
