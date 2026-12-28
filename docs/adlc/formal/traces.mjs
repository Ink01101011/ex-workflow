// A counterexample as a small text (#66): each step on one line, with what it chose and what it changed.
//   "Decide(a=1, grant=start, word=issued) => 1.start=issued"
// means that attempt 1 has the grant status `issued` after the step. `stepsOf` gives the whole state after
// each step back. Used by scripts/check-formal.mjs and by test/adlc-formal-traces.test.ts.
import { isDeepStrictEqual } from "node:util";

const ITEM = { status: "todo", stage: "work", subject: 0 };
const ATTEMPT = {
  state: "none",
  outcome: "none",
  start: "none",
  effect: "none",
  receipt: false,
  charges: 0,
  begun: 0,
  effects: 0,
  acked: false,
};

const pick = (from, shape) => Object.fromEntries(Object.keys(shape).map((k) => [k, from[k]]));

/** What the test compares after a step, by the name of an item or the number of an attempt. */
const viewOf = ({ item, att, host }) =>
  Object.fromEntries([
    ...Object.entries(item).map(([id, x]) => [id, pick(x, ITEM)]),
    ...att.map((x, k) => [String(k + 1), pick({ ...host[k], ...x }, ATTEMPT)]),
  ]);

const pairs = (values) =>
  Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join(", ");

const changes = (before, after) =>
  Object.fromEntries(
    Object.entries(after).flatMap(([of, fields]) =>
      Object.entries(fields)
        .filter(([key, value]) => before[of][key] !== value)
        .map(([key, value]) => [`${of}.${key}`, value]),
    ),
  );

const valueOf = (text) => (/^(?:\d+|true|false)$/.test(text) ? JSON.parse(text) : text);
const readPairs = (text) =>
  text.split(", ").flatMap((pair) => {
    const [key, value] = pair.split("=");
    return value === undefined ? [] : [[key, valueOf(value)]];
  });

/** The choices of a step that TLC does not name; the state after it tells them. */
const CHOICES = {
  Decide: ({ a, grant }, { att }) => ({ word: att[a - 1][grant] }),
  HostEnd: ({ a }, { host }) => ({ ...host[a - 1].receipt }),
  AnswerRetry: (_given, { att }) => ({ word: att.findLast((x) => x.answer !== "none").answer }),
};

/** Each step of a fixture with its choices and the whole state after it; an attempt not made yet is left out. */
export function stepsOf({ items, attempts, steps }) {
  let now = Object.fromEntries([
    ...items.map((id) => [id, { ...ITEM }]),
    ...Array.from({ length: attempts }, (_, k) => [String(k + 1), { ...ATTEMPT }]),
  ]);
  return steps.map((line) => {
    const [, action, given, changed = ""] = /^(\w+)\((.*?)\)(?: => (.+))?$/.exec(line) ?? [];
    if (!action) throw new Error(`this is no step: ${line}`);
    now = structuredClone(now);
    for (const [path, value] of readPairs(changed)) {
      const [of, key] = path.split(".");
      if (now[of]?.[key] === undefined) throw new Error(`there is no ${path}: ${line}`);
      now[of][key] = value;
    }
    const made = Object.entries(now).filter(
      ([of, { state }]) => !items.includes(of) && state !== "none",
    );
    return {
      action,
      with: Object.fromEntries(readPairs(given)),
      after: {
        items: Object.fromEntries(items.map((id) => [id, now[id]])),
        attempts: made.map(([, x]) => x),
      },
    };
  });
}

/** The fixture of a trace that TLC wrote as JSON. `step`: the last one of this name is `at`. */
export function fixtureOf(name, step, models, trace) {
  const { action: found } = trace.counterexample;
  const first = found[0][0][1];
  const views = [viewOf(first), ...found.map(([, , [, after]]) => viewOf(after))];
  const steps = found.map(([, { name: action, context }, [, after]], k) => {
    const given = { ...context, ...CHOICES[action]?.(context, after) };
    const changed = pairs(changes(views[k], views[k + 1]));
    return `${action}(${pairs(given)})${changed && ` => ${changed}`}`;
  });
  const at = found.findLastIndex(([, { name: action }]) => action === step) + 1;
  if (!at) throw new Error(`the counterexample of ${name} has no step ${step}`);
  const fixture = {
    name,
    at,
    models,
    items: Object.keys(first.item),
    attempts: first.att.length,
    steps,
  };
  const { items, attempts } = stepsOf(fixture).at(-1).after;
  const built = { ...items, ...Object.fromEntries(attempts.map((x, k) => [String(k + 1), x])) };
  const whole = Object.entries(views.at(-1)).filter(([, { state }]) => state !== "none");
  if (!isDeepStrictEqual(built, Object.fromEntries(whole)))
    throw new Error(`the steps of ${name} do not give its last state back`);
  return fixture;
}

const rows = (list) => list.map((x) => `    ${x}`).join(",\n");

/** As the formatter of the repository leaves it, with one step on each line. */
export function textOf({ name, at, models, items, attempts, steps }) {
  const hashes = Object.entries(models).map(([file, hash]) => `"${file}": "${hash}"`);
  const ids = items.map((id) => JSON.stringify(id)).join(", ");
  return `{
  "name": "${name}",
  "at": ${at},
  "models": {\n${rows(hashes)}\n  },
  "items": [${ids}],
  "attempts": ${attempts},
  "steps": [\n${rows(steps.map((x) => JSON.stringify(x)))}\n  ]
}
`;
}
