// Random schedules against a small model of the recovery protocol of docs/adlc/specs/C3-spec.md,
// section 10. It holds no product code: it tests the protocol, before the code exists.
//   pnpm exec tsx scripts/model-adlc-recovery.ts [--seeds <from>-<to>] [--variant <name>|all]
// Exit 1 when the right protocol breaks an invariant, a broken variant breaks none, or a crash
// window, a fault or an order of orders.ts never happened.
import { ORDERS } from "./model-adlc-recovery/orders.ts";
import { runSeed } from "./model-adlc-recovery/schedule.ts";
import type { Outcome } from "./model-adlc-recovery/schedule.ts";
import { LATER, mustBreak, VARIANTS } from "./model-adlc-recovery/variants.ts";
import type { LaterName, VariantName } from "./model-adlc-recovery/variants.ts";
import { FAULTS, WINDOWS } from "./model-adlc-recovery/world.ts";

/** A variant that fewer seeds catch is not tested well enough. */
const ENOUGH = 5;
type Name = VariantName | LaterName;
const names = [...Object.keys(VARIANTS), ...Object.keys(LATER)] as Name[];

function printSchedule(seed: number, variant: Name | "right"): void {
  const trace: string[] = [];
  runSeed(seed, variant, { trace, ...(variant === "right" ? {} : { until: mustBreak(variant) }) });
  for (const line of trace) console.log(`    ${line}`);
}

function right(from: number, to: number): boolean {
  const counts = new Map<string, number>();
  const failed: Outcome[] = [];
  for (let seed = from; seed <= to; seed++) {
    const outcome = runSeed(seed, "right", { counts });
    if (outcome.broken.length > 0) failed.push(outcome);
  }
  console.log(`right protocol: ${to - from + 1 - failed.length} of ${to - from + 1} seeds hold`);
  const wanted = [
    ...WINDOWS.map((w) => `window: ${w}`),
    ...Object.keys(FAULTS).map((f) => `fault: ${f}`),
    ...ORDERS.map((o) => `order: ${o}`),
  ];
  const others = [...counts.keys()].filter((k) => !wanted.includes(k)).sort();
  for (const name of [...wanted, ...others]) console.log(`  ${name}: ${counts.get(name) ?? 0}`);
  const missing = wanted.filter((name) => !counts.has(name));
  if (missing.length > 0) console.log(`  NEVER HAPPENED: ${missing.join(", ")}`);
  if (failed[0]) {
    const shortest = failed.reduce((a, b) => (b.steps < a.steps ? b : a));
    const { seed, steps, broken: found } = failed[0];
    console.log(`  first: seed ${seed}, step ${steps}, ${found[0]!.invariant}: ${found[0]!.what}`);
    printSchedule(seed, "right");
    console.log(`  shortest: seed ${shortest.seed}, ${shortest.steps} steps`);
  }
  // a short range cannot meet every fault
  return failed.length === 0 && (missing.length === 0 || to - from < 1000);
}

function broken(variant: Name, from: number, to: number, schedule: boolean): boolean {
  const until = mustBreak(variant);
  const caught: Outcome[] = [];
  const by = new Map<string, number>();
  for (let seed = from; seed <= to; seed++) {
    const outcome = runSeed(seed, variant, { until });
    for (const i of new Set(outcome.broken.map((b) => b.invariant)))
      by.set(i, (by.get(i) ?? 0) + 1);
    if (outcome.broken.some((b) => until.includes(b.invariant))) caught.push(outcome);
  }
  const seen = [...by].map(([i, n]) => `${i} ${n}`).join(", ");
  const ok = caught.length >= Math.min(ENOUGH, to - from + 1);
  const first = caught[0];
  const shortest = caught.reduce((a, b) => (b.steps < a.steps ? b : a), caught[0]!);
  console.log(
    `${ok ? "caught" : "NOT CAUGHT"} ${variant}: must break ${until.join(" or ")}, ` +
      `${caught.length} seeds (${seen})` +
      (first ? `, first ${first.seed}, shortest ${shortest.seed} (${shortest.steps} steps)` : ""),
  );
  if (first && schedule) printSchedule(first.seed, variant);
  return ok;
}

function main(args: string[]): boolean {
  let from = 1;
  let to = 20_000;
  let variant = "";
  for (let i = 0; i < args.length; i += 2) {
    const value = args[i + 1] ?? "";
    const range = /^(\d+)(?:-(\d+))?$/.exec(value);
    if (args[i] === "--seeds" && range) {
      from = Number(range[1]);
      to = Number(range[2] ?? range[1]);
    } else if (args[i] === "--variant" && (value === "all" || names.some((n) => n === value)))
      variant = value;
    else
      throw new Error(`unknown argument ${args[i]} ${value}; variants: ${names.join(", ")}, all`);
  }
  if (variant === "") return right(from, to);
  if (variant !== "all") return broken(variant as Name, from, to, true);
  return names.map((name) => broken(name, from, to, false)).every(Boolean);
}

process.exitCode = main(process.argv.slice(2)) ? 0 : 1;
