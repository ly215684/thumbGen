package main

import (
	"image"
	"image/color"
	"image/draw"
	"math/rand"
	"path/filepath"
	"testing"

	"github.com/disintegration/imaging"
)

// solidImage 生成一张纯色图片并保存到临时目录，返回路径。
func solidImage(t *testing.T, dir, name string, c color.Color) string {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 120, 120))
	draw.Draw(img, img.Bounds(), &image.Uniform{C: c}, image.Point{}, draw.Src)
	p := filepath.Join(dir, name)
	if err := imaging.Save(img, p); err != nil {
		t.Fatalf("保存测试图片失败：%v", err)
	}
	return p
}

// pixel 返回图像某点的 RGBA。
func pixel(img image.Image, x, y int) color.RGBA {
	r, g, b, a := img.At(x, y).RGBA()
	return color.RGBA{R: uint8(r >> 8), G: uint8(g >> 8), B: uint8(b >> 8), A: uint8(a >> 8)}
}

func TestBuildLayoutEqual3x3(t *testing.T) {
	dir := t.TempDir()
	colors := []color.RGBA{
		{255, 0, 0, 255}, {0, 255, 0, 255}, {0, 0, 255, 255},
		{255, 255, 0, 255}, {0, 255, 255, 255}, {255, 0, 255, 255},
		{128, 0, 0, 255}, {0, 128, 0, 255}, {0, 0, 128, 255},
	}
	rects := equalRects(3, 3)
	ps := make([]placement, len(rects))
	for i, r := range rects {
		ps[i] = placement{Rect: r, Path: solidImage(t, dir, string(rune('a'+i))+".png", colors[i])}
	}
	img, err := buildLayout(ps, CanvasSize, CanvasSize)
	if err != nil {
		t.Fatalf("buildLayout 失败：%v", err)
	}
	if b := img.Bounds(); b.Dx() != CanvasSize || b.Dy() != CanvasSize {
		t.Fatalf("画布尺寸 = %v，想要 %d×%d", b, CanvasSize, CanvasSize)
	}
	for i := range ps {
		box := pixelRect(rects[i], CanvasSize, CanvasSize)
		got := pixel(img, box.Min.X+box.Dx()/2, box.Min.Y+box.Dy()/2)
		if got != colors[i] {
			t.Errorf("第 %d 格中心像素 = %v，想要 %v", i, got, colors[i])
		}
		if box.Dx() != CanvasSize/3 {
			t.Errorf("第 %d 格宽 = %d，想要 %d", i, box.Dx(), CanvasSize/3)
		}
	}
}

func TestBuildLayoutCustomRects(t *testing.T) {
	dir := t.TempDir()
	red := color.RGBA{255, 0, 0, 255}
	green := color.RGBA{0, 255, 0, 255}
	blue := color.RGBA{0, 0, 255, 255}
	// T 形：第一行左边两格各自一半宽，第二行横跨整行。
	ps := []placement{
		{Rect: Rect{X: 0, Y: 0, W: 0.5, H: 0.5}, Path: solidImage(t, dir, "red.png", red)},
		{Rect: Rect{X: 0.5, Y: 0, W: 0.5, H: 0.5}, Path: solidImage(t, dir, "green.png", green)},
		{Rect: Rect{X: 0, Y: 0.5, W: 1, H: 0.5}, Path: solidImage(t, dir, "blue.png", blue)},
	}
	img, err := buildLayout(ps, CanvasSize, CanvasSize)
	if err != nil {
		t.Fatalf("buildLayout 失败：%v", err)
	}
	half := CanvasSize / 2
	cases := []struct {
		x, y int
		want color.RGBA
	}{
		{half / 2, half / 2, red},
		{half + half/2, half / 2, green},
		{half / 2, half + half/2, blue},
		// 方格图片放进整行宽格：等比居中显示，右侧留黑（不裁切画面）
		{CanvasSize - 1, CanvasSize - 1, color.RGBA{0, 0, 0, 255}},
		// 相邻格共用边界：x=539 仍是红，x=540 已是绿。
		{half - 1, half / 2, red},
		{half, half / 2, green},
	}
	for _, c := range cases {
		if got := pixel(img, c.x, c.y); got != c.want {
			t.Errorf("(%d,%d) 像素 = %v，想要 %v", c.x, c.y, got, c.want)
		}
	}
	if b := img.Bounds(); b.Max.X != CanvasSize || b.Max.Y != CanvasSize {
		t.Errorf("画布右下角 = %v，不能溢出", b.Max)
	}
}

