import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { onFileDrop } from "mygo-runtime";
import { events, type Mode, type Rect, type Source } from "./mygo";
import { api, errorMessage, type Result } from "./lib/api";
import GridPicker from "./components/GridPicker";
import SelectionGrid, { type Slot } from "./components/SelectionGrid";
import VideoPicker from "./components/VideoPicker";
import ResultView from "./components/ResultView";

const GRID_MIN = 2;
const GRID_MAX = 6;

const pad = (n: number) => String(n).padStart(2, "0");

const clock = (t: number) => {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  const d = Math.floor((t * 10) % 10);
  return `${pad(m)}:${pad(s)}.${d}`;
};

const fmtTime = (s: number) => `${pad(Math.floor(s / 60))}:${pad(Math.floor(s % 60))}`;

const dirOf = (p: string) => {
  const i = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
  return i > 0 ? p.slice(0, i) : p;
};

const stem = (name: string) => name.replace(/\.[^.]+$/, "");

const pct = (v: number) => `${v * 100}%`;

const equalRects = (rows: number, cols: number): Rect[] =>
  Array.from({ length: rows * cols }, (_, i) => ({
    x: (i % cols) / cols,
    y: Math.floor(i / cols) / rows,
    w: 1 / cols,
    h: 1 / rows,
  }));

const round1 = (v: number) => Math.round(v * 10) / 10;

const FolderIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7}>
    <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4l2 2h7A1.5 1.5 0 0 1 19 9.5v7A1.5 1.5 0 0 1 17.5 18h-13A1.5 1.5 0 0 1 3 16.5v-9Z" />
  </svg>
);

const VideoIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7}>
    <rect x="3.5" y="6" width="12" height="12" rx="2" />
    <path d="M15.5 10.5 20 8v8l-4.5-2.5" />
  </svg>
);

const GridIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6}>
    <rect x="3.5" y="3.5" width="17" height="17" rx="2" />
    <path d="M9.2 3.5v17M14.8 3.5v17M3.5 9.2h17M3.5 14.8h17" />
  </svg>
);

const Chevron = () => (
  <svg className="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
    <path d="m7 10 5 5 5-5" />
  </svg>
);

/** 来源选择菜单：图片文件夹 / 视频文件。 */
function SourceMenu({ onFolder, onVideo }: { onFolder: () => void; onVideo: () => void }) {
  return (
    <div className="popover" role="menu">
      <button role="menuitem" onClick={onFolder}>
        <FolderIcon />
        <span className="mtxt">
          <b>图片文件夹</b>
          <small>随机取图，或拖拽手动布局</small>
        </span>
      </button>
      <button role="menuitem" onClick={onVideo}>
        <VideoIcon />
        <span className="mtxt">
          <b>视频文件</b>
          <small>随机抽帧，或拖动时间轴选帧</small>
        </span>
      </button>
    </div>
  );
}

type Menu = { kind: "source" | "grid"; anchor: "sidebar" | "empty" } | null;

