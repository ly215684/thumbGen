package main

import (
	"context"
	cryptorand "crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"image/jpeg"
	"math"
	"math/rand"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/disintegration/imaging"
	"github.com/egoist/mygo"
)

type SourceKind string

const (
	KindFolder SourceKind = "folder"
	KindVideo  SourceKind = "video"
)

type Mode string

const (
	ModeRandom Mode = "random"
	ModeManual Mode = "manual"
)

// Item 是文件夹来源里的一张可选图片，URL 为缩略图地址。
type Item struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	URL    string `json:"url"`
	Width  int    `json:"width"`  // 图片像素宽
	Height int    `json:"height"` // 图片像素高
}

// Source 是一次打开的来源。
type Source struct {
	ID       string     `json:"id"`
	Kind     SourceKind `json:"kind"`
	Path     string     `json:"path"`     // 文件夹或视频的绝对路径
	Name     string     `json:"name"`     // 文件夹名 / 视频文件名
	Count    int        `json:"count"`    // 文件夹：图片数；视频：0
	Items    []Item     `json:"items"`    // 视频为空
	Duration float64    `json:"duration"` // 视频秒数，文件夹为 0
	FPS      float64    `json:"fps"`      // 视频帧率，文件夹为 0
	Width    int        `json:"width"`    // 视频显示宽度（已考虑旋转），文件夹为 0
	Height   int        `json:"height"`   // 视频显示高度，文件夹为 0
	Ratio    float64    `json:"ratio"`    // 文件夹：第一张可解码图片的宽高比（宽/高）
}

// GenerateRequest 描述一次生成：来源、模式、宫格与每格的图片/时间点/矩形。
type GenerateRequest struct {
	SourceID string `json:"sourceId"`
	Mode     Mode   `json:"mode"`
	Rows     int    `json:"rows"` // 2~6，仅用于元信息与文件名
	Cols     int    `json:"cols"` // 2~6
	// Cells 每格：图片 ID + 归一化矩形，长度 == Rows*Cols。
	Cells     []Cell `json:"cells"`
	OutputDir string `json:"outputDir"` // 输出文件夹绝对路径；空表示与来源同目录
	// CellRatio 统一单元格内容宽高比（宽/高），画布宽高按宫格比例自适应。
	CellRatio float64 `json:"cellRatio"`
}

// Cell 是布局里的一格。
type Cell struct {
	ID   string  `json:"id"`   // Item.ID，空串表示空位（视频来源不使用）
	Time float64 `json:"time"` // 视频选帧的时间点（秒），仅视频选择模式使用
	Rect Rect    `json:"rect"`
}

// Result 是一次生成的结果。
type Result struct {
	ID         string `json:"id"`
	URL        string `json:"url"` // 完整可用的图片 URL（按平台生成）
	Rows       int    `json:"rows"`
	Cols       int    `json:"cols"`
	Rects      []Rect `json:"rects"` // 生成时快照，供前端还原预览
	Width      int    `json:"width"`
	Height     int    `json:"height"`
	Count      int    `json:"count"` // 实际参与拼图的图片数
	SourceName string `json:"sourceName"`
	SavedPath  string `json:"savedPath"` // 实际写入的绝对文件路径（生成即落盘）
}

// session 是当前打开的来源及其缓存目录。
type session struct {
	id    string
	kind  SourceKind
	path  string // 文件夹或视频文件
	name  string
	paths []string // 文件夹内的图片路径（按名称自然序）
	dur   float64
	start float64 // 容器起始时间（秒），视频抽帧时补偿，非视频为 0
	dir   string  // 缓存目录：<PathCache>/sessions/<id>
}

// ThumbGen 是暴露给前端的绑定服务。
type ThumbGen struct {
	mu       sync.Mutex
	sessions map[string]*session
	results  map[string]string // resultID → 结果文件绝对路径

	cacheOnce sync.Once
	cacheBase string
	cacheErr  error
}

