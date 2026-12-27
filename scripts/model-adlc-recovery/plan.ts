// `planLaunch`, effects, leases and a person's calls (sections 3, 4, 6 and 7 of the spec). Pure, as
// end.ts. Each function says whether there is something to write.
import { askPerson, endUnstarted, heldAttempt, settleLeft } from "./end.ts";
import type { Hold, Rules } from "./end.ts";
import { attemptOf } from "./state.ts";
import type { Attempt, Grant, State } from "./state.ts";

export const TIMES = {
  lease: 120,
  skew: 30,
  attempt: 1500,
  grant: 900,
  unreachable: 900,
  grace: 60,
} as const;

export interface Order {
  attempt: string;
  token: number;
  tableId: string;
}

export interface Launcher {
  holder: string;
  /** of the facts read before the plan */
  tableId: string;
}

/** Section 3: what became of the questions. Only the answer of a person counts. */
function settleAnswers(s: State, r: Rules): boolean {
  let changed = false;
  for (const a of s.attempts) {
    if (a.pending === "" || a.settled || s.pendings.some((p) => p.id === a.pending)) continue;
    changed = true;
    const answer = s.decided[a.pending];
    if (s.items[a.item]!.status === "done") {
      a.settled = true;
      continue;
    }
    if (answer?.by === "human") {
      a.settled = true;
      if (answer.decision === "reject") s.items[a.item]!.status = "blocked";
    } else if (r.variant === "dropped-question" && !answer) a.settled = true;
    else askPerson(s, a, r);
  }
  return changed;
}

export function requestGrant(s: State, a: Attempt, key: string, r: Rules): Grant {
  const id = r.newId("g");
  const pending = r.newId("q");
  const { item, spec } = a;
  const g: Grant = { id, attempt: a.id, item, key, spec, state: "asked", pending, expires: 0 };
  s.grants.push(g);
  s.pendings.push({ id: pending, kind: "grant", item, about: id });
  return g;
}

/** C5's `consumeAuthorization`, as far as the model needs it. */
const isCurrent = (s: State, g: Grant, now: number) =>
  g.state === "approved" &&
  g.spec === s.items[g.item]!.spec &&
  s.items[g.item]!.current === g.attempt &&
  now < g.expires;

function launch(s: State, a: Attempt, by: Launcher, r: Rules): Order {
  s.fence++;
  a.state = "running";
  a.launched = true;
  a.deadline = r.now + TIMES.attempt;
  a.tableId = by.tableId;
  a.lease = { holder: by.holder, token: s.fence, until: r.now + TIMES.lease };
  if (r.variant === "consume-at-launch")
    for (const g of s.grants)
      if (g.attempt === a.id && g.key !== "" && isCurrent(s, g, r.now)) g.state = "used";
  return { attempt: a.id, token: s.fence, tableId: a.tableId };
}

const heldTokens = (s: State, r: Rules) =>
  s.attempts.reduce((n, a) => (s.ledger[a.id] === "held" ? n + r.job.items[a.item]!.tokens : n), 0);

function issue(s: State, item: number, purpose: "work" | "verify", r: Rules): Attempt {
  const a: Attempt = {
    id: r.newId("a"),
    item,
    iteration: s.iterations.length - 1,
    purpose,
    spec: s.items[item]!.spec,
    state: "issued",
    launched: false,
    deadline: 0,
    cancel: false,
    effects: {},
    receipt: "",
    late: "",
    sealed: false,
    sealToken: 0,
    tableId: "",
    pending: "",
    settled: false,
    startGrant: "",
  };
  s.attempts.push(a);
  s.ledger[a.id] = "held";
  return a;
}

