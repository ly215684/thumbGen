package main

import (
	"log"

	"github.com/egoist/mygo"
)

// MenuAction 把应用菜单的点击转给页面（"open-folder" / "open-video"）。
var MenuAction = mygo.NewEvent[string]("menu:action")

func main() {
	mygo.App.SetName("ThumbGen")
	mygo.Bind(svc)
	if err := mygo.Protocol.HandleFunc("thumb", svc.serveThumb); err != nil {
		log.Fatal(err)
	}
	mygo.App.WhenReady(func() {
		mygo.App.SetMenu(mainMenu())
		mygo.NewWindow(mygo.WindowOptions{
			Title:           "缩略图生成器",
			Width:           1180,
			Height:          800,
			MinWidth:        960,
			MinHeight:       640,
			BackgroundColor: "light-dark(#f6f6f8, #17181b)", // 与 styles.css 的 --bg 一致
			StateKey:        "main",
			URL:             "/",
		})
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}

// mainMenu 构建应用菜单：文件菜单提供两种来源，关闭窗口沿用系统角色。
func mainMenu() *mygo.Menu {
	return mygo.NewMenu([]*mygo.MenuItem{
		{Role: mygo.RoleAppMenu},
		{Label: "文件", Submenu: []*mygo.MenuItem{
			{Label: "打开图片文件夹…", Accelerator: "CmdOrCtrl+O", Click: menuClick("open-folder")},
			{Label: "打开视频…", Accelerator: "CmdOrCtrl+Shift+O", Click: menuClick("open-video")},
			mygo.Separator(),
			{Label: "关闭窗口", Role: mygo.RoleClose},
		}},
		{Role: mygo.RoleEditMenu},
		{Role: mygo.RoleViewMenu},
	})
}

// menuClick 生成菜单项的点击处理：把动作发给菜单所在窗口的页面。
func menuClick(action string) func(*mygo.MenuItem, *mygo.Window) {
	return func(_ *mygo.MenuItem, win *mygo.Window) {
		if win != nil {
			_ = MenuAction.Emit(win, action)
		}
	}
}
