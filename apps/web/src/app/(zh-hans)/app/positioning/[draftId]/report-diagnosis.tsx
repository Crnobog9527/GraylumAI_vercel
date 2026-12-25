/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useState } from "react";
import { LockKeyhole } from "lucide-react";
import { profileTabHref } from "@/lib/profile-tabs";

export type Diagnosis = {
  sections?: { title: string; lines: string[] }[];
  statement: string; verdict: string; audience?: string; platform: string; reasons: string[]; sample: string;
};

export function ReportDiagnosis({ value, refresh }: {
  value?: Diagnosis | null;
  refresh: () => Promise<{ data: { restricted?: boolean; diagnosis?: Diagnosis | null } | null }>;
}) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const reread = async () => {
    if (pending) return;
    setPending(true);
    setMessage("");
    try {
      const { data } = await refresh();
      if (!data || (data.restricted && !data.diagnosis)) setMessage("暂时没有读到诊断，请稍后重试。");
      else if (data.restricted) setMessage("会员资格还未生效，请稍后重新读取。");
    } catch { setMessage("报告读取失败，请稍后重试。"); }
    finally { setPending(false); }
  };
  const feedback = <p role="status">{pending ? "正在重新读取…" : message}</p>;
  if (!value) return <section>
    <p>这次没有读到可显示的诊断。重新读取不会再次扣积分。</p>
    <button type="button" disabled={pending} onClick={reread} className="min-h-11 underline">重新读取诊断</button>
    {feedback}
  </section>;
  return (
    <article className="mx-auto grid max-w-2xl gap-6 py-4 leading-relaxed [overflow-wrap:anywhere]">
      {value.sections?.length ? value.sections.map(section => (
        <section key={section.title}>
          <h3 className="font-semibold">{section.title}</h3>
          {section.lines.map((line, i) => <p key={i} className="mt-2">{line}</p>)}
        </section>
      )) : <>
      <header>
        <p className="text-sm text-neutral-600">定位诊断 · {value.platform}</p>
        <h3 className="mt-2 text-xl font-semibold">{value.statement}</h3>
        <p className="mt-2">{value.verdict}</p>
        {value.audience && <p className="mt-2">核心受众 · {value.audience}</p>}
      </header>
      <section>
        <h4 className="font-semibold">为什么选 {value.platform}</h4>
        <ul className="mt-2 list-disc pl-5">{value.reasons.map((reason, i) => <li key={i}>{reason}</li>)}</ul>
      </section>
      </>}
      <section className="rounded-xl bg-neutral-100 p-4">
        <h4 className="text-sm text-neutral-600">选题样例 · 只读</h4>
        <p className="mt-1 font-medium">{value.sample}</p>
      </section>
      <section className="border-t border-neutral-200 pt-5">
        <h4 className="flex items-center gap-2 font-semibold"><LockKeyhole size={17} aria-hidden/>订阅后继续</h4>
        <p className="mt-2 text-sm">解锁内容规划、运营手册、变现路径、见效时间和待验证的假设，再确认目标，开始制作和带练。</p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <a className="rounded-full bg-neutral-900 px-5 py-3 text-white" href={profileTabHref("subscription")}
            target="_blank" rel="noopener noreferrer">查看会员方案</a>
          <button type="button" className="min-h-11 underline" disabled={pending} onClick={reread}>已订阅，重新读取这份报告</button>
        </div>
        {feedback}
        <p className="mt-2 text-sm text-neutral-600">重新打开不会再次扣积分。</p>
      </section>
    </article>
  );
}
