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

case "$target" in
  windows)
    # BtbN 的 Windows 构建是自包含的单个 exe，不需要额外的 dll
    fetch "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip" "$work/ffmpeg.zip"
    mkdir -p "$work/unzip"
    tar -xf "$work/ffmpeg.zip" -C "$work/unzip"
    src="$(find "$work/unzip" -type d -name bin | head -n1)"
    out="$root/resources/windows-amd64"
    mkdir -p "$out"
    cp "$src/ffmpeg.exe" "$src/ffprobe.exe" "$out/"
    ;;
  linux)
    # johnvansickle 的静态构建；linux 一次构两个架构，两个都要放
    for arch in amd64 arm64; do
      fetch "https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-$arch-static.tar.xz" "$work/$arch.tar.xz"
      mkdir -p "$work/$arch"
      tar -xf "$work/$arch.tar.xz" -C "$work/$arch" --strip-components=1
      out="$root/resources/linux-$arch"
      mkdir -p "$out"
      cp "$work/$arch/ffmpeg" "$work/$arch/ffprobe" "$out/"
      chmod +x "$out/ffmpeg" "$out/ffprobe"
    done
    ;;
  *)
    echo "未知目标：$target（支持 windows / linux）" >&2
    exit 1
    ;;
esac

echo "✓ 随包 ffmpeg 已准备好："
find "$root/resources" -maxdepth 2 -name 'ffmpeg' -o -maxdepth 2 -name 'ffmpeg.exe' -o -maxdepth 2 -name 'ffprobe' -o -maxdepth 2 -name 'ffprobe.exe' | sort