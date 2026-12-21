package main

import (
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"math"
	"math/rand"

	"github.com/disintegration/imaging"
)

// CanvasSize 是拼图画布的边长（像素），输出固定为正方形。
const CanvasSize = 1080

// Rect 是归一化到画布 0~1 的矩形，支持每格独立尺寸（T 形拼接）。
type Rect struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
	W float64 `json:"w"`
	H float64 `json:"h"`
}

// placement 是一格的落图位置：归一化矩形 + 图片路径（空串表示无图）。
type placement struct {
	Rect Rect
	Path string
}

// buildLayout 把每格铺到 w×h 画布（画布比例随宫格自适应，不再固定正方形），返回图像。
// 空格或解码失败的格铺黑底，全部无图时返回错误。
func buildLayout(ps []placement, w, h int) (image.Image, error) {
	canvas := imaging.New(w, h, color.Black)
	var firstErr error
	loaded := 0
	for _, p := range ps {
		box := pixelRect(p.Rect, w, h)
		if box.Dx() <= 0 || box.Dy() <= 0 || p.Path == "" {
			continue
		}
		img, err := openImage(p.Path)
		if err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		// 等比缩放后居中放进格子：画面完整显示、不裁切，多余部分留黑
		bw, bh := box.Dx(), box.Dy()
		iw, ih := img.Bounds().Dx(), img.Bounds().Dy()
		scale := math.Min(float64(bw)/float64(iw), float64(bh)/float64(ih))
		fw := int(math.Round(float64(iw) * scale))
		fh := int(math.Round(float64(ih) * scale))
		if fw < 1 {
			fw = 1
		}
		if fh < 1 {
			fh = 1
		}
		if fw > bw {
			fw = bw
		}
		if fh > bh {
			fh = bh
		}
		fit := imaging.Resize(img, fw, fh, imaging.Lanczos)
		dst := image.Rect(box.Min.X+(bw-fw)/2, box.Min.Y+(bh-fh)/2,
			box.Min.X+(bw-fw)/2+fw, box.Min.Y+(bh-fh)/2+fh)
		draw.Draw(canvas, dst, fit, image.Point{}, draw.Over)
		loaded++
	}
	if loaded == 0 {
		if firstErr != nil {
			return nil, fmt.Errorf("没有可用的图片：%w", firstErr)
		}
		return nil, fmt.Errorf("没有可用的图片")
	}
	return canvas, nil
}

// pixelRect 把归一化矩形换算成画布像素矩形，并夹在 [0,size] 内。
// 相邻格共用同一条边界时换算结果相同，因此拼接不会出现缝隙或溢出。
func pixelRect(r Rect, w, h int) image.Rectangle {
	round := func(v float64, size int) int { return int(math.Round(v * float64(size))) }
	return image.Rect(
		clampInt(round(r.X, w), 0, w),
		clampInt(round(r.Y, h), 0, h),
		clampInt(round(r.X+r.W, w), 0, w),
		clampInt(round(r.Y+r.H, h), 0, h),
	)
}

// equalRects 返回 rows×cols 的等分矩形，按行优先排列。
func equalRects(rows, cols int) []Rect {
	out := make([]Rect, 0, rows*cols)
	w := 1 / float64(cols)
	h := 1 / float64(rows)
	for r := 0; r < rows; r++ {
		for c := 0; c < cols; c++ {
			out = append(out, Rect{X: float64(c) * w, Y: float64(r) * h, W: w, H: h})
		}
	}
	return out
}

// validRect 判断矩形是否落在画布内且宽高为正。
func validRect(r Rect) bool {
	return r.X >= 0 && r.Y >= 0 && r.W > 0 && r.H > 0 &&
		r.X+r.W <= 1.0001 && r.Y+r.H <= 1.0001
}

// pickRandom 用给定种子洗牌后循环填充到 n，保证长度恰为 n；图片不足时循环复用。
func pickRandom(paths []string, n int, rng *rand.Rand) []string {
	if n <= 0 || len(paths) == 0 {
		return nil
	}
	pool := append([]string(nil), paths...)
	rng.Shuffle(len(pool), func(i, j int) { pool[i], pool[j] = pool[j], pool[i] })
	out := make([]string, n)
	for i := range out {
		out[i] = pool[i%len(pool)]
	}
	return out
}

// fillEmpty 保持位置：空位用已放入的图片按顺序循环补齐；全空时原样返回。
func fillEmpty(cells []string) []string {
	filled := make([]string, 0, len(cells))
	for _, c := range cells {
		if c != "" {
			filled = append(filled, c)
		}
	}
	out := append([]string(nil), cells...)
	if len(filled) == 0 {
		return out
	}
	k := 0
	for i, c := range out {
		if c != "" {
			continue
		}
		out[i] = filled[k%len(filled)]
		k++
	}
	return out
}

// clampInt 把 v 限制在 [lo,hi]。
func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}
