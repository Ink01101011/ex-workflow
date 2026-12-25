// Path rules of the `workspace` module (spec 33.6). Paths are texts here: nothing is resolved, so
// what a text cannot show (links, mounts, use by a process) is the host's to check.
import type { FieldCheck } from "./fields.ts";

// one spelling per path: below the root only these characters, and no dot at the end of a segment
const SEGMENT = /^[A-Za-z0-9._+@=,][A-Za-z0-9._+@=,-]*$/;
const PROTECTED = new Set([".git", ".workflow"]);

/** Segments after the leading `/` or `C:/`; nothing when the text is not absolute. */
function segments(path: string): string[] | undefined {
  const m = /^(?:[A-Za-z]:)?\/(.*)$/s.exec(path);
  return m ? m[1]!.split("/") : undefined;
}

/** An absolute path with `/` between its parts and nothing that has to be resolved. */
export const absolutePath: FieldCheck = (v) => {
  if (typeof v !== "string" || v.trim() === "") return " must be a text that is not empty";
  const parts = segments(v);
  if (!parts) return ` must be an absolute path with "/", got ${JSON.stringify(v)}`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(v))
    return ` must not hold "\\" or a control character, got ${JSON.stringify(v)}`;
  if (parts.some((p) => p === "" || /[. ]$/.test(p)))
    return ` must not hold an empty part, "." or "..", or a part that ends in a dot or a space, got ${JSON.stringify(v)}`;
  return undefined;
};

/** The root of a job: absolute, and never a top folder of the disk. */
export const rootPath: FieldCheck = (v) =>
  absolutePath(v) ??
  (segments(v as string)!.length < 2
    ? ` must lie at least two folders deep, got ${JSON.stringify(v)}`
    : undefined);

/** Why `path` may not be a workspace below `root`; both have passed their field checks. */
export function outsideRoot(path: string, root: string): string | undefined {
  if (!path.startsWith(`${root}/`)) return `is not below the workspace root "${root}"`;
  const parts = path.slice(root.length + 1).split("/");
  const odd = parts.find((p) => !SEGMENT.test(p));
  if (odd !== undefined)
    return `has the part ${JSON.stringify(odd)}; use letters, digits and . _ + @ = , - below the root`;
  const own = parts.find((p) => PROTECTED.has(p.toLowerCase()));
  return own === undefined ? undefined : `goes into "${own}"`;
}

/** The path as it is compared: some file systems do not tell upper from lower case. */
export const keyOf = (path: string): string => path.toLowerCase();

/** The folders above a compared path, nearest first. */
export function* above(key: string): Generator<string> {
  for (let i = key.lastIndexOf("/"); i > 0; i = key.lastIndexOf("/", i - 1)) yield key.slice(0, i);
}

/** Is `path` the folder `dir` or inside it? */
export const within = (path: string, dir: string): boolean =>
  `${keyOf(path)}/`.startsWith(`${keyOf(dir)}/`);
