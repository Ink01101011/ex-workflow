// ADLC D1 (ex-workflow #63, spec section 4): what a plan asks at one risk level, and the same as
// lines for a person. What a profile or a person wrote stands in quotes, never at the start of a line.
import type { RiskLevel } from "../risk/escalation.ts";
import { LEVELS } from "./practices.ts";
import { quoted } from "./text.ts";
import type { Guardrail, OperatorWord, Requirement, ResolvedPlan } from "./types.ts";

/** The requirements asked at `level`; all of them when the level is not known. */
export function activeAt(plan: ResolvedPlan, level: RiskLevel): Requirement[] {
  const reached = LEVELS.includes(level) ? LEVELS.indexOf(level) : LEVELS.length;
  return plan.requirements.filter((r) => LEVELS.indexOf(r.practice.from) <= reached);
}

/**
 * One line for each fact; the first three to four are the head. `gone` is that of the stored record:
 * what the plan before asked, at any level, and the operator let go.
 */
export function planView(
  plan: ResolvedPlan,
  level: RiskLevel,
  gone: readonly Requirement[] = [],
): string[] {
  const lines = [
    `plan of item ${quoted(plan.item)}: class ${plan.class}, risk level ${LEVELS.includes(level) ? level : "unknown, taken as the highest"}`,
    `profiles: ${names(plan.profiles)}`,
  ];
  if (plan.operator !== undefined) lines.push(operatorLine(plan.operator));
  for (const { key, practice, sources } of gone) {
    const now = plan.requirements.find((r) => r.key === key);
    const less = now ? `; now ${terms(now.practice)}` : "";
    lines.push(
      `${now ? "loosened" : "let go"}: ${terms(practice)}; asked by ${names(sources)}${less}`,
    );
  }
  for (const { practice, sources } of activeAt(plan, level)) {
    const drop = practice.optional ? "; optional" : "";
    lines.push(`asked: ${demand(practice)}${drop}; by ${names(sources)}`);
  }
  for (const { kind, text, sources } of plan.guidance)
    lines.push(`${kind}: ${quoted(text)}; nothing checks this; by ${names(sources)}`);
  return lines;
}

/** Refs and words of the engine as they are; anything else in quotes. */
function names(list: readonly string[]): string {
  return list.map((s) => (/^[A-Za-z0-9._@-]+$/.test(s) ? s : quoted(s))).join(", ");
}

function operatorLine(o: OperatorWord): string {
  const parts = [`operator ${quoted(o.by)}, reason ${quoted(o.reason)}`];
  if (o.class !== undefined) parts.push(`class ${o.class}`);
  if (o.atLeast !== undefined) parts.push(`at least ${o.atLeast}`);
  if (o.add !== undefined) parts.push(`adds ${o.add.map(quoted).join(", ")}`);
  if (o.drop !== undefined) parts.push(`drops ${o.drop.map(quoted).join(", ")}`);
  return parts.join("; ");
}

const terms = (p: Guardrail): string =>
  `${demand(p)}, from risk level ${p.from}${p.optional ? ", optional" : ""}`;

function demand(p: Guardrail): string {
  switch (p.kind) {
    case "acceptance":
      return "the item has acceptance criteria";
    case "grounding":
      return "a fresh, independent context snapshot before the start";
    case "check":
      return `check ${quoted(p.evidence)} on a pinned harness`;
    case "review":
      return `review ${quoted(p.evidence)} by a verifier who is no author`;
    case "record":
      return `record ${quoted(p.evidence)}, on the word of the worker`;
    case "approval":
      return `approval by ${who(p.by)}`;
    default:
      return `action ${quoted(p.action)} approved by ${who(p.issuer)}, use ${p.use}, for ${p.maxTtlMs} ms at most`;
  }
}

const who = (by: "human" | { capability: string }): string =>
  by === "human" ? "a person" : `a role with ${quoted(by.capability)}`;
