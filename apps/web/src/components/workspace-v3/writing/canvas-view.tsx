/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Maximize, Minus, Plus } from 'lucide-react';
import c from './canvas.module.css';

export function CanvasView({ children }: { children: ReactNode }) {
  const viewport = useRef<HTMLDivElement>(null);
  const flow = useRef<HTMLDivElement>(null);
  const [manual, setManual] = useState<number | null>(100);
  const [fit, setFit] = useState(100);
  const percent = manual ?? fit;
  useLayoutEffect(() => {
    if (manual !== null) return;
    const box = viewport.current!;
    const graph = flow.current!;
    const observer = new ResizeObserver(() => {
      const style = getComputedStyle(box);
      const height = box.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      const width = box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      setFit(Math.max(1, Math.floor(100 * Math.min(1, height / graph.offsetHeight, width / graph.offsetWidth))));
    });
    observer.observe(box);
    observer.observe(graph);
    box.scrollTo(0, 0);
    return () => observer.disconnect();
  }, [manual]);

  return <div className={c.stage}>
    <div className={c.scroll} ref={viewport}>
      <div className={c.flow} ref={flow} data-fit={manual === null}
        style={{ zoom: percent / 100, '--history-scale': 100 / percent } as CSSProperties}>{children}</div>
    </div>
    <div className={c.tools} role="group" aria-label="作品画布缩放">
      <button aria-label="缩小" disabled={percent <= 10} onClick={() => setManual(Math.max(10, percent - 10))}><Minus size={15} /></button>
      <button aria-label="恢复原始大小" title="恢复原始大小" onClick={() => setManual(100)}>{percent}%</button>
      <button aria-label="放大" disabled={percent >= 200} onClick={() => setManual(Math.min(200, percent + 10))}><Plus size={15} /></button>
      <button aria-pressed={manual === null} onClick={() => setManual(null)}><Maximize size={14} />适配全图</button>
    </div>
  </div>;
}
