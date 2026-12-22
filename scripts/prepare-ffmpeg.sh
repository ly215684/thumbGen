#!/usr/bin/env bash
# 下载静态 ffmpeg / ffprobe 放进 resources，供「带 ffmpeg」的安装包随包分发。
# 用法：scripts/prepare-ffmpeg.sh <windows|linux>
# 产物：resources/windows-amd64/{ffmpeg,ffprobe}.exe、resources/linux-{amd64,arm64}/{ffmpeg,ffprobe}
set -euo pipefail

target="${1:?用法: scripts/prepare-ffmpeg.sh <windows|linux>}"
root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

fetch() {
  echo "→ 下载 $1"
  curl -fsSL --retry 3 --retry-delay 2 "$1" -o "$2"
}

# 解压归档：Git Bash 里的 tar 是 GNU tar，读不了 zip，Windows 上改用系统 bsdtar 或 PowerShell
extract() {
  local archive="$1" dest="$2"
  mkdir -p "$dest"
  case "$archive" in
    *.zip)
      if command -v unzip >/dev/null 2>&1; then
        unzip -q "$archive" -d "$dest"
      elif [ -x /c/Windows/System32/tar.exe ]; then
        # 系统自带的 tar 是 bsdtar（libarchive），支持 zip
        /c/Windows/System32/tar.exe -xf "$archive" -C "$dest"
      else
        powershell -NoProfile -Command \
          "Expand-Archive -LiteralPath '$(cygpath -w "$archive")' -DestinationPath '$(cygpath -w "$dest")' -Force"
      fi
      ;;
    *)
      tar -xf "$archive" -C "$dest"
      ;;
  esac
}

case "$target" in
  windows)
    # BtbN 的 Windows 构建是自包含的单个 exe，不需要额外的 dll；
    # 选 lgpl 版：体积更小，且不会因为随包分发 GPL 构建而牵连 App 的授权
    fetch "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-lgpl.zip" "$work/ffmpeg.zip"
    extract "$work/ffmpeg.zip" "$work/unzip"
    src="$(find "$work/unzip" -type d -name bin -print -quit)"
    out="$root/resources/windows-amd64"
    mkdir -p "$out"
    cp "$src/ffmpeg.exe" "$src/ffprobe.exe" "$out/"
    ;;
  linux)
    # BtbN 的静态构建（和 Windows 同源，GitHub 下载更稳）；linux 一次构两个架构，两个都要放
    for pair in amd64:linux64 arm64:linuxarm64; do
      arch="${pair%%:*}"
      name="${pair##*:}"
      fetch "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-${name}-lgpl.tar.xz" "$work/$arch.tar.xz"
      extract "$work/$arch.tar.xz" "$work/$arch"
      src="$(dirname "$(find "$work/$arch" -type f -name ffmpeg -print -quit)")"
      out="$root/resources/linux-$arch"
      mkdir -p "$out"
      cp "$src/ffmpeg" "$src/ffprobe" "$out/"
      chmod +x "$out/ffmpeg" "$out/ffprobe"
    done
    ;;
  *)
    echo "未知目标：$target（支持 windows / linux）" >&2
    exit 1
    ;;
esac

echo "✓ 随包 ffmpeg 已准备好："
find "$root/resources" -maxdepth 2 -type f \
  \( -name ffmpeg -o -name 'ffmpeg.exe' -o -name ffprobe -o -name 'ffprobe.exe' \) | sort