export function planLaunch(
  s: State,
  by: Launcher,
  capacity: number,
  r: Rules,
): { changed: boolean; orders: Order[] } {
  const orders: Order[] = [];
  let changed = settleAnswers(s, r);
  changed = settleLeft(s, r) || changed;
  let room = capacity;
  for (const a of s.attempts) {
    if (a.state !== "issued") continue;
    const g = s.grants.find((x) => x.id === a.startGrant)!;
    if (isCurrent(s, g, r.now)) {
      if (room <= 0) continue;
      room--;
      if (r.variant !== "consume-after-start") g.state = "used";
      orders.push(launch(s, a, by, r));
    } else if (g.state === "asked" && g.spec === s.items[a.item]!.spec) {
      if (s.pendings.some((p) => p.id === g.pending)) continue;
      // closed by a plain decide(): an approval is no grant, a rejection is one
      g.state = "closed";
      if (s.decided[g.pending]?.decision === "reject")
        endUnstarted(s, a, { outcome: "denied", block: true }, r);
      else a.startGrant = requestGrant(s, a, "", r).id;
    } else {
      const block = s.decided[g.pending]?.decision === "reject";
      endUnstarted(s, a, { outcome: "denied", block }, r);
    }
    changed = true;
  }
  const open = s.attempts.filter((a) => a.state !== "ended").length;
  let places = Math.min(room, r.job.maxParallel - open);
  let used = s.iterations.at(-1)!.spent;
  if (r.variant !== "held-ignored") used += heldTokens(s, r);
  for (const [i, item] of s.items.entries()) {
    const { tokens, startGrant, effects, early } = r.job.items[i]!;
    if (places <= 0) break;
    if (item.status !== "todo" || used + tokens > r.job.budget) continue;
    places--;
    used += tokens;
    changed = true;
    const a = issue(s, i, "work", r);
    item.status = "in_progress";
    item.current = a.id;
    if (early) for (let k = 0; k < effects; k++) requestGrant(s, a, `${a.id}/e${k}`, r);
    if (startGrant) a.startGrant = requestGrant(s, a, "", r).id;
    else orders.push(launch(s, a, by, r));
  }
  return { changed, orders };
}

/** Section 7: a verification at an open gate. */
export function planVerify(s: State, i: number, by: Launcher, r: Rules): Order | undefined {
  if (!s.pendings.some((p) => p.kind === "gate" && p.item === i)) return undefined;
  if (s.attempts.some((a) => a.item === i && a.state !== "ended")) return undefined;
  const used = s.iterations.at(-1)!.spent + heldTokens(s, r);
  if (used + r.job.items[i]!.tokens > r.job.budget) return undefined;
  return launch(s, issue(s, i, "verify", r), by, r);
}

export function decideEffect(
  s: State,
  ask: { attempt: string; key: string; fence: number },
  r: Rules,
): "permit" | "permit-unwritten" | "refused" {
  const a = attemptOf(s, ask.attempt);
  if (a?.state !== "running" || a.cancel || ask.key in a.effects) return "refused";
  if (a.lease?.token !== ask.fence) return "refused";
  const g = s.grants.find((x) => x.attempt === a.id && x.key === ask.key);
  if (!g) return "refused";
  if (r.variant === "consume-at-launch" && g.state === "used") return "permit-unwritten";
  if (!isCurrent(s, g, r.now)) return "refused";
  if (r.variant === "check-without-write") return "permit-unwritten";
  g.state = "used";
  a.effects = { ...a.effects, [ask.key]: "open" };
  return "permit";
}

export function takeOver(s: State, holder: string, r: Rules): Hold[] {
  const holds: Hold[] = [];
  for (const a of s.attempts) {
    if (a.state !== "running" || a.lease!.holder === holder) continue;
    if (r.now < a.lease!.until + TIMES.skew) continue;
    s.fence++;
    a.lease = { holder, token: s.fence, until: r.now + TIMES.lease };
    holds.push({ attempt: a.id, holder, token: s.fence });
  }
  return holds;
}

/** Moves the end of all leases of the holder: forward to renew, to the past to give them up. */
export function moveLeases(s: State, holds: Hold[], until: number, r: Rules): boolean {
  let changed = false;
  for (const hold of holds) {
    const a = heldAttempt(s, hold, r);
    if (!a) continue;
    a.lease = { holder: hold.holder, token: hold.token, until };
    changed = true;
  }
  return changed;
}

export function requestCancel(s: State, id: string, r: Rules): boolean {
  const a = attemptOf(s, id);
  if (!a || a.state === "ended" || a.cancel) return false;
  a.cancel = true;
  if (a.state === "issued") endUnstarted(s, a, { outcome: "cancelled" }, r);
  return true;
}
