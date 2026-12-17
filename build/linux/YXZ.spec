# Linux x86_64，目标为 Ubuntu 22.04（glibc 2.35）。
from pathlib import Path
import re
import subprocess


root = Path(SPECPATH).parents[1]
analysis = Analysis([str(root / 'python' / 'YXZ_new.py')])
# 编译机的 libstdc++ 可能比目标机的 glibc 新。使用目标系统自带的 C++ 运行库。
analysis.binaries = [item for item in analysis.binaries if item[0] != 'libstdc++.so.6']


def check_glibc(filename):
    info = subprocess.check_output(['readelf', '--version-info', str(filename)], text=True)
    versions = [int(v) for v in re.findall(r'\bGLIBC_2\.(\d+)', info)]
    if versions and max(versions) > 35:
        raise SystemExit(f'{filename} 依赖 GLIBC_2.{max(versions)}，超出控台的 2.35')


# 只检查外层启动器会漏掉单文件包内部的 libpython 及扩展库。
for name, source, kind in analysis.binaries:
    if kind in ('BINARY', 'EXTENSION'):
        check_glibc(source)

exe = EXE(PYZ(analysis.pure), analysis.scripts, analysis.binaries, analysis.datas,
          name='YXZ', console=True, upx=False)
check_glibc(exe.name)
