package main

import (
	"image/color"
	"math/rand"
	"os"
	"path/filepath"
	"testing"
)

func TestImageSize(t *testing.T) {
	dir := t.TempDir()
	p := solidImage(t, dir, "a.png", color.RGBA{255, 0, 0, 255}) // 120×120
	w, h := imageSize(p)
	if w != 120 || h != 120 {
		t.Fatalf("imageSize = %dx%d，想要 120x120", w, h)
	}
}

func TestIsHEIC(t *testing.T) {
	cases := map[string]bool{
		"IMG_0001.heic": true,
		"IMG_0002.HEIC": true,
		"photo.heif":    true,
		"photo.jpg":     false,
		"photo.png":     false,
		"noext":         false,
	}
	for p, want := range cases {
		if got := isHEIC(p); got != want {
			t.Errorf("isHEIC(%q) = %v，想要 %v", p, got, want)
		}
	}
}

func TestNaturalLess(t *testing.T) {
	cases := []struct {
		a, b string
		want bool
	}{
		{"img2.jpg", "img10.jpg", true},
		{"img10.jpg", "img2.jpg", false},
		{"IMG1.jpg", "img1.jpg", false},
		{"a.png", "b.png", true},
	}
	for _, c := range cases {
		if got := naturalLess(c.a, c.b); got != c.want {
			t.Errorf("naturalLess(%q,%q) = %v，想要 %v", c.a, c.b, got, c.want)
		}
	}
}

func TestScanImages(t *testing.T) {
	dir := t.TempDir()
	names := []string{"b10.png", "b2.png", "a.jpg", "note.txt", ".hidden.png", "clip.mp4"}
	for _, n := range names {
		if err := os.WriteFile(filepath.Join(dir, n), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(filepath.Join(dir, "sub"), 0o755); err != nil {
		t.Fatal(err)
	}
	paths, err := scanImages(dir)
	if err != nil {
		t.Fatalf("scanImages 失败：%v", err)
	}
	var got []string
	for _, p := range paths {
		got = append(got, filepath.Base(p))
	}
	want := []string{"a.jpg", "b2.png", "b10.png"}
	if len(got) != len(want) {
		t.Fatalf("扫描结果 = %v，想要 %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("扫描结果 = %v，想要 %v", got, want)
		}
	}
}

func TestScanImagesLimit(t *testing.T) {
	dir := t.TempDir()
	for i := 0; i < maxImages+5; i++ {
		if err := os.WriteFile(filepath.Join(dir, "f"+itoa(i)+".jpg"), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	paths, err := scanImages(dir)
	if err != nil {
		t.Fatalf("scanImages 失败：%v", err)
	}
	if len(paths) != maxImages {
		t.Errorf("数量 = %d，想要 %d", len(paths), maxImages)
	}
}

func TestRandomTimes(t *testing.T) {
	rng := rand.New(rand.NewSource(7))
	times, err := randomTimes(60, 9, rng)
	if err != nil {
		t.Fatalf("randomTimes 失败：%v", err)
	}
	if len(times) != 9 {
		t.Fatalf("数量 = %d，想要 9", len(times))
	}
	for i, v := range times {
		if v < 0.02*60-0.5 || v > 0.98*60+0.5 {
			t.Errorf("时间点 %v 超出范围", v)
		}
		if i > 0 && v < times[i-1] {
			t.Errorf("时间点未升序：%v", times)
		}
	}
	if _, err := randomTimes(0, 4, rng); err == nil {
		t.Error("时长为 0 应报错")
	}
	// 极短时长也不能死循环。
	if _, err := randomTimes(0.4, 6, rng); err != nil {
		t.Errorf("极短时长不应报错：%v", err)
	}
}

func TestFrameFile(t *testing.T) {
	got := frameFile("dir", 3.4)
	if filepath.Base(got) != "frame_3400.jpg" {
		t.Errorf("frameFile = %q", got)
	}
}

func itoa(i int) string {
	if i == 0 {
		return "0"
	}
	var b []byte
	for i > 0 {
		b = append([]byte{byte('0' + i%10)}, b...)
		i /= 10
	}
	return string(b)
}
