/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { splitReportBody } from "@repo/api/src/shared/reportData";
import { reportChapterName, splitChapters } from "@repo/api/src/shared/reportDataText";
import s from "./report-dialog.module.css";

const parts = ["一句话结论", "现状盘点", "目标和可行性", "受众", "平台选择", "对标账号分析", "账号定位",
  "账号三件套", "内容规划", "运营手册", "变现路径", "合规提醒", "见效时间", "待验证的假设"];

export function ReportProgress({ text, onClose }: { text: string; onClose: () => void }) {
  const headers = splitChapters(splitReportBody(text).text).chapters;
  const done = new Set(headers.map(h => reportChapterName(h.title)).filter(Boolean));
  const current = parts.find(title => !done.has(title));
  return <div className={s.wait}>
    <p role="status">{!done.size ? "正在准备" : <>
      {current ? "正在写：" + current : "正在整理报告"}　已写好 {done.size} / {parts.length} 部分
    </>}</p>
    <progress max={parts.length} value={done.size} aria-label="报告进度"/>
    <ol>{parts.map(title => <li key={title} aria-current={done.size && title === current ? "step" : undefined}>
      {done.has(title) ? "✓" : "○"}　{title}</li>)}</ol>
    <p>报告在后台写，你可以接着问我，也可以先去忙别的。</p>
    <button type="button" onClick={onClose}>在后台继续写</button>
  </div>;
}
