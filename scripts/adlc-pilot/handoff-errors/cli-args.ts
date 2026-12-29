import { parseArgs } from "node:util";
import { claudeCommand } from "../kit/index.ts";
import type { DriveOptions, Summary } from "./paid-calls.ts";

export interface Pilot {
  plan: () => unknown;
  run: (options: DriveOptions) => Promise<Summary>;
  report: (store: string) => Promise<unknown>;
}

const USAGE = `usage:
  run.ts plan
  run.ts run --model <full id> --store <folder> --max-calls <n>
             [--allow-stop <name>]... [--unknown-run-tokens <n>]
  run.ts report --store <folder>`;

/** The command line of a pilot. Exit code 2 is a wrong command line, 1 a stop or a refusal. */
export async function pilotCli(
  argv: readonly string[],
  pilot: Pilot,
  print: (text: string) => void = console.log,
): Promise<number> {
  const usage = (): number => {
    print(USAGE);
    return 2;
  };
  let args;
  try {
    args = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        model: { type: "string" },
        store: { type: "string" },
        "max-calls": { type: "string" },
        "allow-stop": { type: "string", multiple: true },
        "unknown-run-tokens": { type: "string" },
      },
    });
  } catch {
    return usage();
  }
  const { values, positionals } = args;
  const show = (value: unknown): void => print(JSON.stringify(value, null, 2));
  const [command, ...rest] = positionals;
  if (rest.length > 0) return usage();
  if (command === "plan") {
    show(pilot.plan());
    return 0;
  }
  const { model, store } = values;
  if (command === "report" && store !== undefined) {
    try {
      show(await pilot.report(store));
    } catch (e) {
      print(`refused: ${(e as Error).message}`);
      return 1;
    }
    return 0;
  }
  const maxCalls = values["max-calls"];
  if (command !== "run" || model === undefined || store === undefined || maxCalls === undefined)
    return usage();
  const charge = values["unknown-run-tokens"];
  const summary = await pilot.run({
    store,
    model,
    maxCalls: Number(maxCalls),
    command: () => claudeCommand(model),
    allow: values["allow-stop"] ?? [],
    ...(charge === undefined ? {} : { unknownRunTokens: Number(charge) }),
  });
  show(summary);
  return summary.ended === "finished" || summary.ended === "max-calls" ? 0 : 1;
}
