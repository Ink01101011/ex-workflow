// Test support for the profiles: samples, a corpus of refused documents and seeded random profiles.
import type { RejectionCode } from "../adlc/types.ts";
import { LEVELS, TOPICS } from "./practices.ts";
import type { Practice, Profile } from "./types.ts";

/** A valid profile with every kind of practice. */
export function sampleProfile(over: Record<string, unknown> = {}): Profile {
  const practices: Practice[] = [
    { kind: "acceptance" },
    { kind: "grounding", optional: true },
    { kind: "check", evidence: "test-run" },
    { kind: "review", evidence: "code-review", from: "medium" },
    { kind: "record", evidence: "notes", from: "high", optional: true },
    { kind: "approval", by: { capability: "approve-gate" }, from: "medium" },
    { kind: "action", action: "git.push", issuer: "human", use: "once", maxTtlMs: 60_000 },
    { kind: "choice", topic: "behaviour", value: "keep" },
    { kind: "constraint", text: "Touch one folder." },
    { kind: "advice", text: "Name the cause." },
  ];
  const profile: Profile = {
    id: "sample",
    version: 1,
    title: "A sample",
    applies: { classes: ["bug-fix"], from: "low" },
    practices,
  };
  return { ...profile, ...over } as Profile;
}

export interface Refused {
  name: string;
  value: unknown;
  code: RejectionCode;
  path: string;
}

const INHERITED: readonly string[] = ["toString", "constructor", "__proto__"];
const CHECK = { kind: "check", evidence: "test-run" };
const PUSH = {
  kind: "action",
  action: "git.push",
  issuer: "human",
  use: "once",
  maxTtlMs: 1,
};

