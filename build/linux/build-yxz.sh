#!/usr/bin/env bash
# 在 Linux 安装 uv 和 binutils 后，执行 bash build/linux/build-yxz.sh，再打 deb 包。
set -euo pipefail
cd -- "$(dirname -- "$0")/../.."
[[ "$(uname -sm)" == 'Linux x86_64' ]] || { echo 'YXZ 需要 Linux x86_64 构建环境' >&2; exit 1; }

work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
# 使用独立 Python，避免 Ubuntu 24.04 系统 Python 依赖 GLIBC_2.38。
uv run --no-project --isolated --managed-python --python 3.12.16 \
  --with numpy==2.5.3 --with scipy==1.18.1 --with pyinstaller==6.22.3 \
  --with pyinstaller-hooks-contrib==2026.11 \
  python -m PyInstaller --workpath "$work/build" --distpath "$work/dist" build/linux/YXZ.spec
install -m 0755 "$work/dist/YXZ" ./YXZ
