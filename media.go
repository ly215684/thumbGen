package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"math"
	"math/rand"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"unicode"

	"github.com/disintegration/imaging"
	_ "golang.org/x/image/webp" // 注册 webp 解码，imaging.Open 才能读 webp
)

// maxImages 是单个文件夹最多扫描的图片数。
const maxImages = 500

var imageExts = map[string]bool{
	".jpg": true, ".jpeg": true, ".png": true, ".webp": true,
	".gif": true, ".bmp": true, ".tif": true, ".tiff": true,
	".heic": true, ".heif": true,
}

var videoExts = map[string]bool{
	".mp4": true, ".mov": true, ".mkv": true, ".avi": true, ".webm": true,
	".m4v": true, ".flv": true, ".wmv": true, ".ts": true,
}

func isVideo(path string) bool { return videoExts[strings.ToLower(filepath.Ext(path))] }

// scanImages 非递归扫描文件夹里的图片，按文件名自然序排序，最多 maxImages 张。
func scanImages(dir string) ([]string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	paths := make([]string, 0, len(entries))
	for _, e := range entries {
		if e.IsDir() || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		if !imageExts[strings.ToLower(filepath.Ext(e.Name()))] {
			continue
		}
		paths = append(paths, filepath.Join(dir, e.Name()))
	}
	sort.Slice(paths, func(i, j int) bool {
		return naturalLess(filepath.Base(paths[i]), filepath.Base(paths[j]))
	})
	if len(paths) > maxImages {
		paths = paths[:maxImages]
	}
	return paths, nil
}

// naturalLess 按自然序比较文件名：数字段按数值比较（img2 排在 img10 前）。
func naturalLess(a, b string) bool {
	as, bs := []rune(strings.ToLower(a)), []rune(strings.ToLower(b))
	i, j := 0, 0
	for i < len(as) && j < len(bs) {
		if unicode.IsDigit(as[i]) && unicode.IsDigit(bs[j]) {
			si, sj := i, j
			for i < len(as) && unicode.IsDigit(as[i]) {
				i++
			}
			for j < len(bs) && unicode.IsDigit(bs[j]) {
				j++
			}
			na, _ := strconv.Atoi(string(as[si:i]))
			nb, _ := strconv.Atoi(string(bs[sj:j]))
			if na != nb {
				return na < nb
			}
			continue
		}
		if as[i] != bs[j] {
			return as[i] < bs[j]
		}
		i++
		j++
	}
	return len(as)-i < len(bs)-j
}

// checkMediaTools 确认 ffmpeg 与 ffprobe 可用（随包自带，或系统 PATH 里）。
func checkMediaTools() error {
	for _, name := range []string{"ffmpeg", "ffprobe"} {
		if toolPath(name) == "" {
			return fmt.Errorf("未找到 %s：请安装并加入 PATH，或改用附带 ffmpeg 的安装包", name)
		}
	}
	return nil
}

var durationRe = regexp.MustCompile(`Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)`)

// probeDuration 读取视频时长（秒）；ffprobe 失败时回退解析 ffmpeg -i 的输出。
func probeDuration(ctx context.Context, video string) (float64, error) {
	out, err := hideWindow(exec.CommandContext(ctx, mediaTool("ffprobe"),
		"-v", "error", "-show_entries", "format=duration",
		"-of", "default=nw=1:nk=1", video)).Output()
	if err == nil {
		if d, e := strconv.ParseFloat(strings.TrimSpace(string(out)), 64); e == nil && d > 0 {
			return d, nil
		}
	}
	cmd := hideWindow(exec.CommandContext(ctx, mediaTool("ffmpeg"), "-i", video))
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	_ = cmd.Run()
	if m := durationRe.FindStringSubmatch(stderr.String()); m != nil {
		h, _ := strconv.ParseFloat(m[1], 64)
		min, _ := strconv.ParseFloat(m[2], 64)
		sec, _ := strconv.ParseFloat(m[3], 64)
		d := h*3600 + min*60 + sec
		if d > 0 {
			return d, nil
		}
	}
	return 0, fmt.Errorf("无法读取视频时长：%s", filepath.Base(video))
}

// isHEIC 判断是否为苹果的 HEIC/HEIF 图片。
func isHEIC(path string) bool {
	ext := strings.ToLower(filepath.Ext(path))
	return ext == ".heic" || ext == ".heif"
}