var svc = &ThumbGen{
	sessions: map[string]*session{},
	results:  map[string]string{},
}

// cacheDir 返回会话缓存根目录（首次调用时解析 PathCache）。
func (s *ThumbGen) cacheDir() (string, error) {
	s.cacheOnce.Do(func() {
		base, err := mygo.App.Path(mygo.PathCache)
		if err != nil {
			s.cacheErr = err
			return
		}
		s.cacheBase = filepath.Join(base, "sessions")
		if err := os.MkdirAll(s.cacheBase, 0o755); err != nil {
			s.cacheErr = err
		}
	})
	return s.cacheBase, s.cacheErr
}

// OpenFolder 选择一个图片文件夹，返回图片列表（非递归、按名称自然序、最多 500 张）。
func (s *ThumbGen) OpenFolder(ctx context.Context) (*Source, error) {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent:      mygo.CallerWindow(ctx),
		Title:       "选择图片文件夹",
		ButtonLabel: "选择",
		Directory:   true,
	})
	if err != nil {
		if errors.Is(err, mygo.ErrCanceled) {
			return nil, nil
		}
		return nil, err
	}
	if len(paths) == 0 {
		return nil, nil
	}
	return s.openFolderDir(paths[0])
}

// openFolderDir 把指定文件夹作为来源：扫描图片并生成条目（对话框与拖放共用）。
func (s *ThumbGen) openFolderDir(dir string) (*Source, error) {
	files, err := scanImages(dir)
	if err != nil {
		return nil, err
	}
	if len(files) == 0 {
		return nil, fmt.Errorf("该文件夹里没有可用的图片")
	}
	sess, err := s.newSession(KindFolder, dir, filepath.Base(dir), files, 0, 0)
	if err != nil {
		return nil, err
	}
	items := make([]Item, len(files))
	for i, p := range files {
		w, h := imageSize(p)
		items[i] = Item{
			ID:     strconv.Itoa(i),
			Name:   filepath.Base(p),
			URL:    assetURL(fmt.Sprintf("/s/%s/%d.jpg", sess.id, i)),
			Width:  w,
			Height: h,
		}
	}
	// 用第一张能解码的图片确定统一单元格比例（HEIC 也能通过 ffmpeg 读到）
	ratio := 0.0
	for _, p := range files {
		if img, err := openImage(p); err == nil {
			b := img.Bounds()
			if b.Dx() > 0 && b.Dy() > 0 {
				ratio = float64(b.Dx()) / float64(b.Dy())
				break
			}
		}
	}
	return &Source{
		ID:    sess.id,
		Kind:  KindFolder,
		Path:  dir,
		Name:  sess.name,
		Count: len(files),
		Ratio: ratio,
		Items: items,
	}, nil
}

// OpenVideo 选择一个视频文件，返回时长（秒），不罗列帧。
func (s *ThumbGen) OpenVideo(ctx context.Context) (*Source, error) {
	if err := checkMediaTools(); err != nil {
		return nil, err
	}
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent:      mygo.CallerWindow(ctx),
		Title:       "选择视频文件",
		ButtonLabel: "选择",
		Filters: []mygo.FileFilter{{
			Name:       "视频",
			Extensions: []string{"mp4", "mov", "mkv", "avi", "webm", "m4v", "flv", "wmv", "ts"},
		}},
	})
	if err != nil {
		if errors.Is(err, mygo.ErrCanceled) {
			return nil, nil
		}
		return nil, err
	}
	if len(paths) == 0 {
		return nil, nil
	}
	return s.openVideoFile(ctx, paths[0])
}

