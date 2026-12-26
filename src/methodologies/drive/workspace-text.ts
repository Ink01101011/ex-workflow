// Where a free text (the repository, a brief, something handed off) points below the workspace root
// (spec 33.6). The one place that reads such texts; a doubtful one counts as pointing there.
import { keyOf } from "./workspace-paths.ts";

/** Longer than any path; a text above this is refused, so that comparing stays cheap. */
export const MAX_TEXT = 4096;

/** How the parts of a text are read; the systems and URLs differ, so each manner counts. */
type Manner = "exact" | "trimmed" | "url";

/** The text without these characters at its end; a pattern would look at a long row again and again. */
function cutEnd(text: string, chars: string): string {
  let end = text.length;
  while (end > 0 && chars.includes(text[end - 1]!)) end--;
  return text.slice(0, end);
}

/**
 * A path read from its end: `names` holds the folders that no `..` takes back, the last one first, and
 * `up` counts the `..` that wait for a folder. What starts at any folder of a text is then the first
 * names of one list, so all the places in it cost one pass.
 */
interface Walk {
  names: string[];
  up: number;
}

const walk = (): Walk => ({ names: [], up: 0 });

/**
 * Puts one more part before the path. `trimmed`: dots and spaces at the end of a name do not count, as
 * on Windows. `url`: `..` takes back an empty part too, so `t//..` is `t`.
 */
function prepend(path: Walk, raw: string, manner: Manner): void {
  let part = raw;
  if (manner === "trimmed") {
    const bare = raw.trim();
    part = bare === "." || bare === ".." ? bare : cutEnd(raw, ". ");
  }
  if (part === "..") path.up++;
  else if (part === "." || (part === "" && manner !== "url")) return;
  else if (path.up > 0) path.up--;
  else if (part !== "") path.names.push(part);
}

/** Folders of an absolute or relative text, with `//`, `.` and `..` worked out; `..` stops at the top. */
function parts(text: string): string[] {
  const path = walk();
  for (const part of text.split("/").reverse()) prepend(path, part, "exact");
  return path.names.reverse();
}

const decoded = (text: string): string =>
  text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run.replace(/%[0-7][0-9a-f]/gi, (x) => String.fromCharCode(parseInt(x.slice(1), 16)));
    }
  });

/**
 * What a text says to the reader below: in a name with a code only what stands before it counts, and
 * whether the text starts with `%NAME%`.
 */
const gist = (text: string): string =>
  `${/^\s*(?:FILE:|[A-Z]:)?%\w+%(\s*)(?:[/\\]|$)/.exec(text)?.[1] ?? "-"}|${text.replace(/%[^/\\]*/g, "%")}`;

