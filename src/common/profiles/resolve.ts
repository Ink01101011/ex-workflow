// ADLC D1 (ex-workflow #63, spec sections 3 and 4): which class an item has, and the plan that the
// profiles of that class give. Pure: the same input gives the same plan.
import type { WorkItem } from "../../core/types.ts";
import { accept, refuse, rejection } from "../adlc/checked.ts";
import type { Checked, Rejection } from "../adlc/types.ts";
import { combine, union, type Share } from "./combine.ts";
import { readOperator } from "./operator.ts";
import { LEVELS } from "./practices.ts";
import { readProfile, TASK_CLASSES } from "./read.ts";
import { quoted } from "./text.ts";
import type { OperatorWord, Profile, Requirement, ResolvedPlan, TaskClass } from "./types.ts";

export interface ResolveInput {
  item: Pick<WorkItem, "id" | "type" | "tags">;
  offered: readonly Profile[];
  operator?: OperatorWord;
}

const CLASS_TAG = "class:";

/** The classes an item names by its type and its tags, sorted. */
export function namedClasses(item: ResolveInput["item"]): Checked<TaskClass[]> {
  const named: string[] = [];
  if (item.type === "bug") named.push("bug-fix");
  if (item.type === "story") named.push("feature");
  const out: Rejection[] = [];
  const tags: unknown = item.tags ?? [];
  if (!Array.isArray(tags))
    return refuse([rejection("invalid-shape", "/item/tags", "not a list of tags")]);
  for (let i = 0; i < tags.length; i++) {
    const tag: unknown = tags[i];
    if (typeof tag !== "string") {
      out.push(rejection("invalid-shape", `/item/tags/${i}`, "a tag is a text"));
      continue;
    }
    if (!tag.startsWith(CLASS_TAG)) continue;
    const name = tag.slice(CLASS_TAG.length);
    if ((TASK_CLASSES as readonly string[]).includes(name)) named.push(name);
    else
      out.push(rejection("unknown-key", `/item/tags/${i}`, `${quoted(tag)} names no known class`));
  }
  return out.length ? refuse(out) : accept(union(named, []) as TaskClass[]);
}

/** The plan of an item for all risk levels, or every reason why there is none. */
export function resolvePlan(input: ResolveInput): Checked<ResolvedPlan> {
  try {
    return planOf(input);
  } catch {
    return refuse([rejection("invalid-shape", "", "the input cannot be read")]);
  }
}

function planOf(input: ResolveInput): Checked<ResolvedPlan> {
  const { item } = input;
  if (typeof item.id !== "string" || item.id === "")
    return refuse([rejection("invalid-shape", "/item/id", "the item has no id")]);
  const offered = readOffered(input.offered);
  if (!offered.ok) return offered;
  const word = input.operator === undefined ? undefined : readOperator(input.operator);
  if (word !== undefined && !word.ok) return word;
  const operator = word?.value;
  const named = namedClasses(item);
  if (!named.ok) return named;
  const chosen = classOf(named.value, operator);
  if (!chosen.ok) return chosen;
  const taken = take(offered.value, chosen.value, named.value, operator?.add ?? []);
  if (!taken.ok) return taken;
  const combined = combine(taken.value);
  if (!combined.ok) return combined;
  const { guidance } = combined.value;
  const kept = dropped(combined.value.requirements, operator?.drop ?? []);
  if (!kept.ok) return kept;
  const requirements = raised(kept.value, operator);
  if (!requirements.some((r) => r.practice.kind === "check" && r.practice.from === "low"))
    return refuse([
      rejection("invalid-shape", "/requirements", "no check is asked at every risk level"),
    ]);
  return accept({
    v: 1,
    item: item.id,
    class: chosen.value,
    named: named.value,
    profiles: union(
      taken.value.map((s) => s.source),
      [],
    ),
    requirements,
    guidance,
    ...(operator === undefined ? {} : { operator }),
  });
}