export default function App() {
  const [source, setSource] = useState<Source | null>(null);
  const [mode, setMode] = useState<Mode>("manual");
  const [rows, setRows] = useState(3);
  const [cols, setCols] = useState(3);
  const [rects, setRects] = useState<Rect[]>(() => equalRects(3, 3));
  const [slots, setSlots] = useState<Slot[]>(() => Array<Slot>(9).fill(null));
  // 随机模式的示例预览（每次换一批或换宫格时重新随机）
  const [randSlots, setRandSlots] = useState<Slot[]>([]);
  // 后端读不到比例时，用页面里第一张加载成功的图片反推
  const [measuredRatio, setMeasuredRatio] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [outputMode, setOutputMode] = useState<"source" | "custom">("source");
  const [customDir, setCustomDir] = useState("");
  const [menu, setMenu] = useState<Menu>(null);
  const [toast, setToast] = useState("");
  const [frameBase, setFrameBase] = useState("");
  const [playhead, setPlayhead] = useState(0);
  // 有文件（视频或文件夹）被拖到窗口上方时显示提示层
  const [dropping, setDropping] = useState(false);

  const toastTimer = useRef<number | undefined>(undefined);
  const resultRef = useRef<HTMLDivElement>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 2600);
  }, []);

  const cells = rows * cols;
  const video = source?.kind === "video";
  // 统一单元格比例：首格决定格子宽高，其余格比例不同也按首格排布（画面充满、超出裁切）。
  // 视频帧优先用页面实际解码出来的画面比例（旋转、元数据不准时也正确），其次才用后端探测值。
  const cellRatio = useMemo(() => {
    if (!source) return 1;
    const head = slots[0];
    if (head?.kind === "item") {
      const it = source.items.find((x) => x.id === head.id);
      if (it && it.width > 0 && it.height > 0) return it.width / it.height;
    }
    if (measuredRatio > 0) return measuredRatio;
    if (source.kind === "video") {
      if (source.ratio > 0) return source.ratio;
      return source.width > 0 && source.height > 0 ? source.width / source.height : 16 / 9;
    }
    if (source.ratio > 0) return source.ratio;
    const first = source.items.find((it) => it.width > 0 && it.height > 0);
    return first ? first.width / first.height : 1;
  }, [source, measuredRatio, slots]);
  // 画布比例由宫格与单元格比例推导，不再固定正方形
  const canvasAspect = (cols * cellRatio) / rows;
  const ratioLabel = cellRatio >= 1 ? `${cellRatio.toFixed(2)} : 1` : `1 : ${(1 / cellRatio).toFixed(2)}`;

  // 视频：用真实抽出来的一帧测量画面比例（旋转、元数据不准时也正确）
  useEffect(() => {
    if (!video || !source || !frameBase || source.duration <= 0) return;
    const img = new Image();
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        setMeasuredRatio(img.naturalWidth / img.naturalHeight);
      }
    };
    img.src = `${frameBase}${Math.round(source.duration * 100)}.jpg`;
  }, [video, source, frameBase]);
  // 图片文件夹：默认存入该文件夹内；视频：默认存到视频所在目录
  const outputDir = outputMode === "custom" ? customDir : source ? (source.kind === "folder" ? source.path : dirOf(source.path)) : "";
  const canGenerate = !!source && !!outputDir && !busy;
  const filled = slots.filter(Boolean).length;
  const itemsById = useMemo(() => {
    const map = new Map<string, Source["items"][number]>();
    source?.items.forEach((it) => map.set(it.id, it));
    return map;
  }, [source]);

  const frameSlot = useCallback(
    (t: number): Slot => ({
      kind: "frame",
      time: t,
      url: `${frameBase}${Math.round(t * 1000)}.jpg`,
    }),
    [frameBase],
  );

  const resetForSource = useCallback(
    (src: Source) => {
      setRects(equalRects(rows, cols));
      setSlots(Array<Slot>(rows * cols).fill(null));
      setResult(null);
      setError("");
      setMeasuredRatio(0);
      setPlayhead(src.kind === "video" ? round1(src.duration * 0.1) : 0);
    },
    [rows, cols],
  );

  const openFolder = useCallback(async () => {
    setMenu(null);
    try {
      const src = await api.openFolder();
      if (!src) return;
      setSource(src);
      setFrameBase("");
      setMode("manual");
      resetForSource(src);
      showToast(`已选择文件夹：${src.name}（${src.count} 张图片）`);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [resetForSource, showToast]);

  const openVideo = useCallback(async () => {
    setMenu(null);
    try {
      const src = await api.openVideo();
      if (!src) return;
      setSource(src);
      setMode("manual");
      resetForSource(src);
      setFrameBase(await api.frameBase(src.id));
      showToast(`已选择视频：${src.name}（${fmtTime(src.duration)}）· 拖动播放头选帧`);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [resetForSource, showToast]);

  // 去除当前来源：回到未选择状态，清空已放置的图片与结果
  const clearSource = useCallback(() => {
    setSource(null);
    setFrameBase("");
    setResult(null);
    setPlayhead(0);
    setSlots(Array<Slot>(rows * cols).fill(null));
    setError("");
    showToast("已去除当前来源");
  }, [rows, cols, showToast]);

  // 拖放选择来源：窗口收到拖入的文件夹或视频文件（路径由运行时提供）
  const openDropped = useCallback(async (path: string) => {
    try {
      const src = await api.openPath(path);
      if (!src) return;
      setSource(src);
      setMode("manual");
      resetForSource(src);
      if (src.kind === "video") {
        setFrameBase(await api.frameBase(src.id));
        showToast(`已选择视频：${src.name}（${fmtTime(src.duration)}）· 拖动播放头选帧`);
      } else {
        setFrameBase("");
        showToast(`已选择文件夹：${src.name}（${src.count} 张图片）`);
      }
    } catch (err) {
      const msg = errorMessage(err);
      setError(msg);
      showToast(msg);
    }
  }, [resetForSource, showToast]);

  // 应用菜单（文件 → 打开图片文件夹 / 打开视频）与界面按钮走同一套逻辑
  useEffect(() => events.menuAction.on((action) => {
    if (action === "open-folder") void openFolder();
    else if (action === "open-video") void openVideo();
  }), [openFolder, openVideo]);

  useEffect(() => onFileDrop(({ paths }) => {
    const first = paths[0];
    if (first) void openDropped(first);
  }), [openDropped]);

  // 拖动文件经过窗口时给出提示；离开或松手后收起
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setDropping(true);
    };
    const over = (e: DragEvent) => {
      if (hasFiles(e)) setDropping(true);
    };
    // dragleave 时 dataTransfer.types 可能为空，这里只按进出次数收放
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDropping(false);
    };
    const reset = () => {
      depth = 0;
      setDropping(false);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", reset);
    window.addEventListener("dragend", reset);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", reset);
      window.removeEventListener("dragend", reset);
    };
  }, []);

  // 点击其他位置或按 Esc 关闭弹出菜单
  useEffect(() => {
    if (!menu) return;
    const down = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest(".popover") || t.closest("[data-popover-trigger]")) return;
      setMenu(null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key);
    };
  }, [menu]);

  const toggleMenu = (kind: "source" | "grid", anchor: "sidebar" | "empty") => {
    setMenu((cur) => (cur && cur.kind === kind && cur.anchor === anchor ? null : { kind, anchor }));
  };

  const applyGrid = useCallback(
    (r: number, c: number) => {
      if (r < GRID_MIN || c < GRID_MIN || r > GRID_MAX || c > GRID_MAX) return;
      if (r === rows && c === cols) return;
      setRows(r);
      setCols(c);
      setRects(equalRects(r, c));
      setSlots((prev) => Array.from({ length: r * c }, (_, i) => prev[i] ?? null));
      setResult(null);
    },
    [rows, cols],
  );

  const commitGrid = useCallback(() => {
    setMenu(null);
    showToast(`当前宫格：${rows} × ${cols} · ${rows * cols} 格`);
  }, [rows, cols, showToast]);

  const changeMode = (m: Mode) => {
    setMode(m);
    setResult(null);
    setError("");
  };

  const pickOutputDir = async () => {
    try {
      const dir = await api.pickOutputDir();
      if (dir) {
        setCustomDir(dir);
        showToast(`输出文件夹：${dir}`);
      }
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const setSlotAt = (index: number, slot: Slot) => {
    setSlots((prev) => {
      const next = prev.slice();
      if (slot && slot.kind === "item") {
        const prevIndex = next.findIndex((s) => s?.kind === "item" && s.id === slot.id);
        if (prevIndex >= 0) next[prevIndex] = null;
      }
      next[index] = slot;
      return next;
    });
    setResult(null);
  };

  const removeSlot = (index: number) => {
    setSlots((prev) => {
      const next = prev.slice();
      next[index] = null;
      return next;
    });
    setResult(null);
  };

  const dropPayload = (payload: string, target: number) => {
    if (payload.startsWith("item:")) {
      const item = itemsById.get(payload.slice(5));
      if (item) setSlotAt(target, { kind: "item", id: item.id, name: item.name, url: item.url });
    } else if (payload.startsWith("cell:")) {
      const from = Number(payload.slice(5));
      setSlots((prev) => {
        const next = prev.slice();
        const tmp = next[target] ?? null;
        next[target] = next[from] ?? null;
        next[from] = tmp;
        return next;
      });
      setResult(null);
    } else if (payload.startsWith("frame:")) {
      setSlotAt(target, frameSlot(Number(payload.slice(6))));
    }
  };

  const clearLayout = () => {
    setSlots(Array<Slot>(cells).fill(null));
    setResult(null);
    showToast("已清空布局");
  };

  const resetRects = () => {
    setRects(equalRects(rows, cols));
    setResult(null);
    showToast("已重置为等分格子");
  };

  // 随机模式的示例预览：按当前宫格随机取一批图/帧，供生成前参考
  const reshufflePreview = useCallback(() => {
    if (!source) {
      setRandSlots([]);
      return;
    }
    if (source.kind === "video") {
      const d = source.duration;
      setRandSlots(Array.from({ length: rows * cols }, () =>
        frameSlot(round1(0.02 * d + Math.random() * 0.96 * d))));
    } else {
      const items = source.items;
      setRandSlots(Array.from({ length: rows * cols }, () => {
        const it = items[Math.floor(Math.random() * items.length)]!;
        return { kind: "item" as const, id: it.id, name: it.name, url: it.url };
      }));
    }
  }, [source, rows, cols, frameSlot]);

  useEffect(() => {
    if (mode === "random") reshufflePreview();
  }, [mode, reshufflePreview]);

  const randomFill = () => {
    if (!source) return;
    if (video) {
      setSlots((prev) => prev.map((slot) => {
        if (slot) return slot;
        const t = round1(0.02 * source.duration + Math.random() * 0.96 * source.duration);
        return frameSlot(t);
      }));
    } else {
      const pool = [...source.items].sort(() => Math.random() - 0.5);
      setSlots(Array.from({ length: cells }, (_, i) => {
        const it = pool[i % pool.length]!;
        return { kind: "item" as const, id: it.id, name: it.name, url: it.url };
      }));
    }
    setResult(null);
    showToast(`已随机填充 ${cells} 格`);
  };

  // 图片：只填空格，优先取尚未放入布局的图片，避免与已有格子重复
  const fillItemsRandom = () => {
    if (!source || video) return;
    const miss = slots.filter((s) => !s).length;
    if (miss === 0) {
      showToast("所有格子已填满，可先清空布局");
      return;
    }
    const used = new Set(slots.flatMap((s) => (s?.kind === "item" ? [s.id] : [])));
    const fresh = source.items.filter((it) => !used.has(it.id));
    const pool = fresh.length > 0 ? fresh : [...source.items];
    pool.sort(() => Math.random() - 0.5);
    let k = 0;
    setSlots(slots.map((slot) => {
      if (slot) return slot;
      const it = pool[k++ % pool.length]!;
      return { kind: "item" as const, id: it.id, name: it.name, url: it.url };
    }));
    setResult(null);
    showToast(`已随机填入 ${miss} 格`);
  };

  const placeFirstEmpty = (id: string) => {
    const item = itemsById.get(id);
    if (!item) return;
    const index = slots.findIndex((s) => s === null);
    if (index < 0) {
      showToast("所有格子已填满，可先清空布局");
      return;
    }
    setSlotAt(index, { kind: "item", id: item.id, name: item.name, url: item.url });
    showToast(`已放入第 ${index + 1} 格`);
  };

  const grabFrame = () => {
    if (!source || !video) return;
    const index = slots.findIndex((s) => s === null);
    if (index < 0) {
      showToast("所有格子已填满，可先清空布局");
      return;
    }
    setSlotAt(index, frameSlot(playhead));
    showToast(`已抓取 ${clock(playhead)} 到第 ${index + 1} 格`);
  };

  const fillFramesRandom = () => {
    if (!source) return;
    setSlots((prev) => prev.map((slot) => {
      if (slot) return slot;
      const t = round1(0.02 * source.duration + Math.random() * 0.96 * source.duration);
      return frameSlot(t);
    }));
    setResult(null);
    showToast("已随机填满剩余格");
  };

  const generate = async () => {
    if (!source || !outputDir || busy) {
      if (source && !outputDir) showToast("请先选择输出文件夹");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await api.generate({
        sourceId: source.id,
        mode,
        rows,
        cols,
        cells: slots.map((s, i) => ({
          id: s?.kind === "item" ? s.id : "",
          time: s?.kind === "frame" ? s.time : 0,
          rect: rects[i] ?? { x: 0, y: 0, w: 0, h: 0 },
        })),
        outputDir,
        cellRatio,
      });
      if (!res) return;
      setResult(res);
      showToast(`已生成并写入 ${res.savedPath}`);
      requestAnimationFrame(() => resultRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
    } catch (err) {
      const msg = errorMessage(err);
      setError(msg);
      showToast(msg);
    } finally {
      setBusy(false);
    }
  };

  const reveal = async () => {
    if (!result) return;
    try {
      await api.revealResult(result.id);
    } catch (err) {
      showToast(errorMessage(err));
    }
  };

  const markers = slots.flatMap((s) => (s?.kind === "frame" ? [s.time] : []));

  const mainTitle = !source
    ? "选择图片"
    : video
      ? mode === "manual" ? "视频选帧布局" : "视频抽帧预览"
      : mode === "manual" ? "布局与图片" : "文件夹预览";
  const mainSub = !source
    ? "选择一个图片文件夹或视频文件作为来源，也可以直接把文件夹或视频拖进窗口"
    : video
      ? mode === "manual"
        ? `${source.name} · 拖动播放头选帧，共 ${cells} 格`
        : `${source.name} · 时长 ${fmtTime(source.duration)}`
      : mode === "manual"
        ? `${rows}×${cols} · 共 ${cells} 格，图库 ${source.count} 张，拖拽安排顺序`
        : `共 ${source.count} 张，随机模式无需手动选择`;

  const modeHint = video
    ? mode === "manual"
      ? "拖动播放头选帧，抓取到格子后再生成。"
      : "视频随机抽帧：每次生成在时长内随机取帧，结果不同。"
    : mode === "manual"
      ? "从图库拖拽图片到格子，拖动分隔线调整格子尺寸。"
      : `每次生成都会从${source ? ` ${source.count} 张图片` : "来源"}中随机抽取 ${cells} 张并按 ${rows}×${cols} 排列。`;

  const statusLeft = !source
    ? "尚未选择来源"
    : !outputDir
      ? "输出位置未设置"
      : mode === "manual"
        ? `已放入 ${filled}/${cells} 格`
        : video ? "随机抽帧模式" : "随机取图模式";
  const statusRight = !source
    ? "—"
    : !outputDir
      ? "请选择文件夹"
      : mode === "manual"
        ? video
          ? `已抓取 ${filled} 帧`
          : filled < cells ? "空格循环填充" : `${rows}×${cols}`
        : `${cells} 格`;

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <strong>缩略图生成器</strong>
          <span>ThumbGen</span>
        </div>

        <div className="field">
          <label>来源</label>
          <button
            className={menu?.kind === "source" && menu.anchor === "sidebar" ? "btn open" : "btn"}
            data-popover-trigger
            aria-haspopup="menu"
            aria-expanded={menu?.kind === "source" && menu.anchor === "sidebar"}
            onClick={() => toggleMenu("source", "sidebar")}
          >
            <FolderIcon />
            <span className="grow">选择来源</span>
            <Chevron />
          </button>
          {menu?.kind === "source" && menu.anchor === "sidebar" && (
            <SourceMenu onFolder={() => void openFolder()} onVideo={() => void openVideo()} />
          )}
          {source && (
            <div className="source-card">
              <button className="card-x" title="去除选择" aria-label="去除选择" onClick={clearSource}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                  <path d="M6 6l12 12M18 6 6 18" />
                </svg>
              </button>
              <div className="row1">
                <span className="kind">{video ? <VideoIcon /> : <FolderIcon />}</span>
                <span className="name">{source.name}</span>
              </div>
              <span className="meta">
                {video ? `视频 · 时长 ${fmtTime(source.duration)}` : `图片文件夹 · ${source.count} 张图片`}
              </span>
              <span className="path" title={source.path}>
                {source.path}
              </span>
              <button className="change" data-popover-trigger onClick={() => toggleMenu("source", "sidebar")}>
                更换来源
              </button>
            </div>
          )}
        </div>

        <div className="field">
          <label>宫格</label>
          <button
            className={menu?.kind === "grid" ? "btn open" : "btn"}
            data-popover-trigger
            aria-haspopup="menu"
            aria-expanded={menu?.kind === "grid"}
            onClick={() => toggleMenu("grid", "sidebar")}
          >
            <GridIcon />
            <span className="grow">
              {rows} × {cols} · {cells} 格
            </span>
            <Chevron />
          </button>
          {menu?.kind === "grid" && (
            <div className="popover grid-menu" role="menu">
              <GridPicker rows={rows} cols={cols} onPick={applyGrid} onCommit={commitGrid} />
            </div>
          )}
          <p className="hint">点击或拖选行 × 列（2×2 ~ 6×6），生成前可再调比例。</p>
        </div>

        <div className="field">
          <label>模式</label>
          <div className="seg">
            <button className={mode === "random" ? "on" : ""} onClick={() => changeMode("random")}>
              随机
            </button>
            <button className={mode === "manual" ? "on" : ""} onClick={() => changeMode("manual")}>
              选择
            </button>
          </div>
          <p className="hint">{modeHint}</p>
        </div>

        <div className="field">
          <label>输出位置</label>
          <div className="seg">
            <button className={outputMode === "source" ? "on" : ""} onClick={() => setOutputMode("source")}>
              {video ? "与来源同目录" : "存入来源文件夹"}
            </button>
            <button
              className={outputMode === "custom" ? "on" : ""}
              onClick={() => {
                setOutputMode("custom");
                if (!customDir) showToast("请选择一个输出文件夹");
              }}
            >
              自定义文件夹
            </button>
          </div>
          <div className="out-row">
            <span className={outputDir ? "out-path" : "out-path unset"} title={outputDir}>
              {outputDir || (source ? "未选择输出文件夹" : "尚未选择来源")}
            </span>
            {outputMode === "custom" && (
              <button className="chip-btn" onClick={() => void pickOutputDir()}>
                选择…
              </button>
            )}
          </div>
          <p className={source && !outputDir ? "hint warn" : "hint"}>
            {!source
              ? "图片文件夹默认存入该文件夹内，视频默认存到所在目录，也可另选一个文件夹。"
              : !outputDir
                ? "请先选择输出文件夹，生成前不会写入任何文件。"
                : `直接写入：${stem(source.name)}-${rows}x${cols}-时间戳.jpg`}
          </p>
        </div>

        <button className={busy ? "btn primary busy" : "btn primary"} disabled={!canGenerate} onClick={() => void generate()}>
          <span className="spin" />
          <span>{busy ? "生成中…" : "生成缩略图"}</span>
        </button>
        {error && <p className="hint warn">{error}</p>}

        <div className="status">
          <span>{statusLeft}</span>
          <span>
            <b>{statusRight}</b>
          </span>
        </div>
      </aside>

      <main>
        <div className="main-head">
          <div className="titles">
            <h2>{mainTitle}</h2>
            <p>{mainSub}</p>
          </div>
          {source && mode === "manual" && (
            <div className="actions">
              <button className="chip-btn" onClick={randomFill}>
                随机填充
              </button>
              {!video && (
                <button className="chip-btn" onClick={fillItemsRandom}>
                  随机填满剩余格
                </button>
              )}
              <button className="chip-btn" onClick={clearLayout}>
                清空布局
              </button>
            </div>
          )}
          {source && mode === "random" && (
            <div className="actions">
              <button className="chip-btn" onClick={reshufflePreview}>
                换一批预览
              </button>
            </div>
          )}
        </div>

        <div className="stage">
          {!source ? (
            <div className="empty">
              <div className="art">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
                  <rect x="3" y="4.5" width="18" height="15" rx="2" />
                  <path d="M3 9h18M9 9v10.5M15 9v10.5" />
                  <circle cx="6" cy="6.8" r=".9" fill="currentColor" stroke="none" />
                </svg>
              </div>
              <h3>开始制作缩略图</h3>
              <p>支持图片文件夹（随机取图 / 手动布局）与单个视频文件（随机抽帧 / 拖动时间轴选帧），自由拖选宫格、拖拽排序并调整格子比例。也可以把文件夹或视频直接拖进窗口。</p>
              <div className="cta">
                <button className="btn" data-popover-trigger onClick={() => toggleMenu("source", "empty")}>
                  <FolderIcon />
                  选择来源
                </button>
                {menu?.kind === "source" && menu.anchor === "empty" && (
                  <SourceMenu onFolder={() => void openFolder()} onVideo={() => void openVideo()} />
                )}
              </div>
            </div>
          ) : (
            <>
              {video && mode === "manual" && (
                <VideoPicker
                  duration={source.duration}
                  fps={source.fps}
                  aspect={cellRatio}
                  frameBase={frameBase}
                  playhead={playhead}
                  markers={markers}
                  onPlayhead={setPlayhead}
                  onGrab={grabFrame}
                  onFillRandom={fillFramesRandom}
                />
              )}

              {mode === "random" && (
                <div className="info-card">
                  <span className="ic">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7}>
                      <path d="M5 5h14v14H5z" />
                      <path d="M9 9.5v5l4-2.5-4-2.5Z" fill="currentColor" stroke="none" />
                    </svg>
                  </span>
                  <div>
                    <strong>{video ? "视频随机抽帧" : "随机取图"}</strong>
                    <p>
                      {video ? (
                        <>
                          生成时在 <b>{clock(0.02 * source.duration)} ~ {clock(0.98 * source.duration)}</b> 区间内随机抽取 <b>{cells}</b> 个时间点，用 ffmpeg 抽帧后按 {rows}×{cols} 拼图；每次生成结果不同。
                        </>
                      ) : (
                        <>
                          每次生成都会从该文件夹的 <b>{source.count}</b> 张图片中随机抽取 <b>{cells}</b> 张（不足时循环填充），并随机排列位置。
                        </>
                      )}
                    </p>
                  </div>
                </div>
              )}

              {mode === "manual" && (
                <section className="layout-sec">
                  <div className="sec-head">
                    <h3>{video ? "帧布局" : "布局画布"}</h3>
                    <span>
                      {rows}×{cols} · 画面 {ratioLabel} · 拖动分隔线只改相邻两格，{video ? "拖动格子可交换帧" : "从图库拖入图片"}
                    </span>
                  </div>
                  <SelectionGrid
                    rects={rects}
                    slots={slots}
                    video={!!video}
                    canvasAspect={canvasAspect}
                    emptyHint={video ? "拖动播放头后点「抓取当前帧」" : "从下方图库拖动图片到这里"}
                    onRectsChange={setRects}
                    onDropPayload={dropPayload}
                    onRemove={removeSlot}
                    onReset={resetRects}
                  />
                </section>
              )}

              {mode === "random" && (
                <section className="layout-sec">
                  <div className="sec-head">
                    <h3>随机预览</h3>
                    <span>
                      {rows}×{cols} · 示例排列，生成时会重新随机取{ video ? "帧" : "图"}
                    </span>
                  </div>
                  <div className="live-preview">
                    <div className="lp-frame" style={{ aspectRatio: String(canvasAspect) }}>
                      {randSlots.map((slot, i) => {
                        const r = equalRects(rows, cols)[i]!;
                        return (
                          <div
                            key={i}
                            className="lp-cell"
                            style={{ left: pct(r.x), top: pct(r.y), width: pct(r.w), height: pct(r.h) }}
                          >
                            {slot && <img src={slot.url} alt="" draggable={false} />}
                          </div>
                        );
                      })}
                    </div>
                    <div className="lp-cap">
                      <b>生成预览</b>
                      <span>1080 × {Math.round(1080 / canvasAspect)} · JPEG</span>
                    </div>
                  </div>
                </section>
              )}

              {!video && (
                <div className={mode === "manual" ? "grid" : "grid dim"}>
                  {source.items.map((item) => {
                    const used = slots.some((s) => s?.kind === "item" && s.id === item.id);
                    return (
                      <div
                        key={item.id}
                        className={used ? "tile in-layout" : "tile"}
                        draggable={mode === "manual"}
                        onDragStart={(e) => {
                          e.dataTransfer.setData("text/plain", `item:${item.id}`);
                          e.dataTransfer.effectAllowed = "copy";
                        }}
                        onClick={() => {
                          if (mode === "manual") placeFirstEmpty(item.id);
                        }}
                      >
                        <img
                          className="ph"
                          src={item.url}
                          alt={item.name}
                          draggable={false}
                          onLoad={(e) => {
                            if (measuredRatio > 0) return;
                            const el = e.currentTarget;
                            if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                              setMeasuredRatio(el.naturalWidth / el.naturalHeight);
                            }
                          }}
                        />
                        <span className="name">{item.name}</span>
                        <span className="used">已放入</span>
                      </div>
                    );
                  })}
                </div>
              )}

              {result && (
                <div ref={resultRef}>
                  <ResultView result={result} onAgain={() => void generate()} onReveal={() => void reveal()} />
                </div>
              )}
            </>
          )}
        </div>
      </main>

      <div className={dropping ? "drop-overlay show" : "drop-overlay"} aria-hidden={!dropping}>
        <div className="do-card">
          <span className="do-icon">
            <FolderIcon />
          </span>
          <b>松开以选择来源</b>
          <span>支持图片文件夹与视频文件</span>
        </div>
      </div>

      <div className={toast ? "toast show" : "toast"}>{toast}</div>
    </div>
  );
}