// openVideoFile 把指定视频文件作为来源：探测时长、尺寸与画面比例（对话框与拖放共用）。
func (s *ThumbGen) openVideoFile(ctx context.Context, video string) (*Source, error) {
	if err := checkMediaTools(); err != nil {
		return nil, err
	}
	if !isVideo(video) {
		return nil, fmt.Errorf("不支持的视频格式：%s", filepath.Ext(video))
	}
	dur, err := probeDuration(ctx, video)
	if err != nil {
		return nil, err
	}
	name := filepath.Base(video)
	w, h := probeSize(ctx, video)
	ratio := probeVideoRatio(ctx, video, dur*0.1)
	sess, err := s.newSession(KindVideo, video, name, nil, dur, probeStartTime(ctx, video))
	if err != nil {
		return nil, err
	}
	return &Source{
		ID:       sess.id,
		Kind:     KindVideo,
		Path:     video,
		Name:     name,
		Duration: dur,
		FPS:      probeFPS(ctx, video),
		Width:    w,
		Height:   h,
		Ratio:    ratio,
		Items:    []Item{},
	}, nil
}

// OpenPath 把拖入窗口的文件夹或视频文件作为来源（路径来自窗口拖放）。
func (s *ThumbGen) OpenPath(ctx context.Context, path string) (*Source, error) {
	st, err := os.Stat(path)
	if err != nil {
		return nil, fmt.Errorf("找不到拖入的路径：%s", filepath.Base(path))
	}
	if st.IsDir() {
		return s.openFolderDir(path)
	}
	if !isVideo(path) {
		if imageExts[strings.ToLower(filepath.Ext(path))] {
			return nil, fmt.Errorf("请拖入图片文件夹，而不是单张图片：%s", filepath.Base(path))
		}
		return nil, fmt.Errorf("只支持视频文件或图片文件夹：%s", filepath.Base(path))
	}
	return s.openVideoFile(ctx, path)
}

// newSession 记录新会话，并清掉旧会话的缓存（只保留当前来源）。
func (s *ThumbGen) newSession(kind SourceKind, path, name string, paths []string, dur, start float64) (*session, error) {
	base, err := s.cacheDir()
	if err != nil {
		return nil, err
	}
	sess := &session{
		id:    newID(),
		kind:  kind,
		path:  path,
		name:  name,
		paths: paths,
		dur:   dur,
		start: start,
	}
	sess.dir = filepath.Join(base, sess.id)
	if err := os.MkdirAll(sess.dir, 0o755); err != nil {
		return nil, err
	}
	s.mu.Lock()
	for id := range s.sessions {
		_ = os.RemoveAll(filepath.Join(base, id))
		delete(s.sessions, id)
	}
	s.sessions[sess.id] = sess
	s.mu.Unlock()
	return sess, nil
}

// session 按 ID 取会话。
func (s *ThumbGen) session(id string) (*session, error) {
	s.mu.Lock()
	sess := s.sessions[id]
	s.mu.Unlock()
	if sess == nil {
		return nil, fmt.Errorf("来源已失效，请重新选择")
	}
	return sess, nil
}

