// Path claims of the rule module `claims` (spec 33.4): when two units want the same files. Text only:
// nothing here looks at a disk.

/**
 * One spelling per path: `./src//a/` and `src\a` are `src/a`, `src/x/../a` too. A path is cut before
 * its first wildcard or `{...}`, so `src/*.ts` and `src/{a,b}.ts` claim `src`. A part with `[...]` stays:
 * it may be a name. The whole repository is the empty text.
 */
export function claimedPath(raw: string): string {
  const text = raw.trim().replaceAll("\\", "/");
  const out: string[] = [];
  for (const part of text.split("/")) {
    if (/[*?{]|[@+!]\(/.test(part)) break;
    if (part === "" || part === ".") continue;
    if (part === ".." && out.length > 0 && out.at(-1) !== "..") out.pop();
    else out.push(part);
  }
  if (text.startsWith("/")) return `/${out.filter((p) => p !== "..").join("/")}`;
  // a folder above the repository holds all of it
  return out.every((p) => p === "..") ? "" : out.join("/");
}

/** May two parts be the same name? `[id]` is a folder of that name and also a pattern for `i` and `d`. */
function samePart(a: string, b: string): boolean {
  if (a === b) return true;
  const set = /\[([^\]]+)\]/g;
  const [inA, inB] = [a.search(set) >= 0, b.search(set) >= 0];
  if (inA === inB) return inA;
  const [pattern, name] = inA ? [a, b] : [b, a];
  try {
    const source = pattern
      .split(set)
      .map((s, i) =>
        i % 2
          ? `[${s.replace(/^!/, "^").replaceAll("[", "\\[")}]`
          : s.replace(/[.+^$()|[\]{}]/g, "\\$&"),
      );
    return new RegExp(`^${source.join("")}$`).test(name);
  } catch {
    return true;
  }
}

/** Is `inner` the path `outer`, or inside it? Both from `claimedPath`. */
function covers(outer: string, inner: string): boolean {
  if (outer === "") return !inner.startsWith("/");
  if (outer === "/") return inner.startsWith("/");
  if (inner === outer || inner.startsWith(`${outer}/`)) return true;
  if (!outer.includes("[") && !inner.includes("[")) return false;
  const [o, i] = [outer.split("/"), inner.split("/")];
  return o.length <= i.length && o.every((part, at) => samePart(part, i[at]!));
}

/** The first pair of paths that name the same file or folder, or one inside the other. */
export function firstClash(
  mine: readonly string[],
  theirs: readonly string[],
): { mine: string; theirs: string } | undefined {
  for (const a of mine)
    for (const b of theirs) if (covers(a, b) || covers(b, a)) return { mine: a, theirs: b };
  return undefined;
}

/** A claimed path as a message shows it. */
export const shown = (path: string): string => (path === "" ? "the whole repository" : `"${path}"`);