function readOffered(offered: readonly Profile[]): Checked<Profile[]> {
  const list: unknown = offered;
  if (!Array.isArray(list))
    return refuse([rejection("invalid-shape", "/profiles", "not a list of profiles")]);
  const out: Rejection[] = [];
  const profiles: Profile[] = [];
  for (let i = 0; i < list.length; i++) {
    const at = `/profiles/${i}`;
    const read = readProfile(list[i]);
    if (!read.ok) {
      for (const r of read.rejections)
        out.push(rejection(r.code, r.path === "/" ? at : at + r.path, r.message));
      continue;
    }
    const { id } = read.value;
    if (profiles.some((p) => p.id === id))
      out.push(rejection("invalid-shape", at, `profile "${id}" is offered twice`));
    profiles.push(read.value);
  }
  return out.length ? refuse(out) : accept(profiles);
}

function classOf(named: TaskClass[], operator: OperatorWord | undefined): Checked<TaskClass> {
  if (operator?.class !== undefined) return accept(operator.class);
  if (named.length === 1) return accept(named[0]!);
  const why = named.length === 0 ? "the item names no class" : `the item names ${named.join(", ")}`;
  return refuse([rejection("invalid-shape", "/class", `${why}: say which class it is`)]);
}

/** The shares of the class, of what the operator adds, and of the other classes the item names. */
function take(
  offered: Profile[],
  chosen: TaskClass,
  named: TaskClass[],
  add: string[],
): Checked<Share[]> {
  const out: Rejection[] = [];
  for (const id of add)
    if (!offered.some((p) => p.id === id))
      out.push(rejection("invalid-shape", "/operator/add", `${quoted(id)} is not offered`));
  // a class the item names and nobody serves would lose its guardrails without a word
  for (const name of union([chosen], named))
    if (!offered.some((p) => (p.applies.classes as string[]).includes(name)))
      out.push(rejection("invalid-shape", "/profiles", `no profile is offered for "${name}"`));
  if (out.length) return refuse(out);
  const shares: Share[] = [];
  for (const p of offered) {
    const { classes, from = "low" } = p.applies;
    const source = `${p.id}@${p.version}`;
    if (classes.includes(chosen) || add.includes(p.id))
      shares.push({ source, from, practices: p.practices });
    else if (classes.some((c) => named.includes(c)))
      shares.push({ source, from, practices: p.practices.filter(isMandatory) });
  }
  return accept(shares);
}

/** A guardrail that its profile does not call optional. */
function isMandatory(p: Profile["practices"][number]): boolean {
  if (p.kind === "choice" || p.kind === "constraint" || p.kind === "advice") return false;
  return !("optional" in p && p.optional === true);
}

function dropped(rows: Requirement[], drop: string[]): Checked<Requirement[]> {
  const out: Rejection[] = [];
  for (const key of drop) {
    const row = rows.find((r) => r.key === key);
    if (row === undefined)
      out.push(rejection("unknown-key", "/operator/drop", `${quoted(key)} is not asked`));
    else if (!row.practice.optional)
      out.push(
        rejection(
          "invalid-shape",
          "/operator/drop",
          `${quoted(key)} is not optional for ${row.sources.join(", ")}`,
        ),
      );
  }
  return out.length ? refuse(out) : accept(rows.filter((r) => !drop.includes(r.key)));
}

/** The operator takes a level as reached: all it asks is asked from the lowest level on. */
function raised(rows: Requirement[], operator: OperatorWord | undefined): Requirement[] {
  const level = operator?.atLeast;
  if (level === undefined) return rows;
  return rows.map((r) =>
    LEVELS.indexOf(r.practice.from) > LEVELS.indexOf(level)
      ? r
      : {
          key: r.key,
          practice: { ...r.practice, from: "low" },
          sources: union(r.sources, ["operator"]),
        },
  );
}
