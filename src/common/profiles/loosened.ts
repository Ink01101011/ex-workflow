// ADLC E5 (ex-workflow #67, docs/adlc/specs/E5-spec.md section 3): what a new version of a profile asks
// less strictly than the present one. A person has to name exactly these rows.
import { combine, union } from "./combine.ts";
import { keyOf } from "./practices.ts";
import type { Practice, Profile, Requirement } from "./types.ts";
import { weakened } from "./weaker.ts";

/**
 * Sorted names of what gets looser; empty when nothing does. A row that another one replaces counts:
 * nobody here can see that a harness, a text or a choice is as strong as another one (V8).
 */
export function loosened(present: Profile, next: Profile): string[] {
  const out = weakened({ requirements: rows(present) }, { requirements: rows(next) }).map(
    (r) => r.key,
  );
  for (const name of present.applies.classes)
    if (!next.applies.classes.includes(name)) out.push(`class:${name}`);
  const kept = next.practices.map(guidanceName);
  for (const practice of present.practices) {
    const name = guidanceName(practice);
    if (name === undefined || kept.includes(name)) continue;
    out.push(practice.kind === "choice" ? keyOf(practice) : name);
  }
  return union(out, []);
}

/** The guardrails with the floor, so that a row which only repeats the floor may go. */
function rows({ applies, practices }: Profile): Requirement[] {
  const combined = combine([{ source: "version", from: applies.from ?? "low", practices }]);
  if (!combined.ok) throw new TypeError("loosened: not a profile that readProfile accepts");
  return combined.value.requirements;
}

/** Guidance that counts, with its value; `advice` and guardrails have none. */
function guidanceName(p: Practice): string | undefined {
  if (p.kind === "choice") return `${keyOf(p)}=${p.value}`;
  return p.kind === "constraint" ? `constraint:${p.text}` : undefined;
}
