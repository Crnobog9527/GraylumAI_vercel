/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useState } from "react";
import { channelAvatar } from "../../../../../packages/api/src/shared/channelProfile";
import { formatCount } from "./benchmark-table-model";
import cardStyles from "./candidate-card.module.css";
import { DATA_SOURCE_NOTE, platformLabel } from "./research-model";
import {
  buildCandidateSubmission, type CandidateCard, type CandidateOption, type CandidateSubmission, type CardConfirmation,
} from "./selection-card-model";
import { useCardConfirm } from "./use-card-confirm";
import styles from "./research.module.css";

export function channel(option: Pick<CandidateOption, "account" | "platform" | "label">, index: number) {
  const { account, label, platform } = option;
  const youtube = platform === "youtube";
  const id = /^UC[\w-]{22}$/.test(account);
  const handle = /^@[\p{L}\p{N}._-]+$/u.test(account);
  const href = youtube && (id || handle) ? "https://www.youtube.com/" + (id ? "channel/" : "") + account : undefined;
  const [raw, activity] = (label || account).split(/ · (?=活跃度待核对$|可能停更$)/);
  // A verified @handle stands in for a missing YouTube name (#2182); a channel ID never does.
  const name = youtube && handle && (!raw.trim() || raw === account) ? account
    : !raw.trim() || raw === account || (youtube && /UC[\w-]{10,}/.test(raw))
      ? (youtube ? "YouTube 频道 " : platformLabel(platform) + " 账号 ") + (index + 1) : raw;
  return { name, activity, href };
}

function Avatar({ option, name }: { option: CandidateOption; name: string }) {
  const [failed, setFailed] = useState<string>();
  const url = channelAvatar(option.avatarUrl);
  return <span className={cardStyles.avatar} aria-hidden>
    {url && url !== failed ? <img src={url} alt="" width={36} height={36} referrerPolicy="no-referrer"
      loading="lazy" onError={() => setFailed(url)} /> : Array.from(name)[0]}
  </span>;
}

function Followers({ count, activity }: { count?: number | null; activity?: string }) {
  return <small>{typeof count === "number" && Number.isFinite(count) && count >= 0 ? formatCount(count, 2) + " 粉丝" : "粉丝数这次没查到"}
    {activity && <span className={cardStyles.activity}> · {activity}</span>}</small>;
}

export function ChannelBadge({ option, name }: { option: CandidateOption; name: string }) {
  return <span data-channel-row="" className={cardStyles.row}>
    <Avatar option={option} name={name}/>
    <span>{name}</span>
    <Followers count={option.followers}/>
    <Homepage name={name} href={channel(option, 0).href}/>
  </span>;
}

function Homepage({ href, name }: { href?: string; name: string }) {
  return href ? <a href={href} target="_blank" rel="noopener noreferrer" aria-label={"看" + name + "主页"}>看主页 ↗</a> : null;
}

/**
 * Candidate selection card (plan §1.2 step 5), first card and follow-up cards alike: tick accounts only, no
 * editing or adding. Head references are listed but cannot be ticked. Limits come from the host (a first card
 * asks for at least 3; a follow-up card for what is still missing). Confirmed once, then a read-only echo.
 */
export function CandidateCardView({ card, confirmation: saved, disabled = false, busy = false, onConfirm }: {
  card: CandidateCard;
  confirmation?: CardConfirmation | null;
  disabled?: boolean;
  /** The conversation is still answering (the card can appear while the turn finishes): says why nothing can be ticked yet. */
  busy?: boolean;
  onConfirm: (submission: CandidateSubmission) => Promise<CardConfirmation>;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const { confirmation, pending, error, submit } = useCardConfirm(saved, onConfirm);
  const title = card.followUp ? "补选对标账号" : "对标候选账号";
  if (confirmation?.kind === "candidates") return (
    <section aria-label={title} data-selection-card="confirmed" className={styles.card}>
      <p className={styles.head}>已选好 {confirmation.items.length} 个对标账号 · 已确认</p>
      <ul className={styles.echo}>
        {confirmation.items.map((item, i) => {
          const option = card.options.find(o => o.id === item.id && o.platform === item.platform && o.account === item.account);
          const { name } = channel(option ?? item, option ? card.options.indexOf(option) : i);
          return <li key={item.id} className={cardStyles.tag}>
            {option && <Avatar option={option} name={name} />}
            <span>{name}</span>
            {option?.followers != null && <Followers count={option.followers} />}
          </li>;
        })}
      </ul>
    </section>
  );

  const built = buildCandidateSubmission(card, selected);
  const locked = disabled || pending;
  const full = selected.length >= card.maxSelect;
  const toggle = (id: string) => setSelected(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);
  const selectable = card.options.filter(option => option.selectable);
  const references = card.options.filter(option => !option.selectable);

  return (
    <section aria-label={title} data-selection-card="candidates" className={styles.card}>
      <p className={styles.head}>{title}</p>
      <p className={styles.title}>{card.followUp ? "再选几个账号补上" : "选出你想学的账号"}</p>
      <p className={styles.hint}>至少选 {card.minSelect} 个，最多 {card.maxSelect} 个。选好后会读取这些账号的资料和近期作品。</p>
      {busy && !pending && <p className={styles.hint} role="status">AI 还在整理这一轮的回复，回复完成后就可以勾选。</p>}
      <div role="group" aria-label="候选账号" className={cardStyles.grid}>
        {selectable.map((option, index) => {
          const checked = selected.includes(option.id);
          const profile = channel(option, index);
          return (
            <div key={option.id} className={cardStyles.tile}>
              <label>
                <input type="checkbox" checked={checked} disabled={locked || (!checked && full)} onChange={() => toggle(option.id)} />
                <Avatar option={option} name={profile.name} />
                <strong>{profile.name}</strong>
                <Followers count={option.followers} activity={profile.activity}/>
                {option.bio && <span className={cardStyles.bio}>{option.bio}</span>}
              </label>
              <Homepage {...profile} />
            </div>
          );
        })}
      </div>
      {references.length > 0 && (
        <div role="group" aria-label="头部账号">
          <p className={styles.hint}>大号，<span>只作参考</span>。粉丝太多，新号照着学不了，所以不能选。</p>
          <div className={cardStyles.tags}>
            {references.map((option, i) => {
              const profile = channel(option, selectable.length + i);
              return <span className={cardStyles.tag} key={option.id}>
                <Avatar option={option} name={profile.name} />
                {profile.name}<Followers count={option.followers}/>
              </span>;
            })}
          </div>
        </div>
      )}
      <p className={styles.note}>{DATA_SOURCE_NOTE}</p>
      <div className={styles.footer + " " + cardStyles.selection}>
        <span role="status" className={styles.count}>已选 {selected.length} 个
          {full ? "，选满了。想换的话，先点掉一个" : built.ok ? "，可以确认了" : "，还要再选 " + (card.minSelect - selected.length) + " 个"}</span>
        <button type="button" className={styles.primary} disabled={locked || !built.ok}
          onClick={() => { if (built.ok) void submit(built.submission); }}>
          {pending ? "正在确认…" : "确认选择"}
        </button>
      </div>
      {error && <p className={styles.problem} role="alert">{error}</p>}
    </section>
  );
}