// heicToJPEG 用 ffmpeg 把 HEIC/HEIF 转成临时 JPEG（ffmpeg 会自动按 EXIF 方向旋转）。
func heicToJPEG(path string) (string, error) {
	if toolPath("ffmpeg") == "" {
		return "", fmt.Errorf("读取 HEIC 图片需要 ffmpeg，请安装并加入 PATH 或改用附带 ffmpeg 的安装包")
	}
	f, err := os.CreateTemp("", "thumbgen-heic-*.jpg")
	if err != nil {
		return "", err
	}
	tmp := f.Name()
	f.Close()
	cmd := hideWindow(exec.Command(mediaTool("ffmpeg"), "-y", "-loglevel", "error", "-i", path, "-frames:v", "1", tmp))
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		_ = os.Remove(tmp)
		msg := strings.TrimSpace(stderr.String())
		if i := strings.LastIndex(msg, "\n"); i > 0 {
			msg = msg[i+1:]
		}
		return "", fmt.Errorf("HEIC 转码失败：%s", msg)
	}
	return tmp, nil
}

// openImage 读取图片（自动按 EXIF 方向校正）；HEIC/HEIF 由 ffmpeg 转码后再读。
func openImage(path string) (image.Image, error) {
	img, err := imaging.Open(path, imaging.AutoOrientation(true))
	if err == nil {
		return img, nil
	}
	if !isHEIC(path) {
		return nil, err
	}
	tmp, cerr := heicToJPEG(path)
	if cerr != nil {
		return nil, cerr
	}
	defer os.Remove(tmp)
	return imaging.Open(tmp)
}

// imageSize 读取图片像素宽高（只解析文件头，不解码整图）；HEIC/HEIF 交给 ffprobe。
func imageSize(path string) (int, int) {
	if f, err := os.Open(path); err == nil {
		cfg, _, e := image.DecodeConfig(f)
		f.Close()
		if e == nil && cfg.Width > 0 && cfg.Height > 0 {
			return cfg.Width, cfg.Height
		}
	}
	if isHEIC(path) {
		return probeSize(context.Background(), path)
	}
	return 0, 0
}

// probeSize 读取视频的显示宽高（把旋转 90/270 度的竖屏视频宽高交换）。
func probeSize(ctx context.Context, video string) (int, int) {
	out, err := hideWindow(exec.CommandContext(ctx, mediaTool("ffprobe"), "-v", "error", "-select_streams", "v:0",
		"-show_entries", "stream=width,height:stream_side_data=rotation:stream_tags=rotate",
		"-of", "json", video)).Output()
	if err != nil {
		return 0, 0
	}
	var r struct {
		Streams []struct {
			Width  int `json:"width"`
			Height int `json:"height"`
			Tags   struct {
				Rotate string `json:"rotate"`
			} `json:"tags"`
			SideData []struct {
				Rotation float64 `json:"rotation"`
			} `json:"side_data_list"`
		} `json:"streams"`
	}
	if json.Unmarshal(out, &r) != nil || len(r.Streams) == 0 {
		return 0, 0
	}
	s := r.Streams[0]
	rot := 0.0
	// side_data_list 里可能有多条，取第一个非零旋转角
	for _, sd := range s.SideData {
		if sd.Rotation != 0 {
			rot = sd.Rotation
			break
		}
	}
	if rot == 0 && s.Tags.Rotate != "" {
		if v, e := strconv.ParseFloat(s.Tags.Rotate, 64); e == nil {
			rot = v
		}
	}
	w, h := s.Width, s.Height
	if int(math.Abs(rot))%180 == 90 {
		w, h = h, w
	}
	if w <= 0 || h <= 0 {
		return 0, 0
	}
	return w, h
}

// probeVideoRatio 真实抽一帧解码后算画面宽高比；比容器元数据可靠（旋转、方形像素等都以画面为准）。
func probeVideoRatio(ctx context.Context, video string, at float64) float64 {
	dir, err := os.MkdirTemp("", "thumbgen-ratio-")
	if err != nil {
		return 0
	}
	defer os.RemoveAll(dir)
	p := filepath.Join(dir, "f.jpg")
	if err := extractFrame(ctx, video, at, p); err != nil {
		return 0
	}
	img, err := openImage(p)
	if err != nil {
		return 0
	}
	b := img.Bounds()
	if b.Dx() <= 0 || b.Dy() <= 0 {
		return 0
	}
	return float64(b.Dx()) / float64(b.Dy())
}

