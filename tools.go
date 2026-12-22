package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync"

	"github.com/egoist/mygo"
)

// toolPathCache 缓存工具名到解析结果的映射，空串表示两处都没找到。
var toolPathCache sync.Map

// toolPath 返回 ffmpeg / ffprobe 的可执行文件路径：
// 优先用安装包自带的版本（resources 目录），没有再回落到系统 PATH；都没有返回空串。
func toolPath(name string) string {
	if v, ok := toolPathCache.Load(name); ok {
		return v.(string)
	}
	p := bundledTool(name)
	if p == "" {
		if found, err := exec.LookPath(name); err == nil {
			p = found
		}
	}
	toolPathCache.Store(name, p)
	return p
}

// mediaTool 返回传给 exec.Command 的命令名：有自带版本时用绝对路径，否则仍用 PATH 里的名字。
func mediaTool(name string) string {
	if p := toolPath(name); p != "" {
		return p
	}
	return name
}

// bundledTool 查找安装包自带的工具（resources 目录下的 ffmpeg / ffprobe），没有返回空串。
func bundledTool(name string) string {
	dir, err := mygo.App.Path(mygo.PathResources)
	if err != nil {
		return ""
	}
	p := filepath.Join(dir, name+exeSuffix())
	info, err := os.Stat(p)
	if err != nil || info.IsDir() {
		return ""
	}
	// 从压缩包、安装包里解出来的文件可能丢了可执行位
	if runtime.GOOS != "windows" && info.Mode().Perm()&0o111 == 0 {
		if err := os.Chmod(p, info.Mode().Perm()|0o755); err != nil {
			return ""
		}
	}
	return p
}

// exeSuffix 是当前平台命令行程序的后缀。
func exeSuffix() string {
	if runtime.GOOS == "windows" {
		return ".exe"
	}
	return ""
}