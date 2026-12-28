// ADLC E5 (ex-workflow #67, docs/adlc/specs/E5-spec.md section 7): what differs between two versions of
// a profile, for a person who has to decide. `null` is no version: the floor alone.
import { canonicalJson } from "../adlc/canonical.ts";
import { combine, sorted } from "./combine.ts";
import { loosened } from "./loosened.ts";
import { quoted } from "./text.ts";
import type { Guardrail, Guidance, Profile, Requirement } from "./types.ts";
import { weakened } from "./weaker.ts";

export interface RowChange {
  /** Key of a guardrail, or `class:<name>`. */
  key: string;
  change: "new" | "stricter" | "looser" | "gone";
  before?: string;
  after?: string;
}
/** Word for word: this is what a worker will read. */
export interface GuidanceChange {
  change: "new" | "gone";
  kind: Guidance["kind"];
  text: string;
}

/** What gets looser from one version to another; to nothing, all it asks beside the floor. */
export function loosenedTo(from: Profile, to: Profile | null): string[] {
  return loosened(from, to ?? { ...from, applies: { classes: [] }, practices: [] });
}

function asked(profile: Profile | null): { requirements: Requirement[]; guidance: Guidance[] } {
  const from = profile?.applies.from ?? "low";
  const share = { source: "version", from, practices: profile?.practices ?? [] };
  const combined = combine([share]);
  if (!combined.ok) throw new TypeError("dry run: not a profile that readProfile accepts");
  return combined.value;
}

/** The guardrails and classes that differ, sorted by key. A row that is both ways is `looser`. */
export function rowChanges(before: Profile | null, after: Profile | null): RowChange[] {
  const out: RowChange[] = [];
  const old = asked(before).requirements;
  const next = asked(after).requirements;
  for (const was of old) {
    const now = next.find((r) => r.key === was.key);
    const from = terms(was.practice);
    if (now === undefined) out.push({ key: was.key, change: "gone", before: from });
    else if (canonical(was.practice) !== canonical(now.practice)) {
      const looser = weakened({ requirements: [was] }, { requirements: [now] }).length > 0;
      const change = looser ? "looser" : "stricter";
      out.push({ key: was.key, change, before: from, after: terms(now.practice) });
    }
  }
  for (const { key, practice } of next)
    if (!old.some((r) => r.key === key)) out.push({ key, change: "new", after: terms(practice) });
  const [was, now] = [before?.applies.classes ?? [], after?.applies.classes ?? []];
  for (const name of was)
    if (!now.includes(name)) out.push({ key: `class:${name}`, change: "gone" });
  for (const name of now)
    if (!was.includes(name)) out.push({ key: `class:${name}`, change: "new" });
  return sorted(out, (r) => r.key);
}

/** The guidance that comes and goes; another value of a choice is one of each. */
export function guidanceChanges(before: Profile | null, after: Profile | null): GuidanceChange[] {
  const old = asked(before).guidance;
  const next = asked(after).guidance;
  const lacks = (rows: Guidance[], g: Guidance) =>
    !rows.some((r) => r.kind === g.kind && r.text === g.text);
  return [
    ...old.filter((g) => lacks(next, g)).map((g) => ({ change: "gone" as const, ...plain(g) })),
    ...next.filter((g) => lacks(old, g)).map((g) => ({ change: "new" as const, ...plain(g) })),
  ];
}

const plain = ({ kind, text }: Guidance) => ({ kind, text });

function canonical(practice: Guardrail): string {
  const text = canonicalJson(practice);
  return text.ok ? text.value : "";
}

/** The fields of a guardrail that make it stricter or looser; its key names the rest. */
function terms(p: Guardrail): string {
  const parts = [`from ${p.from}`];
  if (p.kind === "action") {
    const by = p.issuer === "human" ? "a person" : `a role with ${quoted(p.issuer.capability)}`;
    parts.push(`approved by ${by}`, `use ${p.use}`, `for ${p.maxTtlMs} ms at most`);
  }
  if (p.optional) parts.push("optional");
  return parts.join(", ");
}
