//go:build windows

package main

import (
	"os/exec"
	"syscall"
)

// hideWindow 让子进程不创建控制台窗口。
// 打包后的应用是 windowsgui 程序，没有自带控制台，直接启动 ffmpeg/ffprobe 会弹出黑窗。
func hideWindow(cmd *exec.Cmd) *exec.Cmd {
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: 0x08000000, // CREATE_NO_WINDOW
	}
	return cmd
}