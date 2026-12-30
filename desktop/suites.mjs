import {link,mkdtemp,rename,rm,rmdir} from 'node:fs/promises'
import path from 'node:path'
import {projectRoot,reportFile} from '../tracker/project.mjs'

export function suiteFor(filename) {
  if (typeof filename!=='string') return ''
  const base = filename.split(/[/\\]/).at(-1)
  return /^(?:test_.+|.+_test)\.py$/.test(base) ? 'unittest' : ''
}

// No discovery walks or generated code from user text. Load exactly the
// checked bytes as a module, so an ordinary unittest.main() guard stays off.
// Record a single outcome for each method, including failing subtests, without
// retaining assertion strings, traceback data, stdout or subtest arguments.
const unittest = `import os, sys, types, unittest, xml.etree.ElementTree as ET
entry, output = sys.argv[1:]
sys.argv[:] = [entry]
sys.path.insert(0, os.path.dirname(entry))
name = os.path.splitext(os.path.basename(entry))[0]
module = types.ModuleType(name)
module.__file__ = entry
sys.modules[name] = module
exec(compile(sys.stdin.buffer.read(), entry, "exec"), module.__dict__)

suite = unittest.TestSuite()
seen = set()
for cls in list(vars(module).values()):
    if (isinstance(cls, type) and cls.__module__ == name
            and issubclass(cls, unittest.TestCase) and cls not in seen):
        seen.add(cls)
        suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(cls))
if not 0 < suite.countTestCases() <= 1000:
    sys.exit(2)

class Result(unittest.TestResult):
    def __init__(self):
        super().__init__()
        self.rows = {}
    def mark(self, test, level):
        key = id(test)
        if key not in self.rows or self.rows[key][1] < level:
            self.rows[key] = (test, level)
    def addSuccess(self, test): self.mark(test, 0)
    def addSkip(self, test, reason): self.mark(getattr(test, "test_case", test), 1)
    def addExpectedFailure(self, test, err): self.mark(test, 1)
    def addUnexpectedSuccess(self, test): self.mark(test, 2)
    def addFailure(self, test, err): self.mark(test, 2)
    def addError(self, test, err): self.mark(test, 3)
    def addSubTest(self, test, subtest, err):
        if err is not None:
            self.mark(test, 2 if issubclass(err[0], test.failureException) else 3)

result = Result()
suite.run(result)
if not 0 < len(result.rows) <= 1000:
    sys.exit(2)
root = ET.Element("testsuite", name=name, tests=str(len(result.rows)))
tags = ("", "skipped", "failure", "error")
counts = [0, 0, 0, 0]
names = {}
prefix = "验收要求："
for test, level in result.rows.values():
    method = getattr(test, "_testMethodName", None)
    doc = getattr(getattr(type(test), method, None), "__doc__", None) if method else None
    first = doc.splitlines()[0].strip() if isinstance(doc, str) and doc else ""
    title = first[len(prefix):].strip() if first.startswith(prefix) else ""
    # Never suffix duplicate explicit requirements: the matching engine must
    # see the ambiguity and withhold automatic association.
    if not title:
        base = type(test).__qualname__ + "." + method if method else "测试准备或清理"
        names[base] = names.get(base, 0) + 1
        title = base if names[base] == 1 else base + " (" + str(names[base]) + ")"
    case = ET.SubElement(root, "testcase", name=title)
    counts[level] += 1
    if level:
        ET.SubElement(case, tags[level])
for i, key in enumerate(("skipped", "failures", "errors"), 1):
    root.set(key, str(counts[i]))
data = ET.tostring(root, encoding="utf-8", xml_declaration=True)
if len(data) > 2097152:
    sys.exit(2)
with os.fdopen(os.open(output, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb") as dest:
    dest.write(data)
sys.exit(1 if counts[2] or counts[3] else 0)
`

async function stamp(project,name) {
  try {
    const report = await reportFile(project,name)
    return report.hash+':'+report.mtimeMs
  } catch (err) {
    if (err.code==='ENOENT') return null
    throw err
  }
}

// Keep the report private until the run has completed. Recheck the destination
// before replacing it, and never overwrite a newly arrived report.
export async function runUnittest({root,reportPath},entry,bytes,launch) {
  const project = await projectRoot(root)
  const previous = await stamp(project,reportPath)
  const target = path.join(project.root,reportPath)
  const temp = await mkdtemp(path.join(path.dirname(target),'.intent-review-'))
  const stage = await projectRoot(temp)
  const output = path.join(temp,'report.xml')
  try {
    const code = await launch({args:['-I','-B','-X','utf8','-c',unittest,entry,output],input:bytes})
    if (code!==0 && code!==1) return code
    if (!await stamp(stage,'report.xml')) return code || 2
    if (await stamp(project,reportPath)!==previous) throw Error()
    if (previous===null) await link(output,target)
    else await rename(output,target)
    return code
  } finally {
    if ((await projectRoot(temp)).worktree===stage.worktree) {
      await rm(output,{force:true})
      await rmdir(temp)
    }
  }
}
