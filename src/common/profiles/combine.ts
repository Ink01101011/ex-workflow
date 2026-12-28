// ADLC D1 (ex-workflow #63, spec section 4): combines the practices of several profiles with the
// floor. Every field is joined by the stricter of two values, so neither the order of the profiles
// nor one profile more can make a requirement weaker (I1).
import { accept, refuse, rejection } from "../adlc/checked.ts";
import type { Checked, Rejection } from "../adlc/types.ts";
import type { RiskLevel } from "../risk/escalation.ts";
import { keyOf, LEVELS, SECURITY_REVIEW } from "./practices.ts";
import { quoted } from "./text.ts";
import type { Guardrail, Guidance, Practice, Requirement } from "./types.ts";

/** What one source asks for; `from` is the lowest level at which its guardrails are asked. */
export interface Share {
  source: string;
  practices: readonly Practice[];
  from: RiskLevel;
}

/** In every plan (D5). No field of a profile, an operator or a binding reaches it. */
function floor(): Share {
  return {
    source: "floor",
    from: "high",
    practices: [
      { kind: "approval", by: "human" },
      { kind: "review", evidence: SECURITY_REVIEW },
    ],
  };
}

/** Requirements and guidance of all shares and the floor, sorted by key. */
export function combine(
  shares: readonly Share[],
): Checked<{ requirements: Requirement[]; guidance: Guidance[] }> {
  const requirements = new Map<string, Requirement>();
  const guidance = new Map<string, Guidance>();
  const choices = new Map<string, Map<string, string[]>>();
  for (const share of [floor(), ...shares])
    for (const practice of share.practices) {
      const sources = [share.source];
      if (practice.kind === "constraint" || practice.kind === "advice") {
        addGuidance(guidance, { kind: practice.kind, text: practice.text, sources });
      } else if (practice.kind === "choice") {
        const { topic, value } = practice;
        const values = choices.get(topic) ?? new Map<string, string[]>();
        values.set(value, union(values.get(value) ?? [], sources));
        choices.set(topic, values);
        addGuidance(guidance, { kind: "choice", text: `${topic}: ${value}`, sources });
      } else {
        const key = keyOf(practice);
        const own: Requirement = { key, practice: filled(practice, share.from), sources };
        const seen = requirements.get(key);
        requirements.set(key, seen === undefined ? own : join(seen, own));
      }
    }
  const out = [...opposites(choices), ...twoKinds(requirements)];
  if (out.length) return refuse(out);
  return accept({
    requirements: sorted([...requirements.values()], (r) => r.key),
    guidance: sorted([...guidance.values()], guidanceKey),
  });
}

/** A copy sorted by UTF-16 code unit of a key. */
export function sorted<T>(rows: readonly T[], keyFor: (row: T) => string): T[] {
  // no Array#toSorted: the tests run on Node 18
  // oxlint-disable-next-line unicorn/no-array-sort
  return [...rows].sort((a, b) => {
    const x = keyFor(a);
    const y = keyFor(b);
    return x < y ? -1 : x > y ? 1 : 0;
  });
}

/** Sorted, no doubles. */
export function union(a: readonly string[], b: readonly string[]): string[] {
  return sorted([...new Set([...a, ...b])], (s) => s);
}

const guidanceKey = (g: Guidance): string => `${g.kind}:${g.text}`;
const lower = (a: RiskLevel, b: RiskLevel): RiskLevel =>
  LEVELS.indexOf(a) <= LEVELS.indexOf(b) ? a : b;
const higher = (a: RiskLevel, b: RiskLevel): RiskLevel => (lower(a, b) === a ? b : a);

function addGuidance(rows: Map<string, Guidance>, own: Guidance): void {
  const key = guidanceKey(own);
  const seen = rows.get(key);
  rows.set(key, seen === undefined ? own : { ...own, sources: union(seen.sources, own.sources) });
}

type Checkable = Exclude<Practice, { kind: "choice" | "constraint" | "advice" }>;

function filled(practice: Checkable, from: RiskLevel): Guardrail {
  const own = "from" in practice && practice.from !== undefined ? practice.from : "low";
  const optional = "optional" in practice && practice.optional === true;
  return { ...practice, from: higher(own, from), optional };
}

/** The stricter of two demands with the same key. */
export function join(a: Requirement, b: Requirement): Requirement {
  const from = lower(a.practice.from, b.practice.from);
  const optional = a.practice.optional && b.practice.optional;
  const sources = union(a.sources, b.sources);
  if (a.practice.kind !== "action" || b.practice.kind !== "action")
    return { key: a.key, practice: { ...a.practice, from, optional }, sources };
  const x = a.practice;
  const y = b.practice;
  const practice: Guardrail = {
    kind: "action",
    action: x.action,
    issuer: sameIssuer(x.issuer, y.issuer) ? x.issuer : "human",
    use: x.use === "once" || y.use === "once" ? "once" : "attempt",
    maxTtlMs: Math.min(x.maxTtlMs, y.maxTtlMs),
    from,
    optional,
  };
  return { key: a.key, practice, sources };
}

type Issuer = "human" | { capability: string };
function sameIssuer(a: Issuer, b: Issuer): boolean {
  if (a === "human" || b === "human") return a === b;
  return a.capability === b.capability;
}

/** Nobody can keep both values of one topic, and the engine does not pick one. */
function opposites(choices: Map<string, Map<string, string[]>>): Rejection[] {
  const out: Rejection[] = [];
  for (const [topic, values] of sorted([...choices.entries()], ([name]) => name)) {
    if (values.size < 2) continue;
    const said = sorted([...values.entries()], ([value]) => value).map(
      ([value, sources]) => `"${value}" (${sources.join(", ")})`,
    );
    out.push(
      rejection("invalid-shape", "/profiles", `"${topic}" is asked as ${said.join(" and as ")}`),
    );
  }
  return out;
}

/** The author's own run gives a check, and may not give a review: one kind cannot be both. */
function twoKinds(rows: Map<string, Requirement>): Rejection[] {
  const out: Rejection[] = [];
  for (const row of sorted([...rows.values()], (r) => r.key)) {
    if (row.practice.kind !== "check") continue;
    const other = rows.get(`review:${row.practice.evidence}`);
    if (other === undefined) continue;
    out.push(
      rejection(
        "invalid-shape",
        "/profiles",
        `${quoted(row.practice.evidence)} is a check for ${row.sources.join(", ")} and a review for ${other.sources.join(", ")}`,
      ),
    );
  }
  return out;
}
