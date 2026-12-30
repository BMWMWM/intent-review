"""Windows Explorer needs the UTF-8 flag for Chinese filenames."""
from pathlib import Path
import sys
from zipfile import ZIP_DEFLATED, ZipFile


def create(folder, package):
    with ZipFile(package, 'x', ZIP_DEFLATED, compresslevel=2) as target:
        for file in sorted(folder.rglob('*')):
            if file.is_file():
                target.write(file, file.relative_to(folder.parent))


def verify(folder, package, original):
    with ZipFile(package) as target, ZipFile(original) as electron:
        # Read every entry including the DLLs so zipfile checks each CRC.
        bad = target.testzip()
        if bad:
            raise ValueError(f'文件损坏 {bad}')
        runtime = {i.filename: (i.CRC, i.file_size) for i in electron.infolist()
                   if i.filename not in {'resources/default_app.asar', 'electron.exe'}}
        names = set()
        exe = folder.name + '.exe'
        for entry in target.infolist():
            name = entry.filename
            if (not name.startswith(folder.name + '/') or not entry.flag_bits & 0x800
                    or any(s in ('', '.', '..') for s in name.split('/')) or '\\' in name
                    or ':' in name or name.casefold() in names):
                raise ValueError(f'压缩路径异常 {name}')
            names.add(name.casefold())
            file = name.split('/', 1)[1]
            if file.startswith('resources/app/') or file == exe:
                target.extract(entry, folder.parent)
            elif runtime.pop(file, None) != (entry.CRC, entry.file_size):
                raise ValueError(f'运行文件不匹配 {file}')
        if runtime:
            raise ValueError(f'缺少运行文件 {list(runtime)}')


if __name__ == '__main__':
    action, source, zip_path, *rest = sys.argv[1:]
    if action == 'zip':
        create(Path(source), zip_path)
    elif action == 'verify':
        verify(Path(source), zip_path, *rest)
    else:
        raise ValueError(action)
