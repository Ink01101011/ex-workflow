// Where a free text (the repository, a brief, something handed off) points below the workspace root
// (spec 33.6). The one place that reads such texts; a doubtful one counts as pointing there.
import { keyOf } from "./workspace-paths.ts";

/** Longer than any path; a text above this is refused, so that comparing stays cheap. */
export const MAX_TEXT = 4096;

/** How the parts of a text are read; the systems and URLs differ, so each reading counts. */
const MANNERS = ["exact", "trimmed", "url"] as const;

/**
 * Folders of an absolute or relative text, with `//`, `.` and `..` worked out; `..` stops at the top.
 * `trimmed`: dots and spaces at the end of a name do not count, as on Windows. `url`: `..` takes back
 * an empty part too, so `t//..` is `t`.
 */
function parts(text: string, manner: (typeof MANNERS)[number] = "exact"): string[] {
  const out: string[] = [];
  for (const raw of text.split("/")) {
    const dots = /^\s*\.\.?\s*$/.test(raw) ? raw.trim() : undefined;
    const part = manner === "trimmed" ? (dots ?? raw.replace(/[. ]+$/, "")) : raw;
    if (part === "..") out.pop();
    else if ((part !== "" || manner === "url") && part !== ".") out.push(part);
  }
  return manner === "url" ? out.filter((p) => p !== "") : out;
}

const decoded = (text: string): string =>
  text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run.replace(/%[0-7][0-9a-f]/gi, (x) => String.fromCharCode(parseInt(x.slice(1), 16)));
    }
  });

/** Most texts: nothing in them can be read in two ways. */
const PLAIN = /^\/?(?:[A-Za-z0-9._+@=,-]*[A-Za-z0-9_+@=,-](?:\/|$))+$/;

/** The text as written, as a URL reads it, and with percent codes resolved, also double ones. */
function readings(text: string): string[] {
  const out = new Set([text, text.replace(/[\t\r\n]/g, "")]);
  // each loop also visits what it adds, so a code within a code is resolved to its end
  for (const t of out) out.add(t.replace(/[?#].*$/s, ""));
  for (const t of out) out.add(decoded(t));
  // a backslash parts folders on Windows and is a letter elsewhere
  for (const t of out) out.add(t.replaceAll("\\", "/"));
  return [...new Set([...out].flatMap((t) => [keyOf(t), keyOf(t.trim())]))];
}

const DRIVE = /^[A-Z]:(?=\/)/;
/** `~`, `~name`, `$NAME`, `${NAME}` or `%NAME%` at the start: a folder only the host knows. */
const VARIABLE = /^(?:~[\w.-]*|\$\w+|\$\{\w+\}|%\w+%)(?=\/|$)/;

/** The folders of a checked absolute path, without its drive, as they are compared. */
export const foldersOf = (path: string): string[] => parts(keyOf(path).replace(DRIVE, ""));

const after = (path: readonly string[], root: readonly string[]): string[] | undefined =>
  root.every((p, i) => p === path[i]) ? path.slice(root.length) : undefined;

/**
 * Every place below `root` that `text` may name, as folders below it. An absolute path counts
 * wherever it starts in the text (`file://host/...`, `see /...`). A relative one is read from `bases`,
 * from the root and from each folder above it.
 */
export function placesBelow(
  text: string,
  root: readonly string[],
  bases: ReadonlyArray<readonly string[]> = [],
): string[][] {
  const out: string[][] = [];
  const add = (path: readonly string[], from: readonly string[]) => {
    const rest = after(path, from);
    if (rest) out.push(rest);
    // a URL is worked out before its percent codes are resolved
    if (!path.some((p) => p.includes("%"))) return;
    const resolved = after(parts(keyOf(decoded(path.join("/")))), from);
    if (resolved) out.push(resolved);
  };
  const plain = PLAIN.test(text);
  const all = plain ? [keyOf(text)] : readings(text);
  const mayHold = all.some((reading) => reading.includes(root.at(-1)!));
  for (const reading of all)
    for (const manner of plain ? (["exact"] as const) : MANNERS) {
      if (mayHold)
        for (let i = reading.indexOf("/"); i >= 0; i = reading.indexOf("/", i + 1))
          if (reading[i - 1] !== "/") add(parts(reading.slice(i), manner), root);
      // `file:t` and `C:t` are relative too
      for (const local of new Set([reading, reading.replace(/^(?:FILE|[A-Z]):/, "")])) {
        if (local.startsWith("/")) continue;
        const path = local.replace(VARIABLE, "");
        const own = parts(path, manner);
        for (let i = 0; i <= root.length; i++) add(own, root.slice(i));
        if (path === local)
          for (const base of bases) add(parts([...base, path].join("/"), manner), root);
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

/** The folders on the way to a place, as entries may spell them: a name may be followed by other text. */
export function* onTheWay(place: readonly string[]): Generator<string> {
  let dir = "";
  for (const part of place) {
    const name = /^[A-Z0-9._+@=,-]*/.exec(part)![0];
    for (const spelled of new Set([part, name, name.replace(/[.,]+$/, "")]))
      if (spelled !== "") yield `${dir}/${spelled}`;
    dir += `/${part}`;
  }
}
