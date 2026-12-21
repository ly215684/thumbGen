import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

/** 时间轴缩略预览每格最小宽度（px）；格子实际宽高按视频比例计算，不裁切画面 */
const MIN_CELL = 24;
/** 视口两侧额外预取的格子数，滚动时不留空白 */
const FRAME_BUFFER = 12;
/** ffprobe 读不到帧率时的兜底值（只用于播放头吸附） */
const DEFAULT_FPS = 30;

interface Props {
  duration: number;
  /** 视频帧率 */
  fps: number;
  /** 视频显示宽高比（宽 / 高），用于让预览与时间轴格子不裁切画面 */
  aspect: number;
  /** 帧预览 URL 前缀（以 / 结尾），由 Go 按平台生成 */
  frameBase: string;
  playhead: number;
  /** 已抓取的时间点，时间轴上以绿色刻度标出 */
  markers: number[];
  onPlayhead: (t: number) => void;
  onGrab: () => void;
  onFillRandom: () => void;
}

const pad = (n: number) => String(n).padStart(2, "0");

const clock = (t: number) => {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  const d = Math.floor((t * 10) % 10);
  return `${pad(m)}:${pad(s)}.${d}`;
};

/** 时间轴选帧：拖动播放头选时间点，抓取到布局格子。 */
export default function VideoPicker({
  duration,
  fps: sourceFPS,
  aspect,
  frameBase,
  playhead,
  markers,
  onPlayhead,
  onGrab,
  onFillRandom,
}: Props) {
  const timelineRef = useRef<HTMLDivElement>(null);
  // 内容实际像素宽度，scrub 时用它把鼠标位置换算成时间
  const contentWidthRef = useRef(0);
  // 播放头实时移动，预览帧按需抽帧，稍作延迟避免频繁调用 ffmpeg
  const [shown, setShown] = useState(playhead);
  // 已解码完成的那一帧的时间：时间码始终与画面一致，不出现「新时间配旧画面」
  const [loadedTime, setLoadedTime] = useState(playhead);
  const [trackWidth, setTrackWidth] = useState(0);
  // 时间轴可见高度，用来按视频比例算每格宽度（等高不裁切）
  const [trackHeight, setTrackHeight] = useState(0);
  // 时间轴横向滚动位置：只渲染可视范围（含预取）内的帧
  const [viewLeft, setViewLeft] = useState(0);

  const fps = sourceFPS > 0 ? sourceFPS : DEFAULT_FPS;

  useEffect(() => {
    const el = timelineRef.current;
    if (!el) return;
    const update = () => {
      setTrackWidth(el.clientWidth);
      setTrackHeight(el.clientHeight);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const id = setTimeout(() => setShown(playhead), 90);
    return () => clearTimeout(id);
  }, [playhead]);

  // 换了来源后，时间码等第一帧真正加载完再更新
  useEffect(() => {
    setLoadedTime(playhead);
  }, [frameBase]);

  // 每秒一格：格子数 = 时长（秒），格子宽高按视频比例（等高撑开），超出可视宽度横向滚动
  const frameCount = duration > 0 ? Math.max(1, Math.ceil(duration)) : 0;
  const cellWidth = trackHeight > 0 ? Math.max(MIN_CELL, Math.round(trackHeight * aspect)) : MIN_CELL;
  const contentWidth = frameCount * cellWidth;
  contentWidthRef.current = contentWidth;

  // 打开视频（时长/帧率变化）时，把播放头位置滚到可视区中间
  useEffect(() => {
    const el = timelineRef.current;
    if (!el || contentWidth <= 0 || duration <= 0) return;
    const target = Math.max(0, (playhead / duration) * contentWidth - el.clientWidth / 2);
    el.scrollLeft = target;
    setViewLeft(target);
  }, [duration, fps, contentWidth]);

  // 播放头吸附到帧边界，保证抽到的就是该帧
  const snap = (t: number) => {
    const v = Math.min(duration, Math.max(0, Math.round(t * fps) / fps));
    return Math.round(v * 1000) / 1000;
  };

  const scrub = (clientX: number) => {
    const el = timelineRef.current;
    if (!el || duration <= 0 || contentWidthRef.current <= 0) return;
    const r = el.getBoundingClientRect();
    const x = clientX - r.left + el.scrollLeft;
    const p = Math.min(1, Math.max(0, x / contentWidthRef.current));
    onPlayhead(snap(p * duration));
  };

  const onPointerDown = (e: ReactPointerEvent) => {
    e.preventDefault();
    scrub(e.clientX);
    const move = (ev: PointerEvent) => {
      // 拖到时间轴边缘时自动横向滚动，便于选到更远的时间点
      const el = timelineRef.current;
      if (el) {
        const r = el.getBoundingClientRect();
        if (ev.clientX > r.right - 16) el.scrollLeft += 24;
        else if (ev.clientX < r.left + 16) el.scrollLeft -= 24;
      }
      scrub(ev.clientX);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const pct = Math.min(1, Math.max(0, duration > 0 ? playhead / duration : 0));
  const previewURL = frameBase ? `${frameBase}${Math.round(shown * 1000)}.jpg` : "";

  // 只渲染可视范围内的格子（含两侧预取），长视频也不会生成上万个节点
  const stripCells = useMemo(() => {
    if (!frameBase || duration <= 0 || frameCount <= 0 || trackWidth <= 0) return [];
    const from = Math.max(0, Math.floor(viewLeft / cellWidth) - FRAME_BUFFER);
    const to = Math.min(frameCount - 1, Math.ceil((viewLeft + trackWidth) / cellWidth) + FRAME_BUFFER);
    const cells: { i: number; time: number; left: number; width: number; url: string }[] = [];
    for (let i = from; i <= to; i++) {
      const t = Math.min(duration, i + 0.5);
      cells.push({
        i,
        time: t,
        left: i * cellWidth,
        width: cellWidth,
        url: `${frameBase}${Math.round(t * 1000)}.jpg`,
      });
    }
    return cells;
  }, [frameBase, duration, frameCount, cellWidth, viewLeft, trackWidth]);

  return (
    <section className="layout-sec">
      <div className="sec-head">
        <h3>拖动视频选帧</h3>
        <span>拖动播放头到需要的时间点，抓取到下一个空格</span>
      </div>
      <div className="video-row">
        <div
          className="video-preview"
          style={{ aspectRatio: String(aspect) }}
          draggable
          title="把当前帧拖到格子"
          onDragStart={(e) => {
            e.dataTransfer.setData("text/plain", `frame:${playhead}`);
            e.dataTransfer.effectAllowed = "copy";
          }}
        >
          {previewURL && (
            <img
              className="vp-ph"
              src={previewURL}
              alt="当前帧"
              draggable={false}
              onLoad={() => setLoadedTime(shown)}
            />
          )}
          <span className="vp-badge">当前帧</span>
          <span className="vp-time">{clock(loadedTime)}</span>
        </div>
        <div className="video-side">
          <div className="timeline" ref={timelineRef} onPointerDown={onPointerDown}
            onScroll={(e) => setViewLeft((e.currentTarget as HTMLDivElement).scrollLeft)}>
            <div className="strip-inner" style={{ width: `${contentWidth}px` }}>
              <div className="strip">
                {stripCells.map((cell) => (
                  <div
                    key={cell.i}
                    className="strip-cell"
                    title={`${clock(cell.time)} · 第 ${cell.i + 1} 秒`}
                    style={{ left: `${cell.left}px`, width: `${cell.width}px`, backgroundImage: `url("${cell.url}")` }}
                  />
                ))}
              </div>
              <div className="fill" style={{ width: `${pct * contentWidth}px` }} />
              {markers.map((t, i) => (
                <div
                  key={`${t}-${i}`}
                  className="marker"
                  title={clock(t)}
                  style={{ left: `${duration > 0 ? Math.min(1, t / duration) * contentWidth : 0}px` }}
                />
              ))}
              <div className="playhead" style={{ left: `${pct * contentWidth}px` }} />
            </div>
          </div>
          <div className="tl-labels">
            <span>00:00</span>
            <span>{clock(duration).slice(0, 5)}</span>
          </div>
          <div className="video-actions">
            <button className="btn" onClick={onGrab}>
              抓取当前帧
            </button>
            <button className="chip-btn" onClick={onFillRandom}>
              随机填满剩余格
            </button>
          </div>
          <p className="hint">
            拖动时间轴上的播放头选帧，点「抓取当前帧」放入下一个空格；也可以把左侧当前帧直接拖进某个格子。格子里的帧按时间点标注，可拖动交换或 ✕ 移除。
          </p>
        </div>
      </div>
    </section>
  );
}