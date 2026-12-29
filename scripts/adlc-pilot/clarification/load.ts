import { readdirSync, readFileSync } from "node:fs";
import type { Case } from "./case.ts";

/** The committed cases, by id. `check-cases.ts` holds them to their rules. */
export function loadCases(folder = new URL("cases/", import.meta.url)): Case[] {
  return readdirSync(folder)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => JSON.parse(readFileSync(new URL(name, folder), "utf8")) as Case);
}