// Generate 生成缩略图并直接写入输出目录，返回结果（含实际保存路径）。
func (s *ThumbGen) Generate(ctx context.Context, req GenerateRequest) (*Result, error) {
	sess, err := s.session(req.SourceID)
	if err != nil {
		return nil, err
	}
	rows, cols := req.Rows, req.Cols
	if rows < 2 || rows > 6 {
		rows = 3
	}
	if cols < 2 || cols > 6 {
		cols = 3
	}
	n := rows * cols
	cells := req.Cells
	if len(cells) != n {
		cells = make([]Cell, n)
	}
	rects := make([]Rect, n)
	for i := range cells {
		rects[i] = cells[i].Rect
	}
	valid := true
	for _, r := range rects {
		if !validRect(r) {
			valid = false
			break
		}
	}
	if !valid {
		rects = equalRects(rows, cols)
	}
	rng := rand.New(rand.NewSource(time.Now().UnixNano()))

	var ps []placement
	switch sess.kind {
	case KindFolder:
		var picked []string
		if req.Mode == ModeManual {
			picked = make([]string, n)
			for i := range cells {
				if idx, err := strconv.Atoi(cells[i].ID); err == nil && idx >= 0 && idx < len(sess.paths) {
					picked[i] = sess.paths[idx]
				}
			}
			if !anyPath(picked) {
				picked = pickRandom(sess.paths, n, rng)
			} else {
				picked = fillEmpty(picked)
			}
		} else {
			picked = pickRandom(sess.paths, n, rng)
		}
		ps = zipPlacements(rects, picked)
	case KindVideo:
		if err := checkMediaTools(); err != nil {
			return nil, err
		}
		var times []float64
		if req.Mode == ModeManual {
			times = make([]float64, n)
			var grabbed []float64
			for i := range cells {
				if t := math.Round(cells[i].Time*10) / 10; t > 0 {
					times[i] = t
					grabbed = append(grabbed, t)
				}
			}
			if len(grabbed) == 0 {
				return nil, fmt.Errorf("请先在时间轴上抓取至少一帧")
			}
			k := 0
			for i := range times {
				if times[i] == 0 {
					times[i] = grabbed[k%len(grabbed)]
					k++
				}
				times[i] = clampTime(times[i], sess.dur)
			}
		} else {
			ts, err := randomTimes(sess.dur, n, rng)
			if err != nil {
				return nil, err
			}
			times = ts
		}
		files, err := extractFrames(ctx, sess.path, sess.start, times, filepath.Join(sess.dir, "frames"))
		if err != nil {
			return nil, err
		}
		ps = zipPlacements(rects, files)
	}

	outDir := req.OutputDir
	if outDir == "" {
		if sess.kind == KindVideo {
			outDir = filepath.Dir(sess.path)
		} else {
			outDir = sess.path
		}
	}
	if st, err := os.Stat(outDir); err != nil || !st.IsDir() {
		return nil, fmt.Errorf("输出文件夹不存在：%s", outDir)
	}

	// 画布宽固定 1080，高按「宫格比例」推导：格子比例 = 内容比例，画布比例 = (cols×ratio):rows
	ratio := req.CellRatio
	if ratio <= 0 || math.IsNaN(ratio) || math.IsInf(ratio, 0) {
		ratio = 1
	}
	canvasW := CanvasSize
	canvasH := int(math.Round(float64(canvasW) * float64(rows) / (float64(cols) * ratio)))
	if canvasH < 1 {
		canvasH = 1
	}
	img, err := buildLayout(ps, canvasW, canvasH)
	if err != nil {
		return nil, err
	}
	name := fmt.Sprintf("%s-%dx%d-%s.jpg", safeName(stem(sess.name)), rows, cols, time.Now().Format("20060102-150405"))
	dst := uniquePath(filepath.Join(outDir, name))
	f, err := os.Create(dst)
	if err != nil {
		return nil, err
	}
	if err := jpeg.Encode(f, img, &jpeg.Options{Quality: 92}); err != nil {
		f.Close()
		_ = os.Remove(dst)
		return nil, err
	}
	if err := f.Close(); err != nil {
		return nil, err
	}

	count := 0
	used := make([]Rect, len(ps))
	for i, p := range ps {
		used[i] = p.Rect
		if p.Path != "" {
			count++
		}
	}
	id := newID()
	s.mu.Lock()
	s.results[id] = dst
	s.mu.Unlock()

	return &Result{
		ID:         id,
		URL:        assetURL("/r/" + id + ".jpg"),
		Rows:       rows,
		Cols:       cols,
		Rects:      used,
		Width:      canvasW,
		Height:     canvasH,
		Count:      count,
		SourceName: sess.name,
		SavedPath:  dst,
	}, nil
}

// PickOutputDir 选择输出文件夹；取消返回空串（前端保持原值）。
func (s *ThumbGen) PickOutputDir(ctx context.Context) (string, error) {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent:      mygo.CallerWindow(ctx),
		Title:       "选择输出文件夹",
		ButtonLabel: "选择",
		Directory:   true,
	})
	if err != nil {
		if errors.Is(err, mygo.ErrCanceled) {
			return "", nil
		}
		return "", err
	}
	if len(paths) == 0 {
		return "", nil
	}
	return paths[0], nil
}