/** The text as written, as a URL reads it, and with percent codes resolved, also double ones. */
function readings(text: string): string[] {
  const out = new Set<string>();
  const starts = new Set([text, text.replace(/[\t\r\n]/g, "")]);
  for (const t of starts) starts.add(t.replace(/[?#].*$/s, ""));
  for (let t of starts) {
    let before: string | undefined;
    let now = gist(keyOf(t));
    // a code within a code is resolved to its end; a step that says nothing new is left out
    for (;;) {
      const next = decoded(t);
      const after = gist(keyOf(next));
      if (before !== now || now !== after) out.add(t);
      if (next === t) break;
      [before, now, t] = [now, after, next];
    }
  }
  // a backslash parts folders on Windows and is a letter elsewhere
  for (const t of out) out.add(t.replaceAll("\\", "/"));
  return [...new Set([...out].flatMap((t) => [keyOf(t), keyOf(t.trim())]))];
}

const DRIVE = /^[A-Z]:(?=\/)/;
/** `~`, `~name`, `$NAME`, `${NAME}` or `%NAME%` at the start: a folder only the host knows. */
const VARIABLE = /^(?:~[\w.-]*|\$\w+|\$\{\w+\}|%\w+%)(?=\/|$)/;

/** The folders of a checked absolute path, without its drive, as they are compared. */
export const foldersOf = (path: string): string[] => parts(keyOf(path).replace(DRIVE, ""));

/** A path as written, and with its percent codes resolved after it was worked out, as a URL is read. */
interface Place {
  path: Walk;
  coded: Walk;
  /** How many names of `coded` the first names of `path` make: one entry for each of them. */
  sizes: number[];
}

function grow({ path, coded, sizes }: Place, raw: string, manner: Manner): void {
  const size = path.names.length;
  prepend(path, raw, manner);
  if (path.names.length === size) return;
  const name = path.names[size]!;
  const inner = name.includes("%") ? keyOf(decoded(name)).split("/").reverse() : [name];
  for (const part of inner) prepend(coded, part, "exact");
  sizes.push(coded.names.length);
}

const copyOf = ({ path, coded, sizes }: Place): Place => ({
  path: { ...path, names: [...path.names] },
  coded: { ...coded, names: [...coded.names] },
  sizes: [...sizes],
});

/**
 * Every folder below `root`, at most `deepest` levels down, that `text` may name or point into, as
 * `/a/b`. An absolute path counts wherever it starts in the text (`file://host/...`, `see /...`). A
 * relative one is read from `bases`, from the root and from each folder above it.
 */
export function foldersBelow(
  text: string,
  root: readonly string[],
  bases: ReadonlyArray<readonly string[]>,
  deepest: number,
): Set<string> {
  const out = new Set<string>();
  /** Adds the folders on the way from `root`, without its first `above`, along the first `size` names. */
  const follow = ({ names }: Walk, size: number, above: number) => {
    let at = size;
    for (let i = above; i < root.length; i++) if (names[--at] !== root[i]) return;
    let dir = "";
    for (const end = Math.max(0, at - deepest); at > end; ) {
      const part = names[--at]!;
      out.add(`${dir}/${part}`);
      // a name may be followed by other text
      const name = /^[A-Z0-9._+@=,-]*/.exec(part)![0];
      out.add(`${dir}/${name}`).add(`${dir}/${cutEnd(name, ".,")}`);
      dir += `/${part}`;
    }
  };
  const look = ({ path, coded, sizes }: Place, size = sizes.length, above = 0) => {
    follow(path, size, above);
    follow(coded, sizes[size - 1] ?? 0, above);
  };
  for (const reading of readings(text)) {
    const [start, ...rest] = reading.split("/");
    rest.reverse();
    // most texts read the same in every manner
    const manners: Manner[] = ["exact"];
    if (/[.\s](?:\/|$)/.test(reading)) manners.push("trimmed");
    if (reading.includes("//")) manners.push("url");
    for (const manner of manners) {
      const place: Place = { path: walk(), coded: walk(), sizes: [] };
      for (const part of rest) grow(place, part, manner);
      for (let size = place.sizes.length; size > 0; size--) look(place, size);
      // `file:t` and `C:t` are relative too
      for (const local of new Set([start!, start!.replace(/^(?:FILE|[A-Z]):/, "")])) {
        if (local === "" && rest.length > 0) continue;
        const name = local.replace(VARIABLE, "");
        const own = copyOf(place);
        grow(own, name, manner);
        for (let above = 0; above <= root.length; above++) look(own, own.sizes.length, above);
        if (name === local)
          for (const base of bases) {
            const full = copyOf(own);
            for (const folder of [...base].reverse()) grow(full, folder, manner);
            look(full);
          }
      }
    }
  }
  return out;
}

/** The folders an absolute text or file URL names, wherever they are; nothing for another text. */
export function absoluteFolders(text: string): string[][] {
  return readings(text).flatMap((reading) => {
    const m = /^(?:FILE:\/\/[^/]*)?(?:FILE:)?\/?(?:[A-Z]:)?(\/.*)$/s.exec(reading);
    return m ? [parts(m[1]!)] : [];
  });
}
