import { useMemo, useRef, type PointerEvent as ReactPointerEvent } from "react";
import type { Rect } from "../mygo";

/** 一格的内容：文件夹图片、视频帧或空位。 */
export type Slot =
  | { kind: "item"; id: string; name: string; url: string }
  | { kind: "frame"; time: number; url: string }
  | null;

interface Props {
  rects: Rect[];
  slots: Slot[];
  /** 视频来源时在格内显示时间码 */
  video: boolean;
  /** 画布宽高比：由宫格与首格图片比例推导 */
  canvasAspect: number;
  emptyHint: string;
  onRectsChange: (next: Rect[]) => void;
  /** 拖动结束后把 dataTransfer 的内容交给上层处理 */
  onDropPayload: (payload: string, target: number) => void;
  onRemove: (index: number) => void;
  onReset: () => void;
}

interface Divider {
  key: string;
  axis: "v" | "h";
  a: number;
  b: number;
  pos: number;
  start: number;
  len: number;
}

const MIN_SIZE = 0.06;
const EPS = 0.004;
const MIN_OVERLAP = 0.03;

const pct = (v: number) => `${v * 100}%`;

/** 夹取拖动结果，并保证起始位置始终可用：点下不动时不产生任何跳变。 */
const clampDrag = (v: number, lo: number, hi: number, origin: number) =>
  Math.max(Math.min(lo, origin), Math.min(Math.max(hi, origin), v));

