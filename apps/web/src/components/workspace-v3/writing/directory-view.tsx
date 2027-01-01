/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { LayoutGrid, List } from 'lucide-react';
import s from './directory-view.module.css';

export function DirectoryView({ grid, change }: { grid: boolean; change: (grid: boolean) => void }) {
  return <div className={s.switcher} role="group" aria-label="显示方式">
    <button type="button" aria-pressed={!grid} aria-label="列表视图" title="列表视图" onClick={() => change(false)}><List size={16}/></button>
    <button type="button" aria-pressed={grid} aria-label="网格视图" title="网格视图" onClick={() => change(true)}><LayoutGrid size={16}/></button>
  </div>;
}
