//go:build !windows

package main

import "os/exec"

// hideWindow 在非 Windows 平台无需处理，直接原样返回。
func hideWindow(cmd *exec.Cmd) *exec.Cmd { return cmd }