func TestBuildLayoutKeepsFullImage(t *testing.T) {
	dir := t.TempDir()
	blue := color.RGBA{0, 0, 255, 255}
	// 宽图放进满幅方格：等比缩放后完整显示，上下留黑而不是裁掉两侧
	img := image.NewRGBA(image.Rect(0, 0, 200, 100))
	draw.Draw(img, img.Bounds(), &image.Uniform{C: blue}, image.Point{}, draw.Src)
	p := filepath.Join(dir, "wide.png")
	if err := imaging.Save(img, p); err != nil {
		t.Fatalf("保存测试图片失败：%v", err)
	}
	out, err := buildLayout([]placement{{Rect: Rect{X: 0, Y: 0, W: 1, H: 1}, Path: p}}, CanvasSize, CanvasSize)
	if err != nil {
		t.Fatalf("buildLayout 失败：%v", err)
	}
	if got := pixel(out, 1, CanvasSize/2); got != blue {
		t.Errorf("左边缘像素 = %v，宽图应撑满宽度", got)
	}
	if got := pixel(out, CanvasSize/2, CanvasSize/2); got != blue {
		t.Errorf("中心像素 = %v，想要 %v", got, blue)
	}
	if got := pixel(out, CanvasSize/2, 5); got != (color.RGBA{0, 0, 0, 255}) {
		t.Errorf("顶部像素 = %v，宽图应在上方留黑边", got)
	}
}

func TestPixelRectClamps(t *testing.T) {
	box := pixelRect(Rect{X: -0.2, Y: -0.5, W: 1.5, H: 2}, 100, 100)
	want := image.Rect(0, 0, 100, 100)
	if box != want {
		t.Errorf("pixelRect = %v，想要 %v", box, want)
	}
}

func TestPickRandom(t *testing.T) {
	rng := rand.New(rand.NewSource(1))
	paths := []string{"a", "b", "c"}
	seen := map[string]bool{}
	for _, p := range paths {
		seen[p] = true
	}
	for _, n := range []int{0, 1, 3, 7} {
		got := pickRandom(paths, n, rng)
		if len(got) != n {
			t.Fatalf("n=%d 时长度 = %d", n, len(got))
		}
		for _, p := range got {
			if !seen[p] {
				t.Fatalf("出现了输入之外的图片 %q", p)
			}
		}
	}
	if got := pickRandom(nil, 4, rng); got != nil {
		t.Errorf("空池应返回 nil，得到 %v", got)
	}
	// 数量不足时循环复用：3 张图填 7 格，每张至少出现两次。
	counts := map[string]int{}
	for _, p := range pickRandom(paths, 7, rng) {
		counts[p]++
	}
	for _, p := range paths {
		if counts[p] < 2 {
			t.Errorf("%q 只出现 %d 次，应被复用", p, counts[p])
		}
	}
}

func TestFillEmpty(t *testing.T) {
	got := fillEmpty([]string{"a", "", "b", "", ""})
	want := []string{"a", "a", "b", "b", "a"}
	if len(got) != len(want) {
		t.Fatalf("长度 = %d，想要 %d", len(got), len(want))
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("结果 = %v，想要 %v", got, want)
		}
	}
	empty := []string{"", ""}
	if out := fillEmpty(empty); out[0] != "" || out[1] != "" {
		t.Errorf("全空应保持原样，得到 %v", out)
	}
}

func TestEqualRects(t *testing.T) {
	rects := equalRects(2, 3)
	if len(rects) != 6 {
		t.Fatalf("数量 = %d，想要 6", len(rects))
	}
	if rects[0] != (Rect{X: 0, Y: 0, W: 1.0 / 3, H: 0.5}) {
		t.Errorf("首格 = %+v", rects[0])
	}
	last := rects[5]
	if last.X < 0.66 || last.Y != 0.5 || last.W > 0.34 || last.H != 0.5 {
		t.Errorf("末格 = %+v", last)
	}
	for i, r := range rects {
		if !validRect(r) {
			t.Errorf("第 %d 格不合法：%+v", i, r)
		}
	}
}
