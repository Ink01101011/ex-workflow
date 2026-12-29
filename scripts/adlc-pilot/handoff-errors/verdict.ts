// The preregistered rule that turns endpoint results into "gain", "no gain" or "incomplete".

import type { Arm } from "./score.ts";
import { TASKS } from "./tasks.ts";

export interface Endpoint {
  task: string;
  arm: Arm;
  variant: "baseline" | "check";
  /** The final answer of stage 3 is the true one. */
  passed: boolean;
}

export interface Verdict {
  result: "gain" | "no-gain" | "incomplete";
  /** Error-arm tasks only the check passes, and only the baseline passes. */
  won: string[];
  lost: string[];
  /** Clean-arm tasks the baseline passes and the check fails. */
  cleanRegressions: string[];
  reason: string;
}

export const MIN_TASKS = 8;
export const MIN_NET_WINS = 2;

/** `excluded` are the tasks whose stage-1 note could not carry the planted error. */
export function judge(endpoints: readonly Endpoint[], excluded: readonly string[]): Verdict {
  const none = { won: [], lost: [], cleanRegressions: [] };
  const incomplete = (reason: string): Verdict => ({ result: "incomplete", ...none, reason });
  const tasks = TASKS.map((task) => task.id).filter((id) => !excluded.includes(id));
  if (tasks.length < MIN_TASKS)
    return incomplete(`${tasks.length} valid tasks, at least ${MIN_TASKS} are needed`);
  const cells = new Map<string, boolean>();
  for (const e of endpoints) {
    const key = `${e.task}.${e.arm}.${e.variant}`;
    if (typeof e.passed !== "boolean") return incomplete(`${key} has no pass or fail`);
    if (cells.has(key)) return incomplete(`${key} has two results`);
    cells.set(key, e.passed);
  }
  const won: string[] = [];
  const lost: string[] = [];
  const cleanRegressions: string[] = [];
  for (const task of tasks) {
    const cell = (arm: Arm, variant: string): boolean | undefined =>
      cells.get(`${task}.${arm}.${variant}`);
    const [cb, cc] = [cell("clean", "baseline"), cell("clean", "check")];
    const [eb, ec] = [cell("error", "baseline"), cell("error", "check")];
    if (cb === undefined || cc === undefined || eb === undefined || ec === undefined)
      return incomplete(`${task} lacks a result`);
    if (ec && !eb) won.push(task);
    if (eb && !ec) lost.push(task);
    if (cb && !cc) cleanRegressions.push(task);
  }
  const gain = won.length - lost.length >= MIN_NET_WINS && cleanRegressions.length === 0;
  return {
    result: gain ? "gain" : "no-gain",
    won,
    lost,
    cleanRegressions,
    reason: `${won.length} won, ${lost.length} lost, ${cleanRegressions.length} clean regressions over ${tasks.length} tasks`,
  };
}
