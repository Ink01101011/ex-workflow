"""Python side of run.mjs: load the cases, call the compiled runner, write what JSON.stringify would.

Generic on purpose: it knows no check kind and no domain word. Arguments:
package parent dir, runner module, cases file, schema module, schema name, output file.
Prints the schema fingerprint.
"""

import decimal
import hashlib
import importlib
import inspect
import json
import math
import re
import sys

parent, runner_name, cases_path, schema_module, schema_name, output = sys.argv[1:]
sys.path.insert(0, parent)

runtime = importlib.import_module(runner_name.split(".")[0] + "._crabpot_runtime")
UNDEFINED = runtime._JS_UNDEFINED
run_case = importlib.import_module(runner_name).run_case


def number(x):
    """A number as JS writes it."""
    if isinstance(x, int) and abs(x) <= 2**53:
        return str(x)
    x = float(x)
    if not math.isfinite(x):
        return "null"
    if x == 0:
        return "0"
    t = decimal.Decimal(repr(abs(x))).as_tuple()
    digits = "".join(map(str, t.digits)).rstrip("0")
    point = len(t.digits) + t.exponent
    k = len(digits)
    if k <= point <= 21:
        out = digits + "0" * (point - k)
    elif 0 < point <= 21:
        out = digits[:point] + "." + digits[point:]
    elif -6 < point <= 0:
        out = "0." + "0" * -point + digits
    else:
        mantissa = digits[0] + ("." + digits[1:] if k > 1 else "")
        out = f"{mantissa}e{point - 1:+d}"
    return "-" + out if x < 0 else out


def string(s):
    s = s.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "surrogatepass")
    text = json.dumps(s, ensure_ascii=False)
    return re.sub("[\ud800-\udfff]", lambda m: f"\\u{ord(m.group()):04x}", text)


def is_index(key):
    return re.fullmatch("0|[1-9][0-9]*", key) is not None and int(key) < 2**32 - 1


def stringify(v):
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return number(v)
    if isinstance(v, str):
        return string(v)
    if isinstance(v, (list, tuple)):
        return "[" + ",".join("null" if x is UNDEFINED else stringify(x) for x in v) + "]"
    if isinstance(v, dict):
        # JS puts index-like keys first, in number order
        keys = sorted((k for k in v if is_index(k)), key=int) + [k for k in v if not is_index(k)]
        return "{" + ",".join(string(k) + ":" + stringify(v[k]) for k in keys if v[k] is not UNDEFINED) + "}"
    raise TypeError(f"cannot write {type(v).__name__}")


def run(case, base):
    """A runner may be async: compiled code then gives a promise, and `result()` waits for it."""
    answer = run_case(case) if base is None else run_case(case, base)
    return answer.result() if inspect.isawaitable(answer) else answer


with open(cases_path, encoding="utf-8") as f:
    document = json.load(f)

rows = []
for case in document["cases"]:
    try:
        rows.append(stringify(run(case, document.get("base"))))
    except Exception as e:  # a row that says why, so run.mjs can report every failing case
        row = {"name": case.get("name"), "check": case.get("check"), "error": f"{type(e).__name__}: {e}"}
        rows.append(stringify({k: x for k, x in row.items() if x is not None}))

with open(output, "w", encoding="utf-8", newline="") as f:
    f.write("".join(r + "\n" for r in rows))

schema = getattr(importlib.import_module(schema_module), schema_name)
print(hashlib.sha256(stringify(schema).encode("utf-8")).hexdigest())
