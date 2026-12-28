// Compares mapping.json with both sides (#66): the names in src/ and test/, and the names in the model.
// It reads names, not behaviour. Used by scripts/check-formal.mjs and by test/adlc-formal.test.ts.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const FORMAL = "docs/adlc/formal";
const LEFT_OUT = "left out: ";

const readFrom = (root) => (file) => readFileSync(path.join(root, file), "utf8");

/** The top-level declaration `name` of a source file; an import is none. */
function declarationIn(source, name) {
  for (const s of source.statements) {
    if (ts.isVariableStatement(s)) {
      const found = s.declarationList.declarations.find((d) => d.name.getText(source) === name);
      if (found) return found;
    } else if (!ts.isImportDeclaration(s) && s.name?.text === name) return s;
  }
  return undefined;
}

const membersOf = (d) => d.members ?? d.type?.members ?? [];

/** The strings of a union type, through the types of the same file. */
function namesOfUnion(source, type) {
  if (ts.isUnionTypeNode(type)) return type.types.flatMap((t) => namesOfUnion(source, t));
  if (ts.isLiteralTypeNode(type) && ts.isStringLiteral(type.literal)) return [type.literal.text];
  if (ts.isTypeReferenceNode(type)) {
    const next = declarationIn(source, type.typeName.getText(source));
    if (next?.type) return namesOfUnion(source, next.type);
  }
  return [`? ${type.getText(source)}`];
}

/** Both lists hold the same names, or each difference is a problem. */
function differences(what, mapped, real) {
  return [
    ...real.filter((n) => !mapped.includes(n)).map((n) => `${what} "${n}" is not in the mapping`),
    ...mapped.filter((n) => !real.includes(n)).map((n) => `${what} "${n}" is gone`),
  ];
}

const all = (text, re) => [...text.matchAll(re)].map((m) => m[1]);

