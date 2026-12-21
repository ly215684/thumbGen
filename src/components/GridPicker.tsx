import { useEffect, useRef, useState } from "react";

interface Props {
  rows: number;
  cols: number;
  /** 按下或滑过时立即应用该行列（布局随之变化） */
  onPick: (rows: number, cols: number) => void;
  /** 松开鼠标时确认并关闭菜单 */
  onCommit: () => void;
}

interface Pick {
  rows: number;
  cols: number;
  active: boolean;
}

/** 6×6 小网格：按下即应用、滑过即切换到所指行列。 */
export default function GridPicker({ rows, cols, onPick, onCommit }: Props) {
  const [pick, setPick] = useState<Pick>({ rows, cols, active: false });
  const activeRef = useRef(false);

  useEffect(() => {
    if (!pick.active) return;
    const up = () => {
      if (!activeRef.current) return;
      activeRef.current = false;
      setPick((p) => ({ ...p, active: false }));
      onCommit();
    };
    window.addEventListener("pointerup", up);
    return () => window.removeEventListener("pointerup", up);
  }, [pick.active, onCommit]);

  const shown = pick.active ? pick : { rows, cols };

  return (
    <>
      <div className="mini">
        {Array.from({ length: 36 }, (_, i) => {
          const r = Math.floor(i / 6) + 1;
          const c = (i % 6) + 1;
          const inSel = r <= shown.rows && c <= shown.cols;
          return (
            <button
              key={i}
              className={inSel ? (pick.active ? "in" : "applied") : ""}
              aria-label={`${r} 行 ${c} 列`}
              onPointerDown={(e) => {
                e.preventDefault();
                activeRef.current = true;
                setPick({ rows: r, cols: c, active: true });
                onPick(r, c);
              }}
              onPointerEnter={() => {
                if (!activeRef.current) return;
                setPick({ rows: r, cols: c, active: true });
                onPick(r, c);
              }}
            />
          );
        })}
      </div>
      <div className="mini-foot">
        <b>
          {shown.rows} × {shown.cols} · {shown.rows * shown.cols} 格
        </b>
        <span>拖选行列 · 2×2 ~ 6×6</span>
      </div>
    </>
  );
}