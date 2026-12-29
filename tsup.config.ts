import { rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { defineConfig, type Options } from "tsup";

const shared: Options = {
  format: ["esm", "cjs"],
  dts: true,
  sourcemap: true,
  treeshake: true,
  target: "node18",
  platform: "node",
  external: ["ex-flow", "exsorted"],
  outExtension({ format }) {
    return { js: format === "esm" ? ".mjs" : ".cjs" };
  },
};

const main: Options = {
  ...shared,
  entry: {
    index: "src/index.ts",
    types: "src/core/types.ts",
    "scrum/index": "src/methodologies/scrum/index.ts",
    "kanban/index": "src/methodologies/kanban/index.ts",
    "waterfall/index": "src/methodologies/waterfall/index.ts",
    "investigation/index": "src/methodologies/investigation/index.ts",
    "experimentation/index": "src/methodologies/experimentation/index.ts",
    "drive/index": "src/methodologies/drive/index.ts",
    "drive-import/index": "src/methodologies/drive/import.ts",
    "schema/index": "src/schema/index.ts",
    "registry/index": "src/registry.ts",
    "policies/index": "src/policies/index.ts",
    "adapters/index": "src/adapters/index.ts",
    "cli/index": "src/cli/index.ts",
    "cli/bin": "src/cli/bin.ts",
  },
  splitting: true,
};

// ex-workflow/integrated and ex-workflow/profiles are built apart from the others, together: in one build
// with the others they would split the shared chunks again, and every existing entry would grow. What the
// two share is in a chunk of their own. They take `WorkflowError` from the root entry, so that
// `instanceof` holds between them and the methodology that the host passes in.
// Their maps name file and line for a stack trace and carry no copy of the source, which is most of a map.
const apart: Options = {
  ...shared,
  entry: {
    "integrated/index": "src/integration/index.ts",
    "profiles/index": "src/profiles/index.ts",
  },
  splitting: true,
  esbuildOptions(options) {
    options.sourcesContent = false;
  },
  esbuildPlugins: [
    {
      name: "error-class-from-root",
      setup(build) {
        build.onResolve({ filter: /^ex-workflow$/ }, (args) => ({
          path: args.path,
          external: true,
        }));
        build.onLoad({ filter: /[\\/]core[\\/]errors\.ts$/ }, async (args) => {
          const source = await readFile(args.path, "utf8");
          const contents = source.replace(
            /^export class WorkflowError [\s\S]*?^}\r?$/m,
            'import { WorkflowError } from "ex-workflow";\nexport { WorkflowError };',
          );
          if (contents === source) throw new Error("class WorkflowError is not where it was");
          return { contents, loader: "ts" };
        });
      },
    },
  ],
};

// scripts/size.mjs gives its own entry and wants one build; `tsup` and `tsup --minify` give none.
// The folder is cleared here: `clean` of one build deletes the types that the other has written.
export default defineConfig((cli) => {
  if (cli.entry) return main;
  rmSync("dist", { recursive: true, force: true });
  return [main, apart];
});
