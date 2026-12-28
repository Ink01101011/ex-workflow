// ADLC C5 (ex-workflow #61, spec C5 sections 3 to 5): what is current in a state, and who may issue.
// Current is read from the state it is given; what the caller says is only compared with it.
import type { AttemptRecord } from "../common/adlc/attempt.ts";
import type { ActionRule, AuthorizationPolicy } from "../common/adlc/authorization-policy.ts";
import { readBook, type AuthorizationRecord } from "../common/adlc/authorization.ts";
import { briefText, profileText } from "../common/adlc/canonical.ts";
import { accept, refuse, rejection } from "../common/adlc/checked.ts";
import { readEvidenceBook } from "../common/adlc/evidence-book.ts";
import type {
  AttemptIdentity,
  Checked,
  Digest,
  Rejection,
  Timestamp,
} from "../common/adlc/types.ts";
import { workersOf } from "../common/workers.ts";
import { synthesizeBrief } from "../core/brief.ts";
import { atWork } from "../core/items/running.ts";
import { roleOf } from "../core/roles/lookup.ts";
import type { Event, Methodology, WorkItem, WorkflowState } from "../core/types.ts";
import { copyOf } from "./authorization-input.ts";
import { EVIDENCE_KEY } from "./evidence-state.ts";
import { readExt } from "./ext.ts";
import { planOf } from "./profile-plan.ts";

type WorkerActor = Pick<AttemptIdentity, "actor" | "role">;

export const AUTHORIZATION_KEY = "adlc-authorization";

/** A canonical text and the host's digest of it. */
export interface DigestPair {
  text: string;
  digest: Digest;
}
export interface AuthorizationSetup<N extends string> {
  methodology: Methodology<unknown, N>;
  policy: AuthorizationPolicy;
  /** Relevant facts the methodology keeps outside the brief; `{}` when there are none (D10). */
  facts: (state: WorkflowState<N>, item: WorkItem) => Record<string, unknown>;
  /**
   * Whether an event may have changed `facts` of the item. Give it when they can return to an old
   * value: without it such a change shows only while it lasts. Anything but `false` counts (D11).
   */
  factsChanged?: (event: Event, item: WorkItem) => boolean;
}
/** What the host read under the state lock. */
export interface Current {
  /** the stored attempt */
  attempt: AttemptRecord;
  brief: DigestPair;
  profile: DigestPair;
  now: Timestamp;
}

const DIGEST = /^sha256:[0-9a-f]{64}$/;

/** The two texts of the state as it is; the host hashes them. */
export function currentTexts<N extends string>(
  state: WorkflowState<N>,
  setup: AuthorizationSetup<N>,
  itemId: string,
): Checked<{ brief: string; profile: string }> {
  if (!setup?.methodology)
    return refuse([rejection("invalid-shape", "/setup/methodology", "there is no methodology")]);
  const out: Rejection[] = [];
  const { methodology, facts } = setup;
  if (methodology.name !== state.methodology)
    out.push(
      rejection("invalid-shape", "/setup/methodology", `the state is of "${state.methodology}"`),
    );
  if (typeof facts !== "function")
    out.push(rejection("invalid-shape", "/setup/facts", "facts is not a function"));
  if (typeof itemId !== "string") return refuse([denied("/item", "no item is named")]);
  const item = Object.hasOwn(state.items, itemId) ? state.items[itemId] : undefined;
  // synthesizeBrief throws for each of these
  if (item?.id !== itemId) out.push(denied("/item", `item "${itemId}" is not in the state`));
  else {
    if (item.role === undefined || !roleOf(state, item.role))
      out.push(denied("/item/role", `item "${itemId}" has no registered role`));
    if (!state.stages.some((s) => s.id === item.stage))
      out.push(denied("/item/stage", `item "${itemId}" is in a stage the state does not have`));
  }
  if (out.length || !item) return refuse(out);
  let brief: Checked<string>;
  try {
    brief = briefText(synthesizeBrief(state, methodology, item), facts(state, item));
  } catch {
    // a hook of the methodology or `facts` failed: what is current is not known (D27)
    return refuse([denied("/current/brief", "the brief of the state cannot be made")]);
  }
  const plan = planOf(state, itemId);
  const profile = plan.ok
    ? profileText({
        methodology: state.methodology,
        config: state.config,
        agreements: state.agreements,
        stages: state.stages,
        practices: plan.value?.plan,
      })
    : plan;
  if (brief.ok && profile.ok) return accept({ brief: brief.value, profile: profile.value });
  return refuse([...under("/current/brief", brief), ...under("/current/profile", profile)]);
}

