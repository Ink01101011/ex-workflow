// One call of a patched module. It gets the arguments and never the expected value.
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const { module, fn, args } = JSON.parse(process.argv[2]);
const loaded = await import(pathToFileURL(resolve(module)).href);
const value = await loaded[fn](...args);
process.stdout.write(`\nRESULT ${JSON.stringify({ value })}\n`);
