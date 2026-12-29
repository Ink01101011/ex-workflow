/** Reads the `stream-json` lines of one run. */

export type Event = Record<string, unknown>;

export interface Stream {
  init: Event | null;
  results: Event[];
  usedTool: boolean;
  /** Lines that are not a JSON object. */
  badLines: number;
}

export const isObject = (v: unknown): v is Event =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const usesTool = (event: Event): boolean => {
  const message = event["message"];
  if (!isObject(message) || !Array.isArray(message["content"])) return false;
  return message["content"].some((c) => isObject(c) && c["type"] === "tool_use");
};

export function readStream(stdout: string): Stream {
  const stream: Stream = { init: null, results: [], usedTool: false, badLines: 0 };
  for (const line of stdout.split("\n")) {
    if (line.trim() === "") continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      event = null;
    }
    if (!isObject(event)) {
      stream.badLines++;
      continue;
    }
    if (event["type"] === "system" && event["subtype"] === "init") stream.init ??= event;
    else if (event["type"] === "result") stream.results.push(event);
    else if (event["type"] === "assistant" && usesTool(event)) stream.usedTool = true;
  }
  return stream;
}