const clock = (t: number) => {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  const d = Math.floor((t * 10) % 10);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${d}`;
};

/** 空格按原位置用已放入的内容循环补齐，与生成结果一致。 */
export function fillSlots(slots: Slot[]): Slot[] {
  const used = slots.filter((s): s is NonNullable<Slot> => s !== null);
  if (used.length === 0) return slots.slice();
  let k = 0;
  return slots.map((s) => s ?? used[k++ % used.length]!);
}

/** 按相邻两格生成分隔线。 */
function buildDividers(rects: Rect[]): Divider[] {
  const out: Divider[] = [];
  for (let a = 0; a < rects.length; a++) {
    for (let b = a + 1; b < rects.length; b++) {
      const A = rects[a]!;
      const B = rects[b]!;
      if (Math.abs(A.x + A.w - B.x) < EPS) {
        const top = Math.max(A.y, B.y);
        const bottom = Math.min(A.y + A.h, B.y + B.h);
        if (bottom - top > MIN_OVERLAP) {
          out.push({ key: `v${a}-${b}`, axis: "v", a, b, pos: A.x + A.w, start: top, len: bottom - top });
        }
      } else if (Math.abs(B.x + B.w - A.x) < EPS) {
        const top = Math.max(A.y, B.y);
        const bottom = Math.min(A.y + A.h, B.y + B.h);
        if (bottom - top > MIN_OVERLAP) {
          out.push({ key: `v${b}-${a}`, axis: "v", a: b, b: a, pos: B.x + B.w, start: top, len: bottom - top });
        }
      }
      if (Math.abs(A.y + A.h - B.y) < EPS) {
        const left = Math.max(A.x, B.x);
        const right = Math.min(A.x + A.w, B.x + B.w);
        if (right - left > MIN_OVERLAP) {
          out.push({ key: `h${a}-${b}`, axis: "h", a, b, pos: A.y + A.h, start: left, len: right - left });
        }
      } else if (Math.abs(B.y + B.h - A.y) < EPS) {
        const left = Math.max(A.x, B.x);
        const right = Math.min(A.x + A.w, B.x + B.w);
        if (right - left > MIN_OVERLAP) {
          out.push({ key: `h${b}-${a}`, axis: "h", a: b, b: a, pos: B.y + B.h, start: left, len: right - left });
        }
      }
    }
  }
  return out;
}

/** 布局画布 + 实时生成预览。 */
export default function SelectionGrid({
  rects,
  slots,
  video,
  canvasAspect,
  emptyHint,
  onRectsChange,
  onDropPayload,
  onRemove,
  onReset,
}: Props) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const dividers = useMemo(() => buildDividers(rects), [rects]);
  const previewSlots = useMemo(() => fillSlots(slots), [slots]);
  const hasContent = slots.some((s) => s !== null);

  const startDivider = (e: ReactPointerEvent, d: Divider) => {
    e.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const bounds = canvas.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    const rect0 = rects.map((r) => ({ ...r }));
    const startX = e.clientX;
    const startY = e.clientY;
    // 位移换算成归一化坐标：位移为 0 时结果必须等于原值，否则点一下就会跳变
    const scale = d.axis === "v" ? 1 / bounds.width : 1 / bounds.height;

    const move = (ev: PointerEvent) => {
      const A = { ...rect0[d.a]! };
      const B = { ...rect0[d.b]! };
      const next = rect0.map((r) => ({ ...r }));
      if (d.axis === "v") {
        // 只改宽度：向右拖左格变宽、右格变窄，向左相反；高度保持不变，布局不留空隙
        const rightB = B.x + B.w;
        const delta = (ev.clientX - startX) * scale;
        const x = clampDrag(d.pos + delta, A.x + MIN_SIZE, rightB - MIN_SIZE, d.pos);
        A.w = x - A.x;
        B.x = x;
        B.w = rightB - x;
      } else {
        // 只改高度：向下拖上格变高、下格变矮，向上相反；宽度保持不变
        const bottomB = B.y + B.h;
        const delta = (ev.clientY - startY) * scale;
        const y = clampDrag(d.pos + delta, A.y + MIN_SIZE, bottomB - MIN_SIZE, d.pos);
        A.h = y - A.y;
        B.y = y;
        B.h = bottomB - y;
      }
      next[d.a] = A;
      next[d.b] = B;
      onRectsChange(next);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  return (
    <div className="canvas-wrap">
      <div className="canvas" ref={canvasRef} style={{ aspectRatio: String(canvasAspect) }}>
        {slots.map((slot, i) => {
          const r = rects[i];
          if (!r) return null;
          const style = { left: pct(r.x), top: pct(r.y), width: pct(r.w), height: pct(r.h) };
          if (!slot) {
            return (
              <div
                key={i}
                className="cell empty"
                style={style}
                title="空位 · 拖入图片"
                onDragOver={(e) => {
                  e.preventDefault();
                  e.currentTarget.classList.add("over");
                }}
                onDragLeave={(e) => e.currentTarget.classList.remove("over")}
                onDrop={(e) => {
                  e.preventDefault();
                  e.currentTarget.classList.remove("over");
                  onDropPayload(e.dataTransfer.getData("text/plain"), i);
                }}
              >
                ＋
              </div>
            );
          }
          const label = slot.kind === "item" ? slot.name : clock(slot.time);
          return (
            <div
              key={i}
              className="cell"
              style={style}
              title={`${label} · 右键删除`}
              draggable
              onContextMenu={(e) => {
                e.preventDefault();
                onRemove(i);
              }}
              onDragStart={(e) => {
                e.dataTransfer.setData("text/plain", `cell:${i}`);
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.currentTarget.classList.add("over");
              }}
              onDragLeave={(e) => e.currentTarget.classList.remove("over")}
              onDrop={(e) => {
                e.preventDefault();
                e.currentTarget.classList.remove("over");
                onDropPayload(e.dataTransfer.getData("text/plain"), i);
              }}
            >
              <img className="ph" src={slot.url} alt={label} draggable={false} />
              <span className={slot.kind === "frame" ? "nm mono" : "nm"}>{label}</span>
              <button
                className="x"
                title="移出该格"
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove(i);
                }}
              >
                ✕
              </button>
            </div>
          );
        })}
        {dividers.map((d) => (
          <div
            key={d.key}
            className={`divider ${d.axis}`}
            title={d.axis === "v" ? "只调整这两格的宽度" : "只调整这两格的高度"}
            style={
              d.axis === "v"
                ? { left: pct(d.pos), top: pct(d.start), height: pct(d.len) }
                : { top: pct(d.pos), left: pct(d.start), width: pct(d.len) }
            }
            onPointerDown={(e) => startDivider(e, d)}
          />
        ))}
        {!hasContent && <div className="empty-hint">{emptyHint}</div>}
      </div>

      <div className="layout-side">
        <div className="live-preview">
          <div className="lp-frame" style={{ aspectRatio: String(canvasAspect) }}>
            {previewSlots.map((slot, i) => {
              const r = rects[i];
              if (!r) return null;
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
            {!hasContent && <div className="lp-hint">拖入图片后实时预览</div>}
          </div>
          <div className="lp-cap">
            <b>生成预览</b>
            <span>1080 × {Math.round(1080 / canvasAspect)} · JPEG</span>
          </div>
        </div>
        <button className="chip-btn reset" onClick={onReset}>
          重置为等分
        </button>
        <p className="tip">
          每条<b>分隔线只属于相邻的两个格子</b>：左右分隔线只调这两格的宽度（向左拖变窄、向右拖变宽），上下分隔线只调高度，其他格子不受影响。格子形状取自首格图片的高宽比，图片铺满格子，比例不同的图片居中裁切。
          {video ? "拖入或抓取帧后，空格会用已抓取的帧循环填充。" : "把图库图片拖进格子，格间拖动可交换顺序，空格会用已放入的图片循环填充。"}
        </p>
      </div>
    </div>
  );
}