/** Documents of JSON that are no profile, each with one refusal it must give. */
export function refusedProfiles(): Refused[] {
  const out: Refused[] = [];
  const add = (name: string, value: unknown, code: RejectionCode, path: string) =>
    out.push({ name, value, code, path });
  const top = (name: string, over: Record<string, unknown>, code: RejectionCode, path: string) =>
    add(name, sampleProfile(over), code, path);
  const row = (name: string, practice: unknown, code: RejectionCode, path: string) =>
    top(name, { practices: [CHECK, practice] }, code, `/practices/1${path}`);

  for (const value of [null, [], "profile", 1, true]) add("no object", value, "invalid-shape", "/");
  for (const key of ["id", "version", "title", "applies", "practices"]) {
    const { [key]: _gone, ...rest } = sampleProfile() as unknown as Record<string, unknown>;
    add(`no ${key}`, rest, "invalid-shape", `/${key}`);
    top(`null as ${key}`, { [key]: null }, "invalid-shape", `/${key}`);
  }
  for (const version of [0, -1, 1.5, "1", 2 ** 53])
    top(`version ${JSON.stringify(version)}`, { version }, "invalid-shape", "/version");
  for (const id of ["", "a b", "a/b", "-a", "a\n", "é", "floor", "operator", "Floor", "opus-fix"])
    top(`id ${JSON.stringify(id)}`, { id }, "invalid-shape", "/id");
  top("an id of 101 characters", { id: "a".repeat(101) }, "invalid-shape", "/id");
  for (const title of ["", " a", "a\nb", "a\u202eb", "a\u2028b", "a\u200bb", "a\u0000b"])
    top(`title ${JSON.stringify(title)}`, { title }, "invalid-shape", "/title");
  top("a title of 501 characters", { title: "a".repeat(501) }, "invalid-shape", "/title");

  top("applies is a list", { applies: [] }, "invalid-shape", "/applies");
  top("no classes", { applies: {} }, "invalid-shape", "/applies/classes");
  top("empty classes", { applies: { classes: [] } }, "invalid-shape", "/applies/classes");
  top("a class as text", { applies: { classes: "release" } }, "invalid-shape", "/applies/classes");
  top("class 1", { applies: { classes: [1] } }, "invalid-shape", "/applies/classes/0");
  const twice = { applies: { classes: ["release", "release"] } };
  top("a class twice", twice, "invalid-shape", "/applies/classes/1");
  top("level 1", { applies: { classes: ["release"], from: 1 } }, "invalid-shape", "/applies/from");
  top("no practices", { practices: [] }, "invalid-shape", "/practices");
  top("practices as object", { practices: {} }, "invalid-shape", "/practices");
  for (const word of ["other", "model", ...INHERITED]) {
    // JSON.parse makes "__proto__" an own key, as a file would
    const extra = JSON.parse(`{${JSON.stringify(word)}:"x"}`) as object;
    const withKey = (o: object) =>
      JSON.parse(`${JSON.stringify(o).slice(0, -1)},${JSON.stringify(extra).slice(1)}`) as unknown;
    add(`key ${word}`, withKey(sampleProfile()), "unknown-key", `/${word}`);
    const applies = withKey({ classes: ["release"] });
    top(`applies key ${word}`, { applies }, "unknown-key", `/applies/${word}`);
    row(`practice key ${word}`, withKey({ kind: "advice", text: "a" }), "unknown-key", `/${word}`);
    const by = withKey({ capability: "verify" });
    row(`issuer key ${word}`, { kind: "approval", by }, "unknown-key", `/by/${word}`);
    top(`class ${word}`, { applies: { classes: [word] } }, "unknown-key", "/applies/classes/0");
    const from = word;
    top(
      `level ${word}`,
      { applies: { classes: ["release"], from } },
      "unknown-key",
      "/applies/from",
    );
    row(`practice level ${word}`, { kind: "review", evidence: "r", from }, "unknown-key", "/from");
    row(`kind ${word}`, { kind: word }, "unknown-key", "/kind");
    row(`topic ${word}`, { kind: "choice", topic: word, value: "keep" }, "unknown-key", "/topic");
    const value = word;
    row(`value ${word}`, { kind: "choice", topic: "design", value }, "unknown-key", "/value");
    row(`approval by ${word}`, { kind: "approval", by: word }, "unknown-key", "/by");
    row(`issuer ${word}`, { ...PUSH, issuer: word }, "unknown-key", "/issuer");
    row(`use ${word}`, { ...PUSH, use: word }, "unknown-key", "/use");
  }
  for (const name of [...INHERITED, "valueOf"]) {
    row(`evidence ${name}`, { kind: "check", evidence: name }, "invalid-shape", "/evidence");
    row(`action ${name}`, { ...PUSH, action: name }, "invalid-shape", "/action");
    const by = { capability: name };
    row(`capability ${name}`, { kind: "approval", by }, "invalid-shape", "/by/capability");
    top(`id ${name}`, { id: name }, "invalid-shape", "/id");
  }
  row("a practice as text", "check", "invalid-shape", "");
  row("a practice as list", [], "invalid-shape", "");
  row("no kind", { evidence: "a" }, "invalid-shape", "/kind");
  row("no evidence", { kind: "check" }, "invalid-shape", "/evidence");
  row("no text", { kind: "advice" }, "invalid-shape", "/text");
  row("a line break in a text", { kind: "advice", text: "a\nb" }, "invalid-shape", "/text");
  row("no value", { kind: "choice", topic: "design" }, "invalid-shape", "/value");
  row("no topic", { kind: "choice", value: "one" }, "invalid-shape", "/topic");
  row("optional as text", { kind: "acceptance", optional: "no" }, "invalid-shape", "/optional");
  row(
    "an optional choice",
    { kind: "advice", text: "a", optional: true },
    "unknown-key",
    "/optional",
  );
  row("an optional action", { ...PUSH, optional: true }, "unknown-key", "/optional");
  row("no capability", { kind: "approval", by: {} }, "invalid-shape", "/by/capability");
  row("approval by null", { kind: "approval", by: null }, "invalid-shape", "/by");
  row("an empty action", { ...PUSH, action: "" }, "invalid-shape", "/action");
  const person = { capability: "human" };
  row("human as capability", { kind: "approval", by: person }, "invalid-shape", "/by/capability");
  for (const maxTtlMs of [0, 1.5, "1", null])
    row(`maxTtlMs ${maxTtlMs}`, { ...PUSH, maxTtlMs }, "invalid-shape", "/maxTtlMs");
  for (const evidence of ["risk-assessment", "context-snapshot", "policy:x", "", "a\tb"])
    row(
      `evidence ${JSON.stringify(evidence)}`,
      { kind: "record", evidence },
      "invalid-shape",
      "/evidence",
    );
  for (const kind of ["check", "record"])
    row(
      `security-review as ${kind}`,
      { kind, evidence: "security-review" },
      "invalid-shape",
      "/evidence",
    );
  const optional = { kind: "review", evidence: "security-review", optional: true };
  row("an optional security-review", optional, "invalid-shape", "/evidence");
  for (const model of ["claude", "GPT", "Gemini", "llama", "mistral", "Opus", "sonnet", "haiku"]) {
    top(`title with ${model}`, { title: `Use ${model}-4 here` }, "invalid-shape", "/title");
    row(`text with ${model}`, { kind: "advice", text: `ask ${model}.` }, "invalid-shape", "/text");
    row(
      `evidence with ${model}`,
      { kind: "review", evidence: `${model}_says` },
      "invalid-shape",
      "/evidence",
    );
  }
  row(
    "a model as capability",
    { kind: "approval", by: { capability: "opus" } },
    "invalid-shape",
    "/by/capability",
  );
  row("a model as action", { ...PUSH, action: "opus.run" }, "invalid-shape", "/action");
  row("a check twice", CHECK, "invalid-shape", "");
  row("a check as review", { kind: "review", evidence: "test-run" }, "invalid-shape", "");
  const review = { kind: "review", evidence: "a" };
  const late = [review, { kind: "check", evidence: "a" }];
  top("a review as check", { practices: late }, "invalid-shape", "/practices/1");
  const topics = ["one", "alternatives"].map((v) => ({
    kind: "choice",
    topic: "design",
    value: v,
  }));
  top("a topic twice", { practices: topics }, "invalid-shape", "/practices/1");
  const texts = ["advice", "constraint"].map((kind) => ({ kind, text: "Same." }));
  top("a text twice", { practices: texts }, "invalid-shape", "/practices/1");
  return out;
}

