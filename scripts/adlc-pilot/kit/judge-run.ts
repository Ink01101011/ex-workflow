import { isObject, type Stream } from "./read-stream.ts";

export interface Judgement {
  output: string | null;
  reportedModel: string | null;
  clientVersion: string | null;
  /** Empty exactly when the run is valid. */
  reasons: string[];
}

const text = (v: unknown): string | null => (typeof v === "string" ? v : null);
const isEmptyList = (v: unknown): boolean => Array.isArray(v) && v.length === 0;

/** Says whether a run is what was asked for. A limit that cannot be seen to hold did not hold. */
export function judgeRun(stream: Stream, failure: string | null, model: string): Judgement {
  const { init, results, usedTool, badLines } = stream;
  const result = results.at(-1);
  const reportedModel = text(init?.["model"]);
  const reasons: string[] = [];
  if (failure) reasons.push(failure);
  if (badLines > 0) reasons.push(`${badLines} line(s) of output are not JSON objects`);
  if (!init) reasons.push("no init event: tools and model cannot be checked");
  else {
    if (!isEmptyList(init["tools"])) reasons.push("the run was not without tools");
    if (!isEmptyList(init["mcp_servers"])) reasons.push("the run was not without MCP servers");
    if (reportedModel !== model)
      reasons.push(`the run reports model ${reportedModel ?? "none"}, not ${model}`);
  }
  if (usedTool) reasons.push("the model called a tool");
  if (results.length !== 1) reasons.push(`${results.length} result events instead of one`);
  let output: string | null = null;
  if (isObject(result)) {
    if (result["subtype"] !== "success" || result["is_error"] !== false)
      reasons.push("the result is an error");
    output = text(result["result"]);
    if (output === null) reasons.push("the result has no text");
  }
  return { output, reportedModel, clientVersion: text(init?.["claude_code_version"]), reasons };
}