// FrameBase 返回视频帧预览的 URL 前缀（以 / 结尾），页面拼上毫秒数即可，如 "1200.jpg"。
func (s *ThumbGen) FrameBase(sourceID string) (string, error) {
	sess, err := s.session(sourceID)
	if err != nil {
		return "", err
	}
	if sess.kind != KindVideo {
		return "", fmt.Errorf("当前来源不是视频")
	}
	return assetURL("/f/" + sess.id + "/"), nil
}

// RevealResult 在资源管理器中定位刚生成的文件。
func (s *ThumbGen) RevealResult(resultID string) error {
	s.mu.Lock()
	p, ok := s.results[resultID]
	s.mu.Unlock()
	if !ok {
		return fmt.Errorf("结果已失效，请重新生成")
	}
	mygo.Shell.ShowItemInFolder(p)
	return nil
}

// serveThumb 处理自定义协议 thumb: 的请求。
// 路由：/s/<sessionID>/<index>.jpg 源图缩略图，/f/<sessionID>/<ms>.jpg 视频帧，/r/<resultID>.jpg 结果原图。
func (s *ThumbGen) serveThumb(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	// /r/<resultID>.jpg 是两段，/s|/f/<id>/<name>.jpg 是三段
	if len(parts) < 2 || len(parts) > 3 || !strings.HasSuffix(parts[len(parts)-1], ".jpg") {
		http.NotFound(w, r)
		return
	}
	name := strings.TrimSuffix(parts[len(parts)-1], ".jpg")
	switch parts[0] {
	case "s":
		if len(parts) != 3 {
			http.NotFound(w, r)
			return
		}
		idx, err := strconv.Atoi(name)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		sess, err := s.session(parts[1])
		if err != nil || idx < 0 || idx >= len(sess.paths) {
			http.NotFound(w, r)
			return
		}
		p, err := s.thumbnail(sess, idx)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		serveJPEG(w, r, p)
	case "f":
		if len(parts) != 3 {
			http.NotFound(w, r)
			return
		}
		ms, err := strconv.ParseInt(name, 10, 64)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		sess, err := s.session(parts[1])
		if err != nil || sess.kind != KindVideo {
			http.NotFound(w, r)
			return
		}
		p, err := s.videoFrame(sess, float64(ms)/1000)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		serveJPEG(w, r, p)
	case "r":
		s.mu.Lock()
		p, ok := s.results[name]
		s.mu.Unlock()
		if !ok {
			http.NotFound(w, r)
			return
		}
		serveJPEG(w, r, p)
	default:
		http.NotFound(w, r)
	}
}

// thumbnail 生成（或复用）源图的 360px 缩略图，缓存到会话目录。
func (s *ThumbGen) thumbnail(sess *session, index int) (string, error) {
	dst := filepath.Join(sess.dir, fmt.Sprintf("%d.jpg", index))
	if _, err := os.Stat(dst); err == nil {
		return dst, nil
	}
	img, err := openImage(sess.paths[index])
	if err != nil {
		return "", err
	}
	// 保留原始宽高比缩放到 360px 以内（不能裁成正方形，否则画布格子里的画面比例会失真）
	img = imaging.Fit(img, 360, 360, imaging.Lanczos)
	if err := os.MkdirAll(sess.dir, 0o755); err != nil {
		return "", err
	}
	tmp, err := os.CreateTemp(sess.dir, "thumb-*.jpg")
	if err != nil {
		return "", err
	}
	tmpName := tmp.Name()
	if err := imaging.Encode(tmp, img, imaging.JPEG, imaging.JPEGQuality(80)); err != nil {
		tmp.Close()
		_ = os.Remove(tmpName)
		return "", err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return "", err
	}
	if err := os.Rename(tmpName, dst); err != nil {
		_ = os.Remove(tmpName)
		if _, statErr := os.Stat(dst); statErr != nil {
			return "", err
		}
	}
	return dst, nil
}