// probeFPS 读取视频帧率（r_frame_rate，如 "30000/1001"）；失败返回 0。
func probeFPS(ctx context.Context, video string) float64 {
	out, err := hideWindow(exec.CommandContext(ctx, mediaTool("ffprobe"),
		"-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate",
		"-of", "default=nw=1:nk=1", video)).Output()
	if err != nil {
		return 0
	}
	s := strings.TrimSpace(string(out))
	if i := strings.Index(s, "/"); i > 0 {
		num, e1 := strconv.ParseFloat(s[:i], 64)
		den, e2 := strconv.ParseFloat(s[i+1:], 64)
		if e1 == nil && e2 == nil && num > 0 && den > 0 {
			f := num / den
			if f > 0 && f <= 240 {
				return f
			}
		}
		return 0
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil || f <= 0 || f > 240 {
		return 0
	}
	return f
}

// probeStartTime 读取容器起始时间（秒）。部分容器（如 TS）时间轴不从 0 开始，
// 播放器把第一帧当作 0 秒，抽帧时需要补上这段偏移才能对上同一时刻的画面。
func probeStartTime(ctx context.Context, video string) float64 {
	out, err := hideWindow(exec.CommandContext(ctx, mediaTool("ffprobe"),
		"-v", "error", "-show_entries", "format=start_time",
		"-of", "default=nw=1:nk=1", video)).Output()
	if err != nil {
		return 0
	}
	v, err := strconv.ParseFloat(strings.TrimSpace(string(out)), 64)
	if err != nil || v <= 0 || math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return v
}

// frameSem 限制同时运行的 ffmpeg 抽帧进程数：时间轴缩略预览会并发请求多帧。
var frameSem = make(chan struct{}, 4)

// extractFrame 抽取指定时间点的一帧（最长边 720px）写到 out。
func extractFrame(ctx context.Context, video string, at float64, out string) error {
	frameSem <- struct{}{}
	defer func() { <-frameSem }()
	args := []string{
		"-y", "-ss", strconv.FormatFloat(at, 'f', 3, 64), "-i", video,
		"-frames:v", "1", "-an", "-sn",
		"-vf", "scale=720:-2", "-q:v", "3", out,
	}
	cmd := hideWindow(exec.CommandContext(ctx, mediaTool("ffmpeg"), args...))
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if i := strings.LastIndex(msg, "\n"); i > 0 {
			msg = msg[i+1:]
		}
		return fmt.Errorf("抽帧失败（%.1fs）：%s", at, msg)
	}
	return nil
}

// extractFrames 并发（最多 4 个）抽取多个时间点，返回与 times 一一对应的帧路径。
// offset 是容器起始时间，抽出时加到每个时间点上，缓存文件名仍按页面给出的时间点。
func extractFrames(ctx context.Context, video string, offset float64, times []float64, dir string) ([]string, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	type job struct {
		at   float64
		path string
	}
	paths := make([]string, len(times))
	todo := make([]job, 0, len(times))
	seen := map[string]bool{}
	for i, t := range times {
		p := frameFile(dir, t)
		paths[i] = p
		if seen[p] {
			continue
		}
		seen[p] = true
		if _, err := os.Stat(p); err == nil {
			continue // 已抽过，复用
		}
		todo = append(todo, job{at: t + offset, path: p})
	}
	var (
		wg       sync.WaitGroup
		mu       sync.Mutex
		firstErr error
	)
	sem := make(chan struct{}, 4)
	for _, j := range todo {
		wg.Add(1)
		go func(j job) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			if err := extractFrame(ctx, video, j.at, j.path); err != nil {
				mu.Lock()
				if firstErr == nil {
					firstErr = err
				}
				mu.Unlock()
			}
		}(j)
	}
	wg.Wait()
	if firstErr != nil {
		return nil, firstErr
	}
	return paths, nil
}

// frameFile 返回某时间点对应的帧缓存路径（按毫秒取整，复用相同时间点）。
func frameFile(dir string, at float64) string {
	return filepath.Join(dir, fmt.Sprintf("frame_%d.jpg", int64(math.Round(at*1000))))
}

// randomTimes 在时长的 2%~98% 区间取 n 个时间点，按 0.5s 取整去重后升序返回。
func randomTimes(duration float64, n int, rng *rand.Rand) ([]float64, error) {
	if duration <= 0 {
		return nil, fmt.Errorf("视频时长无效")
	}
	lo, hi := 0.02*duration, 0.98*duration
	span := hi - lo
	if span <= 0 {
		lo, hi, span = 0, duration, duration
	}
	out := make([]float64, 0, n)
	seen := map[float64]bool{}
	for len(out) < n {
		v := lo + rng.Float64()*span
		v = math.Round(v*2) / 2 // 0.5s 精度
		if v < lo {
			v = lo
		}
		if v > hi {
			v = hi
		}
		if seen[v] {
			if len(seen) >= int(span*2)+1 {
				break // 时长的精度不足以取更多不同值
			}
			continue
		}
		seen[v] = true
		out = append(out, v)
	}
	for len(out) < n {
		out = append(out, out[len(out)%len(seen)])
	}
	sort.Float64s(out)
	return out, nil
}
