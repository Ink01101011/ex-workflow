// The host: a table of keys, fences, seals and receipts, and the runs. Section 1 of the spec.
import type { Receipt } from "./end.ts";
import { decideEffect, requestGrant } from "./plan.ts";
import type { Order } from "./plan.ts";
import { attemptOf } from "./state.ts";
import { rpcAnswer, update } from "./world.ts";
import type { Proc, World } from "./world.ts";

export interface Entry {
  fence: number;
  sealed: boolean;
  state: "none" | "running" | "finished";
  /** the host lost what it knew of the attempt, and knows that it did */
  forgotten: boolean;
  stop: boolean;
  /** so many cancels it still answers and forgets */
  deaf: number;
  receipt?: Receipt;
  lost: boolean;
}
export interface Mail extends Order {
  answer?: "started" | "exists" | "refused" | "fenced";
  /** the sender waits no more */
  givenUp: boolean;
  slow: boolean;
}

const blank = (): Entry => ({
  fence: 0,
  sealed: false,
  state: "none",
  forgotten: false,
  stop: false,
  deaf: 0,
  lost: false,
});

function entryOf(w: World, id: string): Entry {
  let e = w.table.get(id);
  if (!e) w.table.set(id, (e = blank()));
  return e;
}

export function startArrives(w: World, mail: Mail): void {
  const e = entryOf(w, mail.attempt);
  const answer = ((): NonNullable<Mail["answer"]> => {
    // an order for a table that is gone: this one cannot know whether the key was used or sealed
    if (mail.tableId !== w.tableId || e.forgotten || e.sealed) return "refused";
    if (mail.token < e.fence || (e.state === "none" && w.hits("busy"))) {
      // a key that ran is not sealed: only `status` tells what became of it
      if (e.state !== "none") return "fenced";
      e.sealed = true;
      return "refused";
    }
    e.fence = mail.token;
    if (e.state !== "none") return "exists";
    e.state = "running";
    if (w.plan.hangs && w.more.chance(0.5)) {
      w.hanging.add(mail.attempt);
      e.deaf = w.more.pick([0, 1, 2, Infinity]);
    }
    const { tokens } = w.job.items[w.itemOf(mail.attempt)]!;
    const usage = 1 + w.random.below(Math.ceil(tokens * 1.3));
    w.observer.runBegan(mail.attempt, usage);
    w.runs.set(mail.attempt, run(w, mail.attempt, usage));
    return "started";
  })();
  if (mail.givenUp) w.count("fault: start arrives late");
  w.say(() => `host: start of ${mail.attempt} arrives: ${answer}`);
  if (w.hits("answer lost after")) w.window("W5");
  else mail.answer = answer;
}

export type Status = "running" | "finished" | "absent" | "fenced" | "unknown" | "unreachable";
export function hostStatus(w: World, id: string, fence: number): Status {
  return rpcAnswer(w, `status of ${id}`, () => {
    const e = entryOf(w, id);
    if (e.forgotten) return "unknown";
    if (fence < e.fence) return "fenced";
    e.fence = fence;
    return e.state === "none" ? "absent" : e.state;
  });
}

export type Cancelled =
  | "never-started"
  | "stopping"
  | "finished"
  | "fenced"
  | "unknown"
  | "unreachable";
export function hostCancel(w: World, id: string, fence: number): Cancelled {
  return rpcAnswer(w, `cancel of ${id}`, () => {
    const e = entryOf(w, id);
    if (e.forgotten) return "unknown";
    if (fence < e.fence) return "fenced";
    e.fence = fence;
    if (e.state === "finished") return "finished";
    if (e.state === "none") {
      if (!w.seals && !e.sealed) return "unknown";
      e.sealed = true;
      return "never-started";
    }
    if (e.deaf > 0) {
      e.deaf--;
      w.count("order: cancel not heard");
      return w.more.chance(0.7) ? "stopping" : "unknown";
    }
    e.stop = true;
    return "stopping";
  });
}

export function readReceipt(w: World, id: string): Receipt | "none" | "lost" | "unreachable" {
  return rpcAnswer(w, `receipt of ${id}`, () => {
    const e = entryOf(w, id);
    return e.lost ? "lost" : (e.receipt ?? "none");
  });
}