// videoFrame 抽取（或复用）视频某时间点的预览帧，供时间轴选帧使用。
func (s *ThumbGen) videoFrame(sess *session, at float64) (string, error) {
	if err := checkMediaTools(); err != nil {
		return "", err
	}
	at = clampTime(at, sess.dur)
	// 保留毫秒精度：当前帧要精确到所选时间点，不按 0.1 秒取整
	at = math.Round(at*1000) / 1000
	dir := filepath.Join(sess.dir, "frames")
	dst := frameFile(dir, at)
	if _, err := os.Stat(dst); err == nil {
		return dst, nil
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	// 先写临时文件再改名，避免页面并发请求同一帧时读到写了一半的图片。
	tmp := dst + "." + strconv.FormatInt(time.Now().UnixNano(), 36) + ".jpg"
	if err := extractFrame(context.Background(), sess.path, at+sess.start, tmp); err != nil {
		return "", err
	}
	if err := os.Rename(tmp, dst); err != nil {
		_ = os.Remove(tmp)
		if _, statErr := os.Stat(dst); statErr != nil {
			return "", err
		}
	}
	return dst, nil
}

// serveJPEG 输出图片文件。
func serveJPEG(w http.ResponseWriter, r *http.Request, p string) {
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Cache-Control", "no-store")
	http.ServeFile(w, r, p)
}

// assetURL 按平台生成自定义协议可用的完整 URL。
func assetURL(p string) string {
	if runtime.GOOS == "windows" {
		// WebView2 把自定义协议映射到 http://<scheme>.localhost。
		return "http://thumb.localhost" + p
	}
	return "thumb://localhost" + p
}

// zipPlacements 把矩形与图片路径按格序配对。
func zipPlacements(rects []Rect, paths []string) []placement {
	ps := make([]placement, len(rects))
	for i, r := range rects {
		p := ""
		if i < len(paths) {
			p = paths[i]
		}
		ps[i] = placement{Rect: r, Path: p}
	}
	return ps
}

// anyPath 判断是否至少有一格放入了图片。
func anyPath(paths []string) bool {
	for _, p := range paths {
		if p != "" {
			return true
		}
	}
	return false
}

// clampTime 把时间点限制在视频时长的 2%~98% 区间。
func clampTime(t, dur float64) float64 {
	lo, hi := 0.02*dur, 0.98*dur
	if t < lo {
		t = lo
	}
	if t > hi {
		t = hi
	}
	return t
}

// stem 去掉文件扩展名。
func stem(name string) string {
	return strings.TrimSuffix(name, filepath.Ext(name))
}

// safeName 去掉文件名里的非法字符。
func safeName(name string) string {
	var b strings.Builder
	for _, r := range name {
		if strings.ContainsRune(`<>:"/\|?*`, r) || r < 32 {
			b.WriteRune('-')
			continue
		}
		b.WriteRune(r)
	}
	out := strings.Trim(b.String(), " .")
	if out == "" {
		out = "thumbnail"
	}
	return out
}

// uniquePath 在重名时追加 -1、-2……
func uniquePath(p string) string {
	if _, err := os.Stat(p); err != nil {
		return p
	}
	ext := filepath.Ext(p)
	base := strings.TrimSuffix(p, ext)
	for i := 1; ; i++ {
		cand := fmt.Sprintf("%s-%d%s", base, i, ext)
		if _, err := os.Stat(cand); err != nil {
			return cand
		}
	}
}

// newID 生成随机十六进制 ID。
func newID() string {
	b := make([]byte, 8)
	if _, err := cryptorand.Read(b); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 16)
	}
	return hex.EncodeToString(b)
}
