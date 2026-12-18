/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
"use client";

import { useMemo, useState, type ComponentProps, type ReactNode } from "react";
import { Target, ListChecks, TriangleAlert, Users, ContactRound, Radio, Telescope, ChartPie, Funnel, CalendarDays,
  FileText, ChevronDown, type LucideIcon } from "lucide-react";
import { parseReportBody, type BenchmarkAccount, type ReportData } from "@repo/api/src/shared/reportData";
import { REPORT_DATA_FIELDS } from "@repo/api/src/shared/reportDataSpec";
import { formatFollowers } from "./report-sections";
import { ReportView } from "./report-view";
import s from "./report-reader.module.css";

function Copy({ label, value }: { label: string; value: string }) {
  const [status, setStatus] = useState("");
  return <div className={s.copy}>
    <span>{label}</span><span>{value}</span>
    <button type="button" onClick={async () => {
      try { await navigator.clipboard.writeText(value); setStatus("已复制"); }
      catch { setStatus("请手动复制"); }
    }}>{status || "复制"}</button>
  </div>;
}

function Card({ icon: Icon, title, wide, tone, children }: {
  icon: LucideIcon; title: string; wide?: boolean; tone?: "position" | "risk"; children: ReactNode;
}) {
  return <section className={s.card} data-wide={wide} data-tone={tone}><b><Icon size={18} aria-hidden/>{title}</b>{children}</section>;
}

function Overview({ data }: { data: ReportData }) {
  const { positioning, thisWeek, audience, accountKit, benchmarks, platforms, content, funnel, plan30 } = data;
  const risks = data.goal?.cons.length ? data.goal.cons : data.assumptions?.slice(0, 1).map(item => item.assumption);
  const mix = content?.mix ?? [];
  const peak = Math.max(1, ...(benchmarks?.accounts ?? []).map((a: BenchmarkAccount) => a.metrics?.followers ?? 0));
  const whole = mix.every(item => item.share % 10 === 0) && mix.reduce((n, item) => n + item.share, 0) === 100;
  const labels = REPORT_DATA_FIELDS.content.fields.mix.of.fields.kind.values;
  return <section className={s.summary} aria-label="30 秒看懂">
    <div><strong>30 秒看懂</strong><p>先看这一页就够了。想知道为什么，再往下展开完整报告。</p></div>
    {positioning && <Card icon={Target} title="一句话定位" tone="position">
      <strong>{positioning.statement}</strong>
      {!!positioning.differentiators.length && <p>你和别人不一样在：{positioning.differentiators.map(d => d.point).join("、")}</p>}
    </Card>}
    {!!thisWeek?.length && <Card icon={ListChecks} title="这周先做这 3 件事">
      <ol>{thisWeek.slice(0, 3).map((item, i) => <li key={i}>{item.action}</li>)}</ol>
    </Card>}
    {!!risks?.length && <Card icon={TriangleAlert} title="最要当心的一点" tone="risk" wide>
      <ul>{risks.map((item, i) => <li key={i}>{item}</li>)}</ul>
    </Card>}
    {!!audience?.groups.length && <Card icon={Users} title="给谁看">
      {audience.groups.slice(0, 3).map(({ name, trigger }, i) => <div key={i}><b>{name}</b><p>{trigger}</p></div>)}
    </Card>}
    {accountKit && <Card icon={ContactRound} title="账号三件套，复制就能用">
      <Copy label="名称" value={accountKit.name}/><Copy label="简介" value={accountKit.bio}/>
      <p>头像　{accountKit.avatar}</p>
    </Card>}
    {!!platforms?.length && <Card icon={Radio} title="在哪发" wide>
      {platforms.map((p, i) => <div key={i}><b>{p.role === "main" ? "主平台" : "辅助平台"} · {p.platform}</b>　{p.reasons.join("、")}</div>)}
    </Card>}
    {!!benchmarks?.accounts.length && <Card icon={Telescope} title="跟谁学" wide>
      {benchmarks.accounts.map((a: BenchmarkAccount, i) => <div className={s.row} key={i}>
        <b>{a.account}</b><span>{a.category}</span>
        {a.metrics?.followers != null && <>
          <span className={s.track} aria-hidden><i style={{ width: 100 * a.metrics.followers / peak + "%" }}/></span>
          <span>{formatFollowers(a.platform, a.metrics.followers)} 粉丝</span>
        </>}
        <span className={s.takeaway}>学它：{a.takeaway}</span>
      </div>)}
    </Card>}
    {!!mix.length && <Card icon={ChartPie} title={whole ? "每发 10 条，这样分" : "内容占比"}>
      <div className={s.mix}>{mix.map(item => <i key={item.kind} data-kind={item.kind} style={{ flex: item.share }}/>)}</div>
      {mix.map(item => <div className={s.legend} key={item.kind}><i data-kind={item.kind}/>
        {labels[item.kind as keyof typeof labels]}型　<b>{whole ? item.share / 10 + " 条" : item.share + "%"}</b>
      </div>)}
      <p>按这个比例安排选题，兼顾吸引新观众、建立信任和带来转化。</p>
    </Card>}
    {!!funnel?.length && <Card icon={Funnel} title="怎么赚到钱">
      {funnel.map((item, i) => <div key={i} className={s.layer} style={{width: (100 - i * 26 / Math.max(1, funnel.length - 1)) + "%"}}>
        <b>{item.layer}</b><span>{item.offer}</span><strong>{item.price}</strong>
      </div>)}
    </Card>}
    {!!plan30?.weeks.length && <Card icon={CalendarDays} title="第一个 30 天" wide>
      <div className={s.weeks}>{plan30.weeks.map(w => <div key={w.week}>
        <b>第 {w.week} 周</b><div>{w.purpose}</div><p>看哪个指标：{w.watch}</p>
      </div>)}</div>
    </Card>}
  </section>;
}

export function ReportReader(props: ComponentProps<typeof ReportView>) {
  const [expanded, setExpanded] = useState(false);
  const checked = useMemo(() => props.data === undefined ? parseReportBody(props.body).data : props.data, [props.body, props.data]);
  const data = checked?.data;
  // Edited chapters can invalidate their original charts. Keep their version notes visible with the full text.
  if (!data || props.editedFields?.length || props.notice || !(data.positioning || data.thisWeek?.length || data.goal?.cons.length
    || data.assumptions?.length || data.audience || data.accountKit || data.platforms?.length || data.benchmarks?.accounts.length
    || data.content?.mix.length || data.funnel?.length || data.plan30?.weeks.length)) return <ReportView {...props}/>;
  return <>
    <Overview data={data}/>
    <button type="button" className={s.expand} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <FileText aria-hidden size={24}/><span><b>完整报告</b><small>每个结论的理由、数据来源、选题和每周怎么做</small></span>
      <span>{expanded ? "收起" : "展开完整报告"}<ChevronDown aria-hidden size={18}/></span>
    </button>
    {expanded && <ReportView {...props} data={checked} hideOverview/>}
  </>;
}