/** Refuses texts that are not those of the state (D25); returns the digests that are current. */
export function checkCurrent<N extends string>(
  state: WorkflowState<N>,
  setup: AuthorizationSetup<N>,
  itemId: string,
  current: Current,
): Checked<{ inputDigest: Digest; profileRevision: string }> {
  const texts = currentTexts(state, setup, itemId);
  if (!texts.ok) return texts;
  const given = copyOf({ current: current ?? {} });
  if (!given.ok) return given;
  ({ current } = given.value as { current: Current });
  const out: Rejection[] = [];
  for (const key of ["brief", "profile"] as const) {
    const pair = current[key] as Partial<DigestPair> | null | undefined;
    if (typeof pair?.digest !== "string" || !DIGEST.test(pair.digest))
      out.push(denied(`/current/${key}`, `the current ${key} has no SHA-256 digest`));
    else if (pair.text !== texts.value[key])
      out.push(denied(`/current/${key}`, `the text given is not the ${key} of the state`));
  }
  if (out.length) return refuse(out);
  return accept({ inputDigest: current.brief.digest, profileRevision: current.profile.digest });
}

/**
 * Why `issuer` may not issue this record (D20 to D23); empty when it may. `workers`: every attempt of
 * the item the host has stored, also those the evidence book names. A person may approve any action; the engine only checks the word.
 */
export function issuerProblems<N extends string>(
  state: WorkflowState<N>,
  rule: ActionRule,
  record: AuthorizationRecord,
  issuer: { by: string; actor?: string },
  workers: readonly WorkerActor[],
): Rejection[] {
  const itemId = record.attempt.itemId;
  const item = Object.hasOwn(state.items, itemId) ? state.items[itemId] : undefined;
  if (item?.id !== itemId) return [denied("/item", `item "${itemId}" is not in the state`)];
  const own = authorizationsOf(state, itemId);
  if (!own.ok) return own.rejections;
  if (!isWorkerList(workers))
    return [rejection("invalid-shape", "/workers", "workers is not a list of { actor, role }")];
  const evidence = readEvidenceBook(readExt(state, EVIDENCE_KEY), state.events);
  if (!evidence.ok) return evidence.rejections;
  const { items } = evidence.value;
  const sent = Object.hasOwn(items, itemId) ? items[itemId]!.dispatches.map((d) => d.worker) : [];
  // every attempt is stored, so a list without an actor of the books is not the whole list
  const absent = [...own.value, ...sent].find((r) => !workers.some((w) => w.actor === r.actor));
  if (absent)
    return [
      rejection("invalid-shape", "/workers", `workers does not name "${absent.actor}", who works`),
    ];
  const out: Rejection[] = [];
  const { by, actor } = issuer;
  if (by !== "human") {
    const role = typeof by === "string" ? roleOf(state, by) : undefined;
    const held = role?.capabilities as readonly string[] | undefined;
    if (
      rule.issuer === "human" ||
      !held?.includes("approve-gate") ||
      !held.includes(rule.issuer.capability)
    )
      out.push(
        denied(
          "/issuedBy",
          `${typeof by === "string" ? `"${by}"` : "nobody"} has no right to approve "${record.action}"`,
        ),
      );
    // `workersOf` begins at the last rework; every dispatch counts here, and so every author
    const roles = [
      ...workersOf(state, item),
      ...item.transitions.filter((t) => atWork(t.to)).map((t) => t.by),
      ...[...own.value, ...sent].map((r) => r.role),
      record.role,
      ...workers.map((w) => w.role),
    ];
    if (roles.includes(by)) out.push(denied("/issuedBy", `role "${by}" works on "${itemId}"`));
    if (actor === undefined)
      out.push(denied("/issuedBy/actor", "a role that approves must name its actor"));
  }
  if (actor !== undefined) {
    // the list names every actor of both books: checked above
    const actors = workers.map((w) => w.actor);
    if (typeof actor !== "string" || actor === "")
      out.push(denied("/issuedBy/actor", "the actor of the issuer is empty"));
    else if (actors.includes(actor))
      out.push(denied("/issuedBy/actor", `"${actor}" works on "${itemId}"`));
  }
  return out;
}

/** The records of the state, oldest first; those of one item when `itemId` is given. */
export function authorizationsOf(
  state: WorkflowState<string>,
  itemId?: string,
): Checked<AuthorizationRecord[]> {
  const book = readBook(readExt(state, AUTHORIZATION_KEY));
  if (!book.ok) return book;
  return accept(
    book.value.records.filter((r) => itemId === undefined || r.attempt.itemId === itemId),
  );
}

const denied = (path: string, why: string): Rejection => rejection("grant-denied", path, why);

function under(prefix: string, checked: Checked<unknown>): Rejection[] {
  if (checked.ok) return [];
  return checked.rejections.map((r) =>
    rejection(r.code, r.path === "/" ? prefix : `${prefix}${r.path}`, r.message),
  );
}

const named = (x: unknown): boolean => typeof x === "string" && x !== "";

function isWorkerList(v: unknown): v is WorkerActor[] {
  if (!Array.isArray(v)) return false;
  const list: unknown[] = [...v];
  return list.every((w) => {
    if (typeof w !== "object" || w === null) return false;
    const { actor, role } = w as Partial<WorkerActor>;
    return named(actor) && named(role);
  });
}
