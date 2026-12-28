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

// ex-workflow/integrated and ex-workflow/profiles are each built alone: in one build with the others
// they would split the shared chunks again, and every existing entry would grow. They take
// `WorkflowError` from the root entry, so that `instanceof` holds between them and the methodology that
// the host passes in.
const alone = (entry: Record<string, string>): Options => ({
  ...shared,
  entry,
  splitting: false,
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
});

// scripts/size.mjs gives its own entry and wants one build; `tsup` and `tsup --minify` give none.
// The folder is cleared here: `clean` of one build deletes the types that the other has written.
export default defineConfig((cli) => {
  if (cli.entry) return main;
  rmSync("dist", { recursive: true, force: true });
  return [
    main,
    alone({ "integrated/index": "src/integration/index.ts" }),
    alone({ "profiles/index": "src/profiles/index.ts" }),
  ];
});
