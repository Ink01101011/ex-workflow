"""Generated files must import only relative modules and must not reach outside (no open, eval, ...).

Arguments: the compiled package dir, and a dir holding only what the compiler's --emit-runtime writes.
The files named there are the compiler's own runtime and are not scanned.
"""

import ast
import pathlib
import sys

root, runtime = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
FORBIDDEN_CALLS = {"__import__", "eval", "exec", "open", "compile"}
bad = []
scanned = 0
for path in sorted(root.rglob("*.py")):
    if (runtime / path.relative_to(root)).is_file():
        continue
    scanned += 1
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        where = f"{path.relative_to(root)}:{getattr(node, 'lineno', 0)}"
        if isinstance(node, ast.Import):
            bad += [f"{where} import {a.name}" for a in node.names]
        elif isinstance(node, ast.ImportFrom) and node.level == 0:
            bad.append(f"{where} from {node.module} import ...")
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in FORBIDDEN_CALLS:
            bad.append(f"{where} call {node.func.id}")

print(f"import scan: {scanned} files, {len(bad)} violation(s)")
for line in bad:
    print(line, file=sys.stderr)
sys.exit(1 if bad or scanned == 0 else 0)
