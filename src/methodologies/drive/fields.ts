// Field checks for the hand-written records of `drive` (spec 33.3). A check returns nothing for a
// good value, or the rest of a sentence that starts with the field's path: ` must be a text` or, for
// a value inside it, `[2].kind must be one of ...`.
export type FieldCheck = (value: unknown) => string | undefined;
export type FieldChecks = Readonly<Record<string, FieldCheck>>;
/** One check per key of `T`: a typed field without a check does not compile. */
export type ChecksOf<T> = { readonly [K in keyof T]-?: FieldCheck };

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Checks a closed record: known keys only, every `required` key present. */
export function recordCheck(checks: FieldChecks, required: readonly string[] = []): FieldCheck {
  return (value) => {
    if (!isRecord(value)) return " must be an object";
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(checks, key))
        return ` has the unknown key ${JSON.stringify(key)}; known keys: ${Object.keys(checks).join(", ") || "(none)"}`;
      const problem = checks[key]!(value[key]);
      if (problem !== undefined) return `.${key}${problem}`;
    }
    const missing = required.find((key) => !Object.hasOwn(value, key));
    return missing === undefined ? undefined : `.${missing} is required`;
  };
}

/** Checks every value of a map, whatever its keys. */
export function mapCheck(check: FieldCheck): FieldCheck {
  return (value) => {
    if (!isRecord(value)) return " must be an object";
    for (const key of Object.keys(value)) {
      const problem = check(value[key]);
      if (problem !== undefined) return `[${JSON.stringify(key)}]${problem}`;
    }
    return undefined;
  };
}

export function listCheck(check: FieldCheck): FieldCheck {
  return (value) => {
    if (!Array.isArray(value)) return " must be a list";
    for (let i = 0; i < value.length; i++) {
      const problem = check(value[i]);
      if (problem !== undefined) return `[${i}]${problem}`;
    }
    return undefined;
  };
}

const text: FieldCheck = (v) =>
  typeof v === "string" && v.trim() !== "" ? undefined : " must be a text that is not empty";

/** The checks of single values. */
export const is = {
  text,
  texts: listCheck(text),
  flag: ((v) => (typeof v === "boolean" ? undefined : " must be true or false")) as FieldCheck,
  /** A whole number of at least 1. */
  count: ((v) =>
    Number.isSafeInteger(v) && (v as number) >= 1
      ? undefined
      : " must be a whole number of at least 1") as FieldCheck,
  /** A whole number of at least 0. */
  whole: ((v) =>
    Number.isSafeInteger(v) && (v as number) >= 0
      ? undefined
      : " must be a whole number of at least 0") as FieldCheck,
  /** A finite number above 0. */
  amount: ((v) =>
    typeof v === "number" && Number.isFinite(v) && v > 0
      ? undefined
      : " must be a number above 0") as FieldCheck,
  number: ((v) =>
    typeof v === "number" && Number.isFinite(v) ? undefined : " must be a number") as FieldCheck,
  date: ((v) =>
    typeof v === "string" && !Number.isNaN(Date.parse(v))
      ? undefined
      : " must be an ISO 8601 date") as FieldCheck,
  oneOf:
    (...values: readonly string[]): FieldCheck =>
    (v) =>
      typeof v === "string" && values.includes(v)
        ? undefined
        : ` must be one of: ${values.join(", ")}`,
};
