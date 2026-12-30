"""Static Python contract discovery. Invoked with -I -B -S, no project imports."""
import ast
import collections
import hashlib
import json
import keyword
import math
import re
import sys

SAFE = re.compile(r"^[a-zA-Z_][a-zA-Z0-9_]*$")
HIDDEN = re.compile(r"(?:password|secret|authorization|bearer |access.token|api.key|sk-|ghp_|github_pat_|[密口]码|密钥|口令)", re.I)
LIMIT = 100
SKIP = (ValueError, TypeError, OverflowError, SyntaxError, RecursionError, UnicodeError, KeyError, IndexError, StopIteration)


def valid_name(value):
    return bool(SAFE.fullmatch(value)) and not keyword.iskeyword(value) and not value.startswith("__")


def scalar(node, variables=None):
    # Keep executable syntax out of the generated file. No eval, no imports.
    if isinstance(node, ast.Name) and variables and node.id in variables:
        return variables[node.id]
    if isinstance(node, ast.Constant):
        x = node.value
        if x is None or type(x) is bool:
            return x
        if type(x) is int and x.bit_length() <= 160:
            return x
        if type(x) is float and math.isfinite(x):
            return x
        if type(x) is str and len(x) <= 160 and not HIDDEN.search(x) and all(c.isprintable() for c in x):
            return x
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
        x = scalar(node.operand)
        if type(x) in (int, float):
            return -x if isinstance(node.op, ast.USub) else x
    if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Mult, ast.Pow)):
        a, b = scalar(node.left), scalar(node.right)
        if type(a) is int and type(b) is int and 0 <= b <= 100 and 0 <= a <= 10**40:
            result = a ** b if isinstance(node.op, ast.Pow) else a * b
            if result.bit_length() <= 160:
                return result
    raise ValueError()


def literal(node):
    if isinstance(node, (ast.List, ast.Tuple)) and len(node.elts) <= 20:
        return [scalar(x) for x in node.elts]
    return scalar(node)


def bind(call, params, defaults, variables=None):
    args = []
    for item in call.args:
        if isinstance(item, ast.Starred) and variables and isinstance(item.value, ast.Name):
            values = variables[item.value.id]
            if not isinstance(values, list):
                raise ValueError()
            args.extend(values)
        else:
            args.append(scalar(item, variables))
    if len(args) > len(params):
        raise ValueError()
    given = dict(zip(params, args))
    for kw in call.keywords:
        if kw.arg not in params or kw.arg in given:
            raise ValueError()
        given[kw.arg] = scalar(kw.value, variables)
    result = {**defaults, **given}
    return tuple(result[x] for x in params), given


def parameter_rows(fn):
    yield {}
    for d in fn.decorator_list:
        if not (isinstance(d, ast.Call) and isinstance(d.func, ast.Attribute) and d.func.attr == "parametrize"):
            continue
        try:
            names = scalar(d.args[0])
            if not isinstance(names, str):
                continue
            parts = [p.strip() for p in names.split(",")]
            if not isinstance(d.args[1], (ast.List, ast.Tuple)):
                continue
            for row in d.args[1].elts[:500]:
                try:
                    values = [row] if len(parts) == 1 else row.elts if isinstance(row, (ast.List, ast.Tuple)) else []
                    if len(values) == len(parts):
                        yield dict(zip(parts, map(literal, values)))
                except SKIP:
                    pass
        except SKIP:
            pass


def tests_index(tests, symbols):
    seen = collections.defaultdict(dict)
    budget = 30000
    for filename, tree in tests:
        for fn in ast.walk(tree):
            if not isinstance(fn, ast.FunctionDef) or not fn.name.startswith("test"):
                continue
            calls = []
            for a in ast.walk(fn):
                if not isinstance(a, ast.Assert):
                    continue
                for c in ast.walk(a.test):
                    if not isinstance(c, ast.Call):
                        continue
                    name = getattr(c.func, "attr", None) or getattr(c.func, "id", None)
                    if name in symbols:
                        calls.append((name, c))
            if not calls:
                continue
            for variables in parameter_rows(fn):
                for name, c in calls:
                    budget -= 1
                    if budget < 0:
                        return seen
                    try:
                        params, defaults = symbols[name]
                        args, _ = bind(c, params, defaults, variables)
                        seen[name][repr(args)] = filename + ":" + str(c.lineno)
                    except SKIP:
                        pass
    return seen


