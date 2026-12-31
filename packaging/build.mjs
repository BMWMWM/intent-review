import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  accessSync, closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, readdirSync, readSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { macIcon, trayIcon, winExecutable, checkWinExecutable } from './branding.mjs';

const root = dirname(import.meta.dirname);
const dist = join(root, 'dist');
const cache = join(root, '.cache', 'packaging');
const electron = join(root, 'node_modules/electron');
const macDist = join(electron, 'dist');
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const { version, devDependencies } = json(join(root, 'package.json'));
const runtime = devDependencies.electron;
const products = {
  code: { title: '编程验收助手', files: ['code/index.html', 'code/app.js', 'code/engine.mjs', 'code/style.css',
    'code/source-analysis.mjs','code/java-examples.mjs','code/insights-view.mjs',
    'desktop/presence.cjs','desktop/trust.mjs','desktop/reviewer.mjs','desktop/review-context.mjs','desktop/automatic.mjs','desktop/java-coverage.mjs','desktop/path-policy.mjs','desktop/mutation.mjs','desktop/mutation-audit.mjs','desktop/isolated-audit.mjs','desktop/isolated-cases.mjs','desktop/isolated-jvm.mjs','desktop/intent.mjs','desktop/demand.mjs','desktop/semantic-evidence.mjs','desktop/decision-source.mjs','desktop/nullable-flow.mjs','desktop/business-rules.mjs','desktop/default-values.mjs','desktop/obligations.mjs','desktop/evidence-methods.mjs','desktop/collaboration.mjs','desktop/insight.mjs','desktop/doc-examples.py','desktop/framework.mjs','desktop/framework-reports.mjs',
    'shared/SAXES-LICENSE','node_modules/saxes/package.json','node_modules/saxes/saxes.js',
    'node_modules/xmlchars/package.json','node_modules/xmlchars/LICENSE','node_modules/xmlchars/xmlchars.js',
    'node_modules/xmlchars/xml/1.0/ed4.js','node_modules/xmlchars/xml/1.0/ed5.js','node_modules/xmlchars/xml/1.1/ed2.js','node_modules/xmlchars/xmlns/1.0/ed3.js',
    'desktop/detect.cjs','desktop/connections.mjs','tracker/integration.mjs',
    'desktop/runtime.mjs','desktop/suites.mjs','desktop/generator.mjs','code/contracts.mjs','code/cases.mjs',
    'desktop/test-runner.mjs','desktop/process-tree.mjs','desktop/archive.cjs','code/requirements.mjs','code/verification.mjs',
    ...['index', 'project', 'cli', 'setup', 'bridge'].map(name => 'tracker/' + name + '.mjs')] },
  text: { title: '改稿校对助手', files: ['text/index.html', 'text/text.css', 'text/app.mjs', 'text/engine.mjs'] },
};
const common = ['desktop/main.cjs', 'desktop/preload.cjs', 'desktop/model.cjs',
  'shared/icons.js', 'shared/shell.js', 'shared/shell.css', 'shared/LUCIDE-LICENSE'];
const notices = ['LICENSE', 'LICENSES.chromium.html'];

const { values: options } = parseArgs({ options: {
  verify: { type: 'boolean' }, icons: { type: 'boolean' },
  product: { type: 'string' }, platform: { type: 'string' },
} });
assert(!options.platform || ['mac', 'win'].includes(options.platform), '请选择 mac 或 win');
assert(!options.product || Object.hasOwn(products, options.product), '请选择 code 或 text');
const targets = options.product ? [options.product] : Object.keys(products);
if (options.icons) {
  for (const key of targets) console.log(trayIcon(key, true));
  process.exit(0);
}
assert.equal(json(join(electron, 'package.json')).version, runtime, '请先安装锁定版本的 Electron');
mkdirSync(cache, { recursive: true });
const work = mkdtempSync(join(cache, 'build-'));
const run = (tool, ...args) => execFileSync(tool, args, {
  encoding: 'utf8', env: { ...process.env, TMPDIR: work, COPYFILE_DISABLE: '1' },
}).trim();
const sign = path => run('codesign', '--force', '--sign', '-', '--timestamp=none', path);
function sha256(file) {
  const hash = createHash('sha256');
  const bytes = Buffer.allocUnsafe(64 * 1024);
  const fd = openSync(file, 'r');
  try {
    let n;
    while ((n = readSync(fd, bytes)) > 0) hash.update(bytes.subarray(0, n));
    return hash.digest('hex');
  } finally {
    closeSync(fd);
  }
}