/** What the model names. */
function namesOfModel(tla) {
  const part = (from, to) => tla.split(from)[1]?.split(to)[0] ?? "";
  const fields = (of, text) => all(text, /(\w+)\s*\|->/g).map((f) => `${of}.${f}`);
  return {
    actions: [...new Set(all(part("\nNext ==", "\n\n"), /\b([A-Z]\w+)\(/g))],
    variables: [
      ...fields("item", part("item = [i \\in Items |-> [", "]]")),
      ...fields("att", part("\nNoAttempt ==", "]")),
      ...fields("host", part("\nNoHost ==", "]")),
      ...all(part("\nVARIABLES", "\nvars"), /^\s+(\w+)/gm).filter(
        (v) => !["item", "att", "host"].includes(v),
      ),
    ],
    rules: all(part("\nRules ==", "}"), /"([\w-]+)"/g),
  };
}

/**
 * What makes a property true by its own guard: a definition of the protocol that a safety property uses, or
 * a guard that reads the notes of the model.
 */
function circlesIn(tla) {
  const text = tla.replace(/\\\*.*$/gm, "").replace(/"[^"]*"/g, '""');
  const [protocol, rest = ""] = text.split("(* Safety.");
  const safety = rest.split("(* Liveness")[0];
  const defined = all(protocol, /^([A-Z]\w*)(?:\([^)]*\))? ==/gm).filter((n) => n !== "Attempts");
  const forms = ["Outcomes", "Statuses", "Grants"];
  const used = defined.filter((n) => !forms.includes(n) && new RegExp(`\\b${n}\\b`).test(safety));
  // `watch'` and what builds its next value may name it. Only these parts of a line are left out, so
  // a guard beside one of them is seen; a value of more than one line is not one of them.
  const read = protocol.split("\n").filter((line) =>
    /\b(?:watch|Use)\b/.test(
      line
        .replace(/\bwatch' = .*?(?= \/\\ |$)/g, "")
        .replace(/\bUNCHANGED (?:<<[^>]*>>|watch\b)/g, "")
        .replace(/^vars == <<[^>]*>>$|^ {2}watch *$|^Use\(a, grant\) == .*$/, "")
        .replace("/\\ watch = [a \\in Attempts |-> NotSeen]", ""),
    ),
  );
  return [
    ...used.map((n) => `a safety property uses "${n}" of the protocol`),
    ...read.map((line) => `a guard may read the notes: ${line.trim()}`),
  ];
}

/** What a configuration may say. Every other section could make a run look at less than it seems to. */
const SECTIONS =
  "SPECIFICATION SYMMETRY CHECK_DEADLOCK CONSTANTS CONSTRAINT INVARIANTS PROPERTIES".split(" ");

/** The sections of a TLC configuration, by their first word; comments are left out. */
function sectionsOf(cfg) {
  const words = cfg
    .replace(/\\\*.*$/gm, "")
    .split(/\s+/)
    .filter(Boolean);
  const sections = {};
  let at = "";
  for (const word of words) {
    if (/^[A-Z][A-Z_]+$/.test(word)) at = word;
    else (sections[at] ??= []).push(word);
  }
  return sections;
}

const CONSTANT = /(\w+)\s*=\s*(\{[^{}]*\}|\w+)/g;
const constantsIn = (cfg) => (sectionsOf(cfg).CONSTANTS ?? []).join(" ");

/** The constants of a configuration, but for None, which stands for itself. */
export function boundsOf(cfg) {
  const found = [...constantsIn(cfg).matchAll(CONSTANT)].map(([, name, value]) => [name, value]);
  return Object.fromEntries(found.filter(([name]) => name !== "None"));
}

/** What stands in a configuration that nobody would see in its result. `more`: sections that are expected. */
export function strangeIn(cfg, more = []) {
  const known = [...SECTIONS, ...more];
  const sections = Object.keys(sectionsOf(cfg)).filter((name) => !known.includes(name));
  const rest = constantsIn(cfg).replace(CONSTANT, "").trim();
  return [
    ...(rest ? [`"${rest}" is no constant with a value`] : []),
    ...sections.map((name) => `the section "${name}" is not known here`),
    ...(cfg.includes("<-") ? ["a definition is replaced with <-"] : []),
    ...(cfg.includes("(*") ? ["a comment (* *) may hide a section"] : []),
  ];
}

/** The invariants and properties that a configuration checks. */
export function propertiesOf(cfg) {
  const { INVARIANTS = [], PROPERTIES = [] } = sectionsOf(cfg);
  return [...INVARIANTS, ...PROPERTIES];
}

/** The state constraints of a configuration: what lies behind them is not looked at. */
export const constraintsOf = (cfg) => sectionsOf(cfg).CONSTRAINT ?? [];

/** Every difference between the mapping, the code, the tests and the model; none is `[]`. */
export function driftOf(root, read = readFrom(root)) {
  const mapping = JSON.parse(read(`${FORMAL}/mapping.json`));
  const { actions, variables, vocabulary, refusals, rules } = mapping;
  const problems = [];
  const parsed = new Map();
  const texts = new Map();
  const textOf = (file) => {
    if (!texts.has(file)) {
      let text = "";
      try {
        text = read(file);
      } catch {
        problems.push(`the file ${file} is gone`);
      }
      texts.set(file, text);
    }
    return texts.get(file);
  };
  const sourceOf = (file) => {
    if (!parsed.has(file))
      parsed.set(file, ts.createSourceFile(file, textOf(file), ts.ScriptTarget.Latest, true));
    return parsed.get(file);
  };
  const find = (ref) => {
    const [file, name] = ref.split("#");
    const [owner, member] = name.split(".");
    const source = sourceOf(file);
    const found = declarationIn(source, owner);
    const ok =
      found && (!member || membersOf(found).some((m) => m.name?.getText(source) === member));
    if (!ok) problems.push(`${ref} is gone`);
    return ok ? { source, found } : undefined;
  };
  const unionAt = (ref) => {
    const at = find(ref);
    return at?.found.type ? namesOfUnion(at.source, at.found.type) : [];
  };

  for (const { code } of [...Object.values(actions), ...Object.values(variables)])
    code.forEach(find);
  const known = eventsIn(root, textOf);
  for (const [action, { tests, events = [] }] of Object.entries(actions)) {
    if (!tests.length) problems.push(`the action "${action}" has no test`);
    for (const { file, title } of tests)
      if (!textOf(file).includes(title)) problems.push(`${file} has no test "${title}"`);
    for (const event of events)
      if (!known.has(event)) problems.push(`the event "${event}" is gone`);
  }

  const tla = read(`${FORMAL}/Lifecycle.tla`);
  for (const [type, { at, names }] of Object.entries(vocabulary)) {
    problems.push(...differences(type, Object.keys(names), unionAt(at)));
    for (const [name, inModel] of Object.entries(names))
      if (!inModel.startsWith(LEFT_OUT) && !tla.includes(`"${inModel}"`))
        problems.push(`${type} "${name}" stands for "${inModel}", which the model does not have`);
  }
  const codes = unionAt(refusals.at).concat(unionAt("src/common/adlc/types.ts#RejectionCode"));
  for (const [code, stands] of Object.entries(refusals.codes)) {
    if (!codes.includes(code)) problems.push(`refusal code "${code}" is gone`);
    for (const rule of stands)
      if (!Object.hasOwn(rules, rule)) problems.push(`"${code}" stands for no rule "${rule}"`);
  }

  const model = namesOfModel(tla);
  problems.push(
    ...differences("model action", Object.keys(actions), model.actions),
    ...differences("model variable", Object.keys(variables), model.variables),
    ...differences("model rule", Object.keys(rules), model.rules),
  );
  if (createHash("sha256").update(tla).digest("hex") !== mapping.model.sha256)
    problems.push(
      "Lifecycle.tla is not the model of the mapping: read what changed, then pin its sha256",
    );
  for (const [config, pinned] of Object.entries(mapping.configurations)) {
    const cfg = read(`${FORMAL}/${config}`);
    const { SPECIFICATION, SYMMETRY = [] } = sectionsOf(cfg);
    const said = { specification: SPECIFICATION, symmetry: SYMMETRY, bounds: boundsOf(cfg) };
    problems.push(
      ...differences(`${config}: property`, Object.keys(mapping[pinned.checks]), propertiesOf(cfg)),
      ...differences(`${config}: constraint`, pinned.constraints, constraintsOf(cfg)),
      ...strangeIn(cfg).map((what) => `${config}: ${what}`),
      ...Object.entries(said)
        .filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(pinned[key]))
        .map(
          ([key, value]) => `${config}: ${key} is ${JSON.stringify(value)}, which is not pinned`,
        ),
    );
  }
  problems.push(...circlesIn(tla));
  return [...new Set(problems)];
}

/** Every string with a dot in the sources, as the kinds of events are written. */
function eventsIn(root, textOf) {
  const files = ["core", "common", "interface", "integration"].flatMap((dir) =>
    readdirSync(path.join(root, "src", dir), { recursive: true })
      .map(String)
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
      .map((f) => `src/${dir}/${f.split(path.sep).join("/")}`),
  );
  return new Set(files.flatMap((f) => all(textOf(f), /"([a-z]+\.[a-z.-]+)"/g)));
}
