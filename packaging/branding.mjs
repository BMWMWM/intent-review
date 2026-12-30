// Build-time only. Neither the rasterizer nor the Windows resource editor ships in the apps.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import { Data, Format, NtExecutable, NtExecutableResource, Resource } from 'resedit';

const icons = join(import.meta.dirname, 'icons');

function bitmap(product, width) {
  const svg = readFileSync(join(icons, product + '.svg'));
  return new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render().asPng();
}

export function trayIcon(product, regenerate) {
  const path = join(icons, product + '.png');
  const png = bitmap(product, 256);
  if (regenerate) writeFileSync(path, png);
  assert.ok(png.equals(readFileSync(path)), '图标源文件已更新，请执行 node packaging/build.mjs --icons');
  return path;
}

export function macIcon(product, output, temp) {
  const folder = join(temp, product + '.iconset');
  mkdirSync(folder);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const file = 'icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png';
      writeFileSync(join(folder, file), bitmap(product, size * scale));
    }
  }
  execFileSync('iconutil', ['-c', 'icns', '-o', output, folder]);
}

function windowsIcons(product) {
  return [16, 24, 32, 48, 64, 128, 256].map(size =>
    Data.RawIconItem.from(bitmap(product, size), size, size, 32));
}

export function winExecutable(source, output, product, title, version) {
  // Resource changes require a new signature. Local builds are unsigned.
  const executable = NtExecutable.from(readFileSync(source), { ignoreCert: true });
  const resources = NtExecutableResource.from(executable);
  const { entries } = resources;
  const [group] = Resource.IconGroupEntry.fromEntries(entries);
  Resource.IconGroupEntry.replaceIconsForResource(entries, group.id, group.lang, windowsIcons(product));
  const [info] = Resource.VersionInfo.fromEntries(entries);
  info.setFileVersion(version, 1033);
  info.setProductVersion(version, 1033);
  const locale = { lang: 1033, codepage: 1200 };
  info.removeStringValue(locale, 'CompanyName');
  info.removeStringValue(locale, 'SquirrelAwareVersion');
  info.setStringValues(locale, {
    FileDescription: title, ProductName: title,
    InternalName: title + '.exe', OriginalFilename: title + '.exe',
  });
  info.outputToResourceEntries(entries);
  resources.outputResource(executable);
  writeFileSync(output, new Uint8Array(executable.generate()));
}

// Read the PE header and resource section only. Parsing the full Electron executable
// again would temporarily hold two extra copies of the 240 MiB runtime in memory.
function readWindowsResources(path) {
  const fd = openSync(path, 'r');
  function read(offset, size) {
    const data = new ArrayBuffer(size);
    assert.equal(readSync(fd, new Uint8Array(data), 0, size, offset), size);
    return data;
  }
  try {
    const header = read(0, 4096);
    const dos = Format.getImageDosHeader(header);
    const nt = Format.getImageNtHeadersByDosHeader(header, dos);
    assert.ok(dos.isValid() && nt.isValid());
    assert.equal(nt.fileHeader.machine, 0x8664, '应为 Windows x64 程序');
    const kind = Format.ImageDirectoryEntry.Resource;
    const address = nt.optionalHeaderDataDirectory.get(kind).virtualAddress;
    const sections = Format.getImageSectionHeadersByNtHeaders(header, dos, nt);
    const info = [...sections].find(section => section.virtualAddress === address);
    assert.ok(info?.name === '.rsrc' && info.sizeOfRawData <= 16 * 1024 * 1024);
    const section = { info, data: read(info.pointerToRawData, info.sizeOfRawData) };
    return NtExecutableResource.from({
      getAllSections: () => [section],
      getSectionByEntry: type => type === kind ? section : null,
    });
  } finally {
    closeSync(fd);
  }
}

export function checkWinExecutable(path, product, title, version) {
  const { entries } = readWindowsResources(path);
  const [info] = Resource.VersionInfo.fromEntries(entries);
  const fields = info.getStringValues({ lang: 1033, codepage: 1200 });
  assert.equal(fields.ProductName, title);
  assert.equal(fields.OriginalFilename, title + '.exe');
  assert.equal(fields.ProductVersion, version + '.0');
  const [group] = Resource.IconGroupEntry.fromEntries(entries);
  const embedded = group.getIconItemsFromEntries(entries);
  const expected = windowsIcons(product);
  assert.equal(embedded.length, expected.length);
  expected.forEach(({ bin }, i) => assert.ok(Buffer.from(bin).equals(Buffer.from(embedded[i].bin)), '图标不匹配'));
}
