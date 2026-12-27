// ADLC C5 (ex-workflow #61, spec C5 D13): which events say that the config or a stage policy
// may have changed. Some ceremonies write them and log their own event, not `config.changed`.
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
    return !isObject(payload) || !isSame(payload.before, payload.after);
  return false;
}

function isObject(v: unknown): v is Payload {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const isEmpty = (v: unknown) => Array.isArray(v) && v.length === 0;

/** Equal as data; anything that has no canonical text is not equal. */
function isSame(a: unknown, b: unknown): boolean {
  if (!isObject(a) || !isObject(b)) return false;
  const x = canonicalJson(a);
  const y = canonicalJson(b);
  return x.ok && y.ok && x.value === y.value;
}
