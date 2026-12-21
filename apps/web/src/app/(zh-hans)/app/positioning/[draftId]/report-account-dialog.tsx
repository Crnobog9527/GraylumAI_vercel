/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
"use client";
import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { FolderCheck, Lightbulb, Lock, X } from "lucide-react";
import type { ReportAccounts, ReportTarget } from "./report-document";
import { platformComingSoon } from "@repo/api/src/shared/platformAvailability";
import { ADD_PLATFORMS } from "@/components/publish-monitor/AddAccountForm";
import { platformName } from "@/components/publish-monitor/labels";
import { lightPortalClass } from "@/components/design/light-portal";
import { autoAccount, reportPlatform } from "./auto-account";
import styles from "./report-account.module.css";

type Props = {
  choices?: ReportAccounts;
  busy: boolean;
  onCancel: () => void;
  onRetry: () => void;
  onConfirm: (target: ReportTarget, path: string, displayName?: string | null) => void;
  /** The report's data: its main platform and handle name the account made at 定稿 (auto-account.ts). */
  data?: Parameters<typeof reportPlatform>[0];
  /** The report's execution id: names a new account the same way on every opening (auto-account.ts). */
  seed: string;
};

export function ReportAccountDialog({ choices, busy, onCancel, onRetry, onConfirm, data, seed }: Props) {
  const platforms = ADD_PLATFORMS.filter(p => !platformComingSoon(p) && !choices?.taken.includes(p));
  // Owner 2026-12-20 (g-graylum#1193): nothing to pick — the report's platform, its account if this positioning has one there,
  // else a new account named for it. "换一个" still opens the old choice.
  const [auto] = useState(() => {
    if (!choices || choices.bound) return null;
    const named = reportPlatform(data, ADD_PLATFORMS);
    const same = named ? choices.accounts.find(a => a.platform === named)
      : choices.accounts.length === 1 ? choices.accounts[0] : undefined;
    if (same) return { existing: same.projectId };
    // A platform this positioning already has another account on, or several accounts and no named platform: the user picks.
    const platform = named ? (platforms.find(p => p === named) ?? null)
      : choices.accounts.length ? null : platforms.includes("youtube") ? "youtube" : platforms[0] ?? null;
    return platform ? { platform, ...autoAccount(platform, data, seed) } : null;
  });
  const [selected, select] = useState(choices?.bound || (auto && "existing" in auto ? auto.existing
    : auto ? "auto" : choices?.accounts.length ? "" : "new"));
  const [channel, setChannel] = useState<string>(platforms.includes("youtube") ? "youtube" : platforms[0]);
  const [switching, setSwitching] = useState(false);
  const [value, setValue] = useState("");
  const account = value.trim().toLowerCase();
  const existing = choices?.accounts.find(a => a.projectId === selected);
  const platform = platforms.find(p => p === channel);
  const create = choices && !choices.bound && selected === "new" && platform;
  const valid = /^[a-z0-9][a-z0-9._:-]{0,127}$/.test(account);
  const automatic = selected === "auto" && auto && !("existing" in auto) ? auto : null;
  const confirm = () => {
    if (busy) return;
    if (automatic) { onConfirm({ kind: "new", platform: automatic.platform as (typeof platforms)[number], account: automatic.account },
      platformName(automatic.platform) + " › " + (automatic.displayName ?? automatic.account), automatic.displayName); return; }
    if (existing) {
      const { projectId, revision, uiRevision } = existing;
      onConfirm({ kind: "existing", projectId, revision, uiRevision }, platformName(existing.platform) + " › " + existing.name);
    } else if (create && valid) onConfirm({ kind: "new", platform: create, account }, platformName(create) + " › " + account);
  };
  return <Dialog.Root open onOpenChange={open => { if (!open && !busy) onCancel(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className={styles.overlay}/>
      <Dialog.Content className={lightPortalClass + " " + styles.confirm} onKeyDown={event => event.stopPropagation()}>
        <Dialog.Close disabled={busy} className={styles.close} aria-label="关闭定稿确认"><X size={18}/></Dialog.Close>
        <Dialog.Title>定稿这份报告？</Dialog.Title>
        <Dialog.Description>定稿后会发生这 3 件事：</Dialog.Description>
        <ul>
          <li><FolderCheck/><div><b>存进资料库</b>放在下面这个账号里，随时能找到</div></li>
          <li><Lightbulb/><div><b>之后的选题都按它来</b>AI 教练会照着这份定位给你出选题</div></li>
          <li><Lock/><div><b>这一版不再改动</b>以后想改，去资料库点“修改定位”，会另存成新的一版</div></li>
        </ul>
        <fieldset disabled={busy}>
          {!choices || (choices.bound ? !existing : !choices.accounts.length && !platforms.length)
            ? <p role="alert">暂时没有可用账号。<button type="button" onClick={onRetry}>重新读取</button></p>
            : automatic && !switching ? <div className={styles.destination}>
              <span aria-hidden>{Array.from(platformName(automatic.platform))[0]}</span>
              <div>存到哪个账号<b>{platformName(automatic.platform)} · {automatic.displayName ?? automatic.account}</b>
                <small>按报告自动建好，之后可以在左侧改名</small></div>
              <button type="button" onClick={() => {
                // With accounts, the list to pick from; without, the new-account form at once (nothing to pick, review of #2197).
                if (choices.accounts.length) { setSwitching(true); select(""); } else select("new"); }}>换一个</button>
            </div>
            : existing && !switching ? <div className={styles.destination}>
              <span aria-hidden>{Array.from(existing.name)[0]}</span>
              <div>存到哪个账号<b>{platformName(existing.platform)} · {existing.name}</b></div>
              {!choices.bound && (choices.accounts.length > 1 || platforms.length > 0) &&
                <button type="button" onClick={() => setSwitching(true)}>换一个</button>}
            </div> : <>
              {!choices.bound && !!choices.accounts.length && <div role="group" aria-label="存到哪个账号" className={styles.options}>
                {choices.accounts.map(a => <button type="button" key={a.projectId} onClick={() => {
                  select(a.projectId); setSwitching(false);
                }}>{platformName(a.platform)} · {a.name}</button>)}
                {platforms.length > 0 && <button type="button" onClick={() => { select("new"); setSwitching(false); }}>新建账号</button>}
              </div>}
              {!choices.accounts.length && <b>存到哪个账号 · 新建账号</b>}
              {create && <>
                <label>平台<select value={channel} onChange={e => setChannel(e.target.value)}>
                  {platforms.map(p => <option value={p} key={p}>{platformName(p)}</option>)}
                </select></label>
                <label>账号名<input placeholder="填写账号名，不带 @" value={value} maxLength={128} onChange={e => setValue(e.target.value)}/></label>
                {value && !valid && <span role="alert">请用英文字母或数字开头，可包含 . _ : -</span>}
              </>}
            </>}
        </fieldset>
        <footer>
          <Dialog.Close disabled={busy}>再看看</Dialog.Close>
          <button className={styles.primary} disabled={busy || switching || !(automatic || existing || (create && valid))}
            onClick={confirm}>确定定稿</button>
        </footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