/** A seeded source of numbers from 0 to n - 1 (mulberry32). */
export function seeded(seed: number): (n: number) => number {
  let a = seed;
  return (n) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

/** A random valid profile for `bug-fix` from few names, so that profiles often ask for the same. */
export function randomProfile(id: string, pick: (n: number) => number): Profile {
  const one = <T>(list: readonly T[]): T => list[pick(list.length)]!;
  const maybe = (o: Record<string, unknown>) => (pick(2) === 0 ? o : {});
  const from = () => maybe({ from: one(LEVELS) });
  const optional = () => maybe({ optional: pick(3) > 0 });
  const issuer = () => one(["human", { capability: "a" }, { capability: "b" }]);
  const pool = [
    () => ({ kind: "acceptance", ...optional() }),
    () => ({ kind: "grounding", ...optional() }),
    () => ({ kind: "check", evidence: "test-run", ...from(), ...optional() }),
    () => ({ kind: one(["check", "check", "review"]), evidence: "x", ...from(), ...optional() }),
    () => ({ kind: "review", evidence: "code-review", ...from(), ...optional() }),
    () => ({ kind: "review", evidence: "security-review", ...from() }),
    () => ({ kind: "record", evidence: "notes", ...from(), ...optional() }),
    () => ({ kind: "approval", by: issuer(), ...from(), ...optional() }),
    () => ({
      kind: "action",
      action: "git.push",
      issuer: issuer(),
      use: one(["once", "attempt"]),
      maxTtlMs: 1000 * (1 + pick(3)),
    }),
    () => {
      const topic = one(["behaviour", "design"]);
      return { kind: "choice", topic, value: TOPICS[topic]![pick(4) === 0 ? 1 : 0]! };
    },
    () => ({ kind: "constraint", text: "Same." }),
    () => ({ kind: "advice", text: one(["Same.", "Other."]) }),
  ];
  const practices = pool.filter(() => pick(5) < 3).map((make) => make());
  // the only text that two rows of one profile may not share
  const seen = practices.filter((p, i) => p.kind !== "advice" || i === practices.length - 1);
  const texts = seen.some((p) => p.kind === "constraint")
    ? seen.filter((p) => !(p.kind === "advice" && "text" in p && p.text === "Same."))
    : seen;
  return {
    id,
    version: 1 + pick(3),
    title: "Random",
    applies: { classes: ["bug-fix"], ...maybe({ from: one(LEVELS) }) } as Profile["applies"],
    practices: (texts.length ? texts : [{ kind: "acceptance" }]) as Practice[],
  };
}
