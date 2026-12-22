import type { Result } from "../mygo";

interface Props {
  result: Result;
  onAgain: () => void;
  onReveal: () => void;
}

/** 生成结果：实际图片 + 元信息 + 保存位置。 */
export default function ResultView({ result, onAgain, onReveal }: Props) {
  return (
    <section className="result">
      <div className="result-head">
        <span className="dot" />
        <strong>生成完成</strong>
        <span className="meta">
          {result.rows}×{result.cols} · {result.rows * result.cols} 格 · {result.width}×{result.height}
        </span>
        <button className="chip-btn save" onClick={onReveal}>
          打开文件夹
        </button>
      </div>
      <div className="result-body">
        <div className="preview-frame" style={{ aspectRatio: `${result.width} / ${result.height}` }}>
          <img src={result.url} alt="生成结果" />
        </div>
        <div className="result-info">
          <dl className="kv">
            <dt>布局</dt>
            <dd>
              {result.rows} × {result.cols}（{result.rows * result.cols} 格）
            </dd>
            <dt>图片数</dt>
            <dd>{result.count} 张</dd>
            <dt>尺寸</dt>
            <dd>
              {result.width} × {result.height} px · JPEG
            </dd>
            <dt>来源</dt>
            <dd>{result.sourceName}</dd>
            <dt>保存位置</dt>
            <dd className="mono" title={result.savedPath}>
              {result.savedPath}
            </dd>
          </dl>
          <div className="btns">
            <button className="btn" onClick={onAgain}>
              再生成一张
            </button>
            <button className="btn ghost" onClick={onReveal}>
              打开所在文件夹
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}