function selectionHelper() {
  const helper = join(work, 'selection-helper');
  if (!existsSync(helper)) {
    run('swiftc', '-O', '-target', 'arm64-apple-macos13.0', '-module-cache-path', join(cache, 'swift-modules'),
      join(root, 'desktop/selection.swift'), '-o', helper);
    sign(helper);
  }
  return helper;
}

function writeApp(folder, key, platform) {
  const product = products[key];
  const metadata = {
    name: 'intent-review-' + key, productName: product.title, version,
    type: 'module', main: 'desktop/main.cjs', intentProduct: key,
  };
  const source = [...common, ...product.files];
  if (platform === 'win') source.push('desktop/windows-selection.ps1');
  for (const file of source) {
    const path = join(root, file);
    assert.ok(lstatSync(path).isFile(), '缺少常规运行文件 ' + file);
    mkdirSync(dirname(join(folder, file)), { recursive: true });
    copyFileSync(path, join(folder, file));
  }
  copyFileSync(trayIcon(key), join(folder, 'desktop/tray.png'));
  if (platform === 'mac') copyFileSync(selectionHelper(), join(folder, 'desktop/selection-helper'));
  writeFileSync(join(folder, 'package.json'), JSON.stringify(metadata, null, 2) + '\n');
}

function checkApp(actual, key, platform) {
  const expected = join(work, 'expected-' + platform + '-' + key);
  writeApp(expected, key, platform);
  const files = dir => readdirSync(dir, { recursive: true })
    .filter(file => !lstatSync(join(dir, file)).isDirectory()).sort();
  const manifest = files(expected);
  const contents = files(actual);
  if (platform === 'mac') {
    const helper = join(actual, 'desktop/selection-helper');
    accessSync(helper, constants.X_OK);
    assert.equal(run('lipo', '-archs', helper), 'arm64');
    run('codesign', '--verify', '--strict', helper);
  }
  assert.deepEqual(contents, manifest);
  for (const file of manifest) {
    assert.ok(lstatSync(join(actual, file)).isFile());
    assert.equal(sha256(join(actual, file)), sha256(join(expected, file)), file + ' 与当前源码不一致');
  }
}

const plist = app => join(app, 'Contents/Info.plist');
const readPlist = app => JSON.parse(run('plutil', '-convert', 'json', '-o', '-', plist(app)));
function labelBundle(app, name, id) {
  const info = readPlist(app);
  const macos = join(app, 'Contents/MacOS');
  renameSync(join(macos, info.CFBundleExecutable ?? info.CFBundleName), join(macos, name));
  Object.assign(info, {
    CFBundleDisplayName: name, CFBundleExecutable: name, CFBundleName: name,
    CFBundleIdentifier: id, CFBundleShortVersionString: version, CFBundleVersion: version,
  });
  delete info.ElectronAsarIntegrity; // Upstream hashes belong to default_app.asar.
  if (!info.LSUIElement) {
    info.LSApplicationCategoryType = id.endsWith('.code')
      ? 'public.app-category.developer-tools' : 'public.app-category.productivity';
    for (const key of Object.keys(info)) if (key.endsWith('UsageDescription')) delete info[key];
  }
  writeFileSync(plist(app), JSON.stringify(info));
  run('plutil', '-convert', 'xml1', plist(app));
}

function buildMac(app, key) {
  assert.equal(readFileSync(join(macDist, 'version'), 'utf8').trim(), runtime);
  const { title } = products[key];
  const id = 'local.intentreview.' + key;
  const resources = join(app, 'Contents/Resources');
  run('ditto', '--norsrc', '--noextattr', join(macDist, 'Electron.app'), app);
  labelBundle(app, title, id);
  rmSync(join(resources, 'default_app.asar'));
  for (const name of notices) copyFileSync(join(macDist, name), join(resources, name));
  macIcon(key, join(resources, 'electron.icns'), work);
  const appRoot = join(resources, 'app');
  writeApp(appRoot, key, 'mac');
  const frameworks = join(app, 'Contents/Frameworks');
  for (const suffix of ['', ' (GPU)', ' (Plugin)', ' (Renderer)']) {
    const name = title + ' Helper' + suffix;
    const bundle = join(frameworks, name + '.app');
    renameSync(join(frameworks, 'Electron Helper' + suffix + '.app'), bundle);
    labelBundle(bundle, name, id + '.helper' + suffix.replace(/ \((.*)\)/, '.$1').toLowerCase());
    sign(bundle);
  }
  run('codesign', '--force', '--deep', '--sign', '-', '--timestamp=none', app);
}