/** Whether the call came through. */
export function acknowledge(w: World, id: string, digest: string): boolean {
  const answer = rpcAnswer(w, `acknowledge ${id}`, () => {
    const e = entryOf(w, id);
    if (e.receipt?.digest === digest) {
      w.observer.acknowledged(id, w.stored);
      delete e.receipt;
    }
    return "ok";
  });
  return answer === "ok";
}

export const pendingReceipts = (w: World): string[] =>
  [...w.table].filter(([, e]) => e.receipt).map(([id]) => id);

/** One entry, a receipt with it. The run itself goes on: nobody told it. */
export function forget(w: World, id: string): void {
  const e = blank();
  e.forgotten = w.variant !== "forget-is-absent";
  w.table.set(id, e);
  const seen = w.observer.seen.get(id);
  if (seen) seen.forgotten = true;
}

export const hostFacts = (w: World): { tableId: string } | "unreachable" =>
  rpcAnswer(w, "facts", () => ({ tableId: w.tableId }));

/** All of it, and the new table has a new id. Runs go on, and no receipt of them will come. */
export function wipe(w: World): void {
  for (const id of w.table.keys()) {
    const seen = w.observer.seen.get(id);
    if (seen) seen.forgotten = true;
  }
  w.table.clear();
  w.tableId = w.newId("t");
}

function finish(
  w: World,
  id: string,
  end: { status: Receipt["status"]; usage: number; effects: Receipt["effects"] },
): void {
  const e = entryOf(w, id);
  w.runs.delete(id);
  w.hanging.delete(id);
  if (e.state !== "running") return;
  e.state = "finished";
  if (w.hits("receipt lost")) {
    e.lost = true;
    w.window("W6");
    w.say(() => `host: ${id} ended, its receipt is lost`);
    return;
  }
  const verdicts = w.faults
    ? (["pass", "pass", "pass", "pass", "rework", "none"] as const)
    : (["pass"] as const);
  const receipt: Receipt = {
    digest: w.newId("r"),
    foreign: w.hits("unreadable report"),
    status: end.status,
    verdict: end.status === "completed" ? w.random.pick(verdicts) : "none",
    usage: w.hits("usage unknown") ? undefined : end.usage,
    effects: end.effects,
  };
  e.receipt = receipt;
  w.observer.runEnded(id, receipt);
  w.say(() => `host: ${id} ${receipt.status} ${receipt.verdict}, receipt stored`);
}

/** One run with its effects. Any other actor may step at each `yield`. */
function* run(w: World, id: string, usage: number): Proc {
  const effects: Receipt["effects"] = {};
  const item = w.itemOf(id);
  const work = attemptOf(w.stored, id)?.purpose !== "verify";
  const over = (): boolean => {
    const status = w.hits("run crashes") ? "crashed" : entryOf(w, id).stop ? "cancelled" : "";
    if (status === "") return false;
    finish(w, id, { status, usage, effects });
    return true;
  };
  yield;
  for (let k = 0; work && k < w.job.items[item]!.effects; k++) {
    const key = `${id}/e${k}`;
    if (over()) return;
    yield* update(w, { actor: "host", doing: "request" }, (s, r) => {
      const a = attemptOf(s, id);
      if (a?.state !== "running" || s.grants.some((g) => g.key === key)) return { value: 0 };
      requestGrant(s, a, key, r);
      return { value: 0, write: true };
    });
    for (let wait = 0; wait < 15 && !w.approved(key); wait++) {
      if (over()) return;
      yield;
    }
    const permit = yield* update(w, { actor: "host", doing: "effect" }, (s, r) => {
      const value = decideEffect(s, { attempt: id, key, fence: entryOf(w, id).fence }, r);
      return { value, write: value === "permit" };
    });
    w.say(() => `host: effect ${key}: ${permit}`);
    if (permit === "refused") continue;
    if (over()) {
      w.window("W7");
      return;
    }
    if (w.hits("effect fails")) effects[key] = "failed";
    else {
      w.observer.effectDone(id, key, w.stored);
      w.say(() => `host: effect ${key} done`);
      if (!w.hits("effect result lost")) effects[key] = "done";
      else w.window("W7");
    }
    yield;
  }
  while (w.hanging.has(id)) {
    if (over()) return;
    yield;
  }
  if (!over()) finish(w, id, { status: "completed", usage, effects });
}
