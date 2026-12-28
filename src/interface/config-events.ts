// ADLC C5 (ex-workflow #61, spec C5 D13): which events say that the config or a stage policy
// may have changed, and which say it of the record of `drive`. Some ceremonies write the config and
// log their own event, not `config.changed`.
import { canonicalJson } from "../common/adlc/canonical.ts";
import type { Event } from "../core/types.ts";

type Payload = Record<string, unknown>;

/** A payload that cannot be read counts as a change: a wrong "no change" costs more (D13). */
export function changesConfig({ type, payload }: Pick<Event, "type" | "payload">): boolean {
  if (type === "config.changed") return true;
  // scrum: `dodChanged` is also true when the given list is the old one; the payload does not tell
  if (type === "retro") return !isObject(payload) || payload.dodChanged !== false;
  if (type === "cadence.service-delivery-review")
    return !isObject(payload) || !["wip", "policies", "sle"].every((k) => isEmpty(payload[k]));
  if (type === "cadence.strategy-review")
    return (
      !isObject(payload) ||
      !isObject(payload.before) ||
      !isObject(payload.after) ||
      !sameData(payload.before, payload.after)
    );
  return false;
}

/**
 * True for a `drive.changed` that may have changed the job, or the unit of `itemId`. After `open` only
 * two ceremonies write them: `measure` a done row of the job, and `update`, which names the keys of
 * the job and the units, not whether a value is new.
 */
export function changesDrive({ type, payload }: Pick<Event, "type" | "payload">, itemId: string) {
  if (type !== "drive.changed") return false;
  if (!isObject(payload) || typeof payload.ceremony !== "string") return true;
  if (payload.ceremony === "measure") return true;
  if (payload.ceremony !== "update") return false;
  const { data } = payload;
  if (!isObject(data) || !Array.isArray(data.job) || !Array.isArray(data.units)) return true;
  return data.job.length > 0 || data.units.includes(itemId);
}

/** True for a `profile.resolved` of the item, or of one that cannot be read (#63). */
export function changesPlan({ type, payload }: Pick<Event, "type" | "payload">, itemId: string) {
  if (type !== "profile.resolved") return false;
  return !isObject(payload) || typeof payload.item !== "string" || payload.item === itemId;
}

function isObject(v: unknown): v is Payload {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const isEmpty = (v: unknown) => Array.isArray(v) && v.length === 0;

/** Equal as data; anything that has no canonical text is not equal. */
export function sameData(a: unknown, b: unknown): boolean {
  const x = canonicalJson(a);
  const y = canonicalJson(b);
  return x.ok && y.ok && x.value === y.value;
}
