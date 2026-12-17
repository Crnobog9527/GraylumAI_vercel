/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import s from './story.module.css';

export function DataStory() {
  return <>
    <div className={s.node}>
      <div className={s.h}>近 30 天播放</div>
      <div className="flex h-28 items-end gap-1" aria-hidden>
        {[18, 22, 16, 30, 26, 34, 28, 78, 52, 40, 36, 44, 39, 92, 66, 51].map((height, i) =>
          <i key={i} className="flex-1 rounded-t" style={{ height: height + '%', background: height > 75 ? '#f2c766' : '#756b57' }}/>)}
      </div>
      <small>亮起来的两条：都用了“一张表讲清”的做法</small>
    </div>
    <div className={s.node + ' ' + s.out}><div className={s.h}>教练这周的建议</div><p>下周再发 2 条表格讲解，标题写出具体是哪张表。</p></div>
  </>;
}

export const DATA_COPY = {
  eyebrow: '会员功能 · 数据复盘',
  dossierTitle: '哪条有用、哪条没用，一眼看清',
  title: '开通会员，看你的账号数据',
  lede: '连接账号后，数据自动进来，不用自己抄。',
  cta: '开通会员',
  ctaSub: '付款后立即生效，回到这里就能连接账号',
};
