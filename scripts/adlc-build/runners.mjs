// Makes the case runners load the installed package. They import source files; here each such import becomes
// the same function of a public entry of the package. A function that no entry exports cannot be reached:
// a stand-in records its name and throws.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, posix } from "node:path";
import { Refusal } from "./refusal.mjs";
import { entrySources } from "./source.mjs";

/** Where a name is declared, whatever it is exported through: "<file>#<name>". */
function declarations(ts, tree, files) {
  const program = ts.createProgram(
    files.map((f) => join(tree, f)),
    {
      noEmit: true,
      allowImportingTsExtensions: true,
      module: 199,
      moduleResolution: 99,
      types: [],
    },
  );
  const checker = program.getTypeChecker();
  return (file) => {
    const module = checker.getSymbolAtLocation(program.getSourceFile(join(tree, file)));
    return (module ? checker.getExportsOfModule(module) : []).map((symbol) => {
      const real = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      const at = real.declarations?.[0]?.getSourceFile().fileName;
      return {
        name: symbol.name,
        home: `${at}#${real.name}`,
        value: !!(real.flags & ts.SymbolFlags.Value),
      };
    });
  };
}

/** The names that a JavaScript file imports from each specifier. */
function importsOf(ts, text) {
  const { statements } = ts.createSourceFile("x.js", text, ts.ScriptTarget.Latest);
  return statements.filter(ts.isImportDeclaration).map((st) => {
    const named = st.importClause?.namedBindings;
    if (st.importClause?.name || !named || !ts.isNamedImports(named))
      throw new Refusal(
        "unknown-import",
        `only named imports are known: ${st.moduleSpecifier.text}`,
      );
    return {
      from: st.moduleSpecifier.text,
      names: named.elements.map((e) => (e.propertyName ?? e.name).text),
    };
  });
}

/** Writes the runners as JavaScript below `out`, with a file of public functions for each source file. */
export function writeRunners(tree, out, runners, entries = entrySources(tree)) {
  const ts = createRequire(import.meta.url)("typescript");
  const support = new Set(runners);
  const asked = new Map();
  const put = (file, text) => {
    const path = join(out, file.replace(/\.ts$/, ".js"));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  for (const file of support) {
    const { outputText } = ts.transpileModule(readFileSync(join(tree, file), "utf8"), {
      compilerOptions: { target: 9, module: 99, rewriteRelativeImportExtensions: true },
    });
    put(file, outputText);
    for (const { from, names } of importsOf(ts, outputText)) {
      const path = posix.join(dirname(file), from).replace(/\.js$/, ".ts");
      if (path.startsWith("test/")) support.add(path);
      else asked.set(path, new Set([...(asked.get(path) ?? []), ...names]));
    }
  }

  const exportsOf = declarations(ts, tree, [...Object.values(entries), ...asked.keys()]);
  const open = new Map();
  for (const [built, source] of Object.entries(entries)) {
    if (built === "cli/bin") continue; // a program, not an entry
    const spec = built === "index" ? "ex-workflow" : `ex-workflow/${built.replace(/\/index$/, "")}`;
    for (const { name, home, value } of exportsOf(source))
      if (value && !open.has(home)) open.set(home, { spec, name });
  }
  for (const [path, names] of asked) {
    const known = new Map(exportsOf(path).map((e) => [e.name, e.home]));
    const lines = [...names].map((name) => {
      const at = open.get(known.get(name));
      const label = JSON.stringify(`${path}#${name}`);
      return at
        ? `export { ${at.name} as ${name} } from "${at.spec}";`
        : `export const ${name} = () => { globalThis.adlcNotPublic.add(${label}); throw new Error("not public: " + ${label}); };`;
    });
    put(path, `${lines.join("\n")}\n`);
  }
}