function checkMac(app, key) {
  const info = readPlist(app);
  const { title } = products[key];
  assert.equal(info.CFBundleIdentifier, 'local.intentreview.' + key);
  assert.equal(info.CFBundleExecutable, title);
  assert.equal(info.CFBundleDisplayName, title);
  assert.equal(info.CFBundleShortVersionString, version);
  assert.equal(run('lipo', '-archs', join(app, 'Contents/MacOS', title)), 'arm64');
  run('codesign', '--verify', '--deep', '--strict', app);
  const resources = join(app, 'Contents/Resources');
  for (const name of notices) assert.equal(sha256(join(resources, name)), sha256(join(macDist, name)), name);
  assert.ok(!existsSync(join(resources, 'default_app.asar')));
  assert.ok(readFileSync(join(resources, info.CFBundleIconFile)).toString('ascii', 0, 4) === 'icns');
  checkApp(join(resources, 'app'), key, 'mac');
}

// Use the binary checksums supplied by the pinned Electron npm package.
function winRuntime() {
  const name = 'electron-v' + runtime + '-win32-x64.zip';
  const archive = join(cache, name);
  const hash = json(join(electron, 'checksums.json'))[name];
  assert.match(hash, /^[0-9a-f]{64}$/);
  if (!existsSync(archive)) {
    assert.ok(!options.verify, '缺少本机 Windows 运行包缓存，请先执行打包');
    const candidate = join(work, name);
    run('curl', '--fail', '--silent', '--show-error', '--location', '--retry', '3',
      '--connect-timeout', '15', '--max-time', '480', '--output', candidate,
      'https://github.com/electron/electron/releases/download/v' + runtime + '/' + name);
    assert.equal(sha256(candidate), hash);
    renameSync(candidate, archive);
  }
  assert.equal(sha256(archive), hash, 'Electron 归档校验失败 ' + name);
  return archive;
}

function windowsPackage(zip, key, archive) {
  const { title } = products[key];
  const app = join(work, title);
  const exe = join(app, title + '.exe');
  const script = join(import.meta.dirname, 'archive.py');
  if (!options.verify) {
    run('unzip', '-q', archive, '-d', app);
    rmSync(join(app, 'resources/default_app.asar'));
    const source = join(app, 'electron.exe');
    winExecutable(source, exe, key, title, version);
    rmSync(source);
    writeApp(join(app, 'resources/app'), key, 'win');
    run('python3', script, 'zip', app, zip);
  }
  const extracted = join(work, 'extracted', title);
  run('python3', script, 'verify', extracted, zip, archive);
  checkWinExecutable(join(extracted, title + '.exe'), key, title, version);
  checkApp(join(extracted, 'resources/app'), key, 'win');
}

// Changes in another editor during a build must not produce a mix of source revisions.
function sourceHashes() {
  const files = ['package.json', ...common, ...targets.flatMap(key => [
    ...products[key].files, 'packaging/icons/' + key + '.svg', 'packaging/icons/' + key + '.png',
  ])];
  if (options.platform !== 'win') files.push('desktop/selection.swift');
  if (options.platform !== 'mac') files.push('desktop/windows-selection.ps1');
  return files.map(file => file + ' ' + sha256(join(root, file)));
}

try {
  const before = sourceHashes();
  const output = options.verify ? dist : work;
  const built = [];
  if (options.platform !== 'win') {
    for (const key of targets) {
      const app = join(output, products[key].title + '.app');
      if (!options.verify) buildMac(app, key);
      checkMac(app, key);
      built.push(app);
      console.log('签名与文件校验通过', basename(app));
    }
  }
  if (options.platform !== 'mac') {
    const archive = winRuntime();
    for (const key of targets) {
      const zip = join(output, products[key].title + '-Windows-x64.zip');
      windowsPackage(zip, key, archive);
      built.push(zip);
      console.log('结构、版本、图标与文件校验通过', basename(zip), sha256(zip));
    }
  }
  assert.deepEqual(sourceHashes(), before, '打包期间源码已变动，请重新构建');
  if (!options.verify) {
    mkdirSync(dist, { recursive: true });
    for (const source of built) {
      const dest = join(dist, basename(source));
      if (existsSync(dest)) renameSync(dest, join(work, 'previous-' + basename(source)));
      renameSync(source, dest);
      console.log('已生成', dest);
    }
  }
} finally {
  rmSync(work, { force: true, recursive: true });
}