def invariants(doc, params, defaults):
    # A documented option taking precedence provides an independent oracle.
    # Never turn the production comparison or function output into an expectation.
    for raw in re.finditer(r"(?mi)^\s*(\w+)\s*(?:\([^()\n]{1,40}\))?\s*[:：]\s*([^\n]{1,280})", doc):
        gate, rule = raw.groups()
        if gate not in params or type(defaults.get(gate)) is not bool:
            continue
        pattern = (r"(?i)^(?:if|when)\s+['\x60]*(true|false)['\x60]*\s*,?\s*"
                   r"(?:(?:the\s+)?['\x60]*(\w+)['\x60]*(?:\s+(?:argument|parameter|option|flag))?\s+is\s+ignored\b"
                   r"|(?:ignore|ignores)\s+(?:the\s+)?['\x60]*(\w+))")
        if re.search(r"(?i)\b(?:except|unless|only if|sometimes|when using|depending on|but only)\b|除非|仅当|例外|有时", rule):
            continue
        m = re.match(pattern, rule.strip())
        zh = re.match(r"^(?:为|设为|如果为)?(真|假|True|False)(?:时)?[，, ]*忽略(?:参数)?\s*(\w+)", rule.strip())
        if not (m or zh):
            continue
        if m:
            active, ignored = m[1].lower() == "true", m[2] or m[3]
        else:
            active, ignored = zh[1] in ("真", "True"), zh[2]
        if ignored != gate and ignored in params and type(defaults.get(ignored)) is bool:
            yield gate, active, ignored, raw.start()


def discover(files):
    funcs, tests, symbols = [], [], {}
    duplicates = set()
    for item in files:
        filename = item['path']
        if not filename.endswith(".py"):
            continue
        try:
            tree = ast.parse(item['text'])
        except SKIP:
            continue
        base = filename.split("/")[-1]
        if base.startswith("test_") or base.endswith("_test.py") or "tests" in filename.split("/"):
            tests.append((filename, tree))
            continue
        parts = filename[:-3].split("/")
        if parts[0] == "src":
            parts = parts[1:]
        if parts and parts[-1] == "__init__":
            parts.pop()
        if not parts or not all(map(valid_name, parts)):
            continue
        for fn in tree.body:
            if not isinstance(fn, ast.FunctionDef) or fn.name.startswith("_") or not valid_name(fn.name):
                continue
            doc = ast.get_docstring(fn, clean=False)
            a = fn.args
            if not doc or len(doc) > 30000 or not a.args or a.posonlyargs or a.vararg or a.kwarg or a.kwonlyargs:
                continue
            params = [x.arg for x in a.args]
            if len(params) > 10 or not all(map(valid_name, params)):
                continue
            try:
                defaults = dict(zip(params[len(params)-len(a.defaults):], map(scalar, a.defaults)))
            except SKIP:
                continue
            if fn.name in symbols:
                duplicates.add(fn.name)
            symbols[fn.name] = (params, defaults)
            funcs.append((filename, ".".join(parts), fn, doc, params, defaults))
    index = tests_index(tests, {k:v for k,v in symbols.items() if k not in duplicates})
    candidates = []
    existing = {fn.name: filename+":"+str(fn.lineno) for filename, tree in tests
                for fn in tree.body if isinstance(fn, ast.FunctionDef) and fn.name.startswith("test_ir_")}
    seen = set()
    for filename, module, fn, doc, params, defaults in funcs:
        lines = doc.splitlines()
        first = fn.body[0].lineno
        for no, text in enumerate(lines[:-1]):
            if not text.strip().startswith(">>> ") or len(text)>480 or len(lines[no+1])>220:
                continue
            try:
                c = ast.parse(text.strip()[4:], mode="eval").body
                if not isinstance(c, ast.Call) or not isinstance(c.func, ast.Name) or c.func.id != fn.name:
                    continue
                args, given = bind(c, params, defaults)
                expected = scalar(ast.parse(lines[no+1].strip(), mode="eval").body)
            except SKIP:
                continue
            options = [(args, given, "文档示例", first+no)]
            for gate, flag, ignored, start in invariants(doc, params, defaults):
                if args[params.index(gate)] is not flag:
                    continue
                cur = list(args)
                pos = params.index(ignored)
                if type(cur[pos]) is not bool:
                    continue
                cur[pos] = not cur[pos]
                reason = f"{gate}={flag} 时忽略 {ignored}，切换该选项应保持原结果"
                options.append((tuple(cur), {**given, ignored:cur[pos]}, reason, first+doc[:start].count('\n')))
            for bound, supplied, reason, line in options:
                key = (module, fn.name, repr(bound))
                signature = (key, repr(expected))
                if signature in seen:
                    continue
                seen.add(signature)
                actual = fn.name+"("+", ".join(p+"="+ascii(supplied[p]) for p in params if p in supplied)+")"
                if len(actual)>500 or len(actual)+len(ascii(expected))>360:
                    continue
                name = 'test_ir_' + hashlib.sha256((repr(key)+repr(expected)).encode()).hexdigest()[:14]
                found = existing.get(name) or index[fn.name].get(repr(bound))
                candidates.append(dict(file=filename, line=line, exampleLine=first+no, symbol=fn.name,
                    test=name, module=module, title=actual+" 应返回 "+ascii(expected), reason=reason,
                    call=actual, expected=ascii(expected), evidence=found or "", relation=reason!="文档示例",
                    inputKey=hashlib.sha256(repr(key).encode()).hexdigest()))
    candidates.sort(key=lambda x:(not x["relation"], bool(x["evidence"]), x["file"], x["line"]))
    return candidates[:LIMIT]


if __name__ == "__main__":
    print(json.dumps(discover(json.load(sys.stdin)), ensure_ascii=True))
