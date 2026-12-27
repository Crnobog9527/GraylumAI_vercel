/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useState } from 'react';
import { POSITION_PLATFORMS, type PositionAccount, type PositionChange, type PositionField, type PositionView } from '@repo/api/src/shared/growth';
import { platformName as platform } from '@/components/publish-monitor/labels';
import s from './position.module.css';

export const modes = { follow: '沿用品牌定位', adapt: '按平台适配', independent: '独立定位' };
export { platform };
export function ReportText({ body }: { body: string }) {
  return <div className={s.copy}>{body.split('```graylum-report-data')[0].split('\n').map((line, i) =>
    line.startsWith('#') ? <h4 key={i}>{line.replace(/^#+\s*/, '')}</h4> : line && <p key={i}>{line}</p>)}</div>;
}
export const limit = (site: string) => !['youtube', 'instagram', 'tiktok', 'x'].includes(site) &&
  <p className={s.notice}>目前只能保存定位和资料，还不能设目标和安排发布。</p>;
export const sourceName = { inherited: '沿用', manual: '本人填写', authorized: '授权读取', simulated: '模拟建议' };
const identifier = (f: Pick<PositionField, 'step' | 'field'>) => f.step + '.' + f.field;
type Actions = { preview: (change: PositionChange) => void; view: PositionView };

export function Add({ view, preview }: Actions) {
  const available = POSITION_PLATFORMS.filter(key => !view.accounts.some(ac => ac.platform === key));
  const [site, choose] = useState(available[0]);
  const [account, type] = useState('');
  if (!site) return <p>可用平台都已添加。选择任一账号即可调整定位。</p>;
  return <>
    <h3>从品牌定稿添加平台</h3>
    <div className={s.tabs}>{available.map(key => <button key={key} aria-pressed={key === site}
      onClick={() => choose(key)}>{platform(key)}</button>)}</div>
    {limit(site)}
    <label>账号标识<input value={account} onChange={e => type(e.target.value)} maxLength={128} placeholder="例如 garden.studio" /></label>
    <p>用字母或数字开头，可包含点、短横线和下划线。先沿用当前定稿，添加后可以单独调整。不连接外部平台。</p>
    <div className={s.actions}><button className={s.primary} disabled={!/^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(account.trim())}
      onClick={() => preview({ action: 'add', platform: site, account })}>预览添加</button></div>
  </>;
}

export function Profile({ ac, view, preview }: Actions & { ac: PositionAccount }) {
  const [name, setName] = useState(ac.name);
  const [bio, setBio] = useState(ac.bio);
  const [assignment, setRole] = useState(ac.assignment);
  const [directions, setDirections] = useState(ac.directions);
  const profile = {
    ...(name.trim() !== ac.name && { name: name.trim() }),
    ...(bio !== ac.bio && { bio }),
    ...(assignment !== ac.assignment && { assignment }),
    ...(directions.join() !== ac.directions.join() && { directions }),
  };
  const source = (field: string) => sourceName[ac.sources[field]?.kind ?? 'inherited'];
  return <>
    <h3>{platform(ac.platform)} 的账号资料</h3>
    <label>名称 · {source('name')}<input value={name} onChange={e => setName(e.target.value)} maxLength={120} /></label>
    <label>简介 · {ac.bio ? source('bio') : '未填写'}<textarea value={bio} rows={3} onChange={e => setBio(e.target.value)} maxLength={500} /></label>
    <div className={s.line}>
      {ac.authorizedName ? <button onClick={() => preview({ action: 'profile', accountId: ac.id, profile: { readName: true } })}>
        读取已授权名称</button> : <small>暂无授权资料，可直接填写</small>}
      <button onClick={() => preview({ action: 'profile', accountId: ac.id, profile: { suggest: true } })}>看模拟建议</button>
    </div>
    <h3>新稿默认分工</h3><small>{source('assignment')} · 已有作品和排期保持原样</small>
    <div className={s.tabs}>{(['primary', 'secondary', 'unset'] as const).map((key, i) =>
      <button key={key} aria-pressed={key === assignment} onClick={() => setRole(key)}>{['主平台', '协作平台', '暂不指定'][i]}</button>)}</div>
    <details><summary>适用方向 · 已选 {directions.length} 项 · {source('directions')}</summary>
      {view.fields.map(f => <label className={s.check} key={identifier(f)}>
        <input type="checkbox" checked={directions.includes(identifier(f))} onChange={e =>
          setDirections(e.target.checked ? [...directions, identifier(f)] : directions.filter(x => x !== identifier(f)))} />
        {f.title} · {f.value || '留空'}</label>)}</details>
    {!!ac.profileHistory.length && <details><summary>资料历史 · {ac.profileSeq} 版</summary>
      {ac.profileHistory.map(h => <p key={h.id}>第 {h.seq} 版 · {h.name} · {h.at.slice(0, 10)}<br/>
        名称来自{sourceName[h.sources.name.kind]} · 简介来自{sourceName[h.sources.bio.kind]}<br/>{h.bio || '简介留空'}</p>)}
    </details>}
    <div className={s.actions}><button className={s.primary} disabled={!name.trim() || !Object.keys(profile).length}
      onClick={() => preview({ action: 'profile', accountId: ac.id, profile })}>预览分工和资料</button>
      {ac.previousProfileId && ac.profileId && <button onClick={() =>
        preview({ action: 'undoProfile', accountId: ac.id, profileId: ac.profileId! })}>撤销上次修改</button>}</div>
  </>;
}

export function Strategy({ ac, view, preview, check }: Actions & { ac?: PositionAccount; check: (id: string) => void }) {
  const [mode, choose] = useState(ac?.mode ?? 'follow');
  const [sourceId, setSource] = useState(view.brandId);
  const [include, select] = useState<string[]>([]);
  const [changes, set] = useState<Record<string, string>>(() =>
    ac && 'fields' in ac.overrides ? Object.fromEntries(ac.overrides.fields.map(f => [identifier(f), f.value])) : {});
  const [lines, replace] = useState<Record<string, string>>(() =>
    ac && 'paragraphs' in ac.overrides ? Object.fromEntries((ac.overrides.paragraphs ?? []).map(x => [x.before, x.after])) : {});
  const [direction, type] = useState('');
  const [target, direct] = useState('');
  const brand = view.history.find(h => h.id === sourceId)!;
  const independent = ac?.mode === 'independent' && mode === 'independent';
  const source = independent ? ac : brand;
  const revising = !ac && view.drafts.some(d => d.id === brand.draftId);
  const removed = Object.keys(changes).filter(key => !source.fields.some(f => identifier(f) === key));
  const fields = source.fields.filter(f => identifier(f) in changes).map(f => ({
    step: f.step, field: f.field, schema: f.schema, value: changes[identifier(f)],
  }));
  const paragraphs = Object.entries(lines).filter(([before, after]) => before !== after).map(([before, after]) => ({ before, after }));
  const changed = !!(fields.length || paragraphs.length);
  const edits = changed ? { reviewed: true as const, overrides: { fields, paragraphs } } : {};
  const invalid = !!removed.length || fields.some(f => f.value.length > 400 ||
    !f.value.trim() && source.fields.find(x => identifier(x) === identifier(f))?.required)
    || paragraphs.some(p => !p.after.trim());
  const follow = !!ac && mode === 'follow';
  const confirmable = ac ? follow || changed || (mode === 'independent' && ac.mode === mode) : changed || sourceId !== view.brandId;
  return <>
    {ac ? <>
      <h3>{platform(ac.platform)} 的定位从哪里来</h3>
      <div className={s.tabs}>{(['follow', 'adapt', 'independent'] as const).map(key =>
        <button key={key} aria-pressed={key === mode} disabled={!ac.sourceId && key !== 'follow'} onClick={() => {
          if (mode !== key && ac.mode === 'independent') { set({}); replace({}); }
          choose(key);
        }}>{modes[key]}</button>)}</div>
      <p>{follow ? '品牌换版时一起更新。' : mode === 'adapt' ? '勾选要单独保留的字段，其他字段跟随品牌更新。'
        : '独立稿保留自己的内容。品牌换版后，需要确认这份稿是否仍适用。'}</p>
    </> : <label>修改定位、增加方向或恢复旧版
      <select value={sourceId} onChange={e => { setSource(e.target.value); set({}); replace({}); type(''); direct(''); }}>
        {view.history.map((h, i) => <option key={h.id} value={h.id}>{h.id === view.brandId ? '当前定稿' : '恢复历史'}
          {' · 第 '}{view.history.length - i} 版 · {h.createdAt.slice(0, 10)}</option>)}
      </select></label>}
    {independent && <>
      <p>正在编辑本账号独立定稿。只修改勾选项和改过的段落。</p>
      <details><summary>对照品牌定稿</summary>
        {brand.fields.map(f => <p key={identifier(f)}>{f.title} · {f.value || '留空'}</p>)}
        {brand.body && <ReportText body={brand.body}/>}
      </details>
    </>}
    {revising && <p role="alert">这份品牌定位正在修改，请先完成草稿再换版。</p>}
    {!!removed.length && !follow && <p role="alert">品牌已移除适配字段，请先核对原设置，暂不能沿用这份适配。</p>}
    {!ac && <details><summary>增加内容方向</summary>
      <label>写入定稿的哪一项<select value={target} onChange={e => direct(e.target.value)}>
        <option value="">选择一项</option>
        {source.fields.map(f => <option key={identifier(f)} value={identifier(f)}>{f.title}</option>)}
      </select></label>
      <label>新方向<input value={direction} maxLength={120} onChange={e => type(e.target.value)} /></label>
      <button disabled={!target || !direction.trim()} onClick={() => {
        const prior = changes[target] ?? source.fields.find(f => identifier(f) === target)?.value;
        set({ ...changes, [target]: [prior, direction.trim()].filter(Boolean).join('、') });
        type('');
      }}>加入本次修改</button>
    </details>}
    {source.fields.map(f => {
      const id = identifier(f);
      const current = ac?.fields.find(x => identifier(x) === id);
      const checked = id in changes;
      return <div key={id} className={s.field}>
        <label className={s.check}>{!follow && <input type="checkbox" checked={checked} onChange={e => {
          const next = { ...changes };
          if (e.target.checked) next[id] = current?.value ?? f.value;
          else delete next[id];
          set(next);
        }}/>}<b>{f.title}</b> · {f.value || '留空'}</label>
        {current && current.value !== f.value && <small>平台原文 · {current.value || '留空'}</small>}
        {checked && !follow && <textarea aria-label={f.title + '修改内容'} rows={2} maxLength={400} value={changes[id]}
          onChange={e => set({ ...changes, [id]: e.target.value })} />}
      </div>;
    })}
    {!follow && source.body && <details><summary>核对报告正文与变动段落</summary>
      {source.body.split('\n').map((line, i) => !line.trim() || line.startsWith('#') ? <h4 key={i}>{line.replace(/^#+\s*/, '')}</h4>
        : <textarea key={i} aria-label={'正文第 ' + (i + 1) + ' 行'} rows={2} maxLength={4000}
          value={lines[line] ?? line} onChange={e => replace({ ...lines, [line]: e.target.value })} />)}
    </details>}
    {!ac && view.accounts.filter(x => x.mode && x.mode !== 'follow' && x.bindingId).map(x => x.reason ?
      <div key={x.id} className={s.notice}>{platform(x.platform)} 上次换版还没确认，请先核对。
        <button onClick={() => check(x.id)}>核对并确认</button></div> : <label className={s.check} key={x.id}>
      <input type="checkbox" checked={include.includes(x.id)} onChange={e => select(e.target.checked ?
        [...include, x.id] : include.filter(id => id !== x.id))}/>同时确认 {platform(x.platform)} 的{modes[x.mode!]}
    </label>)}
    <div className={s.actions}>
    {ac?.previousBindingId && ac.bindingId && <button onClick={() =>
      preview({action: 'undoBinding', accountId: ac.id, bindingId: ac.bindingId!})}>撤销上次定位调整</button>}
    <button className={s.primary} disabled={revising || !!direction.trim() || !confirmable || (!follow && invalid)}
      onClick={() => preview(ac ? { action: 'bind', mode, accountId: ac.id, ...(!follow && edits) }
        : { action: 'brand', sourceId, include, ...edits })}>查看影响</button></div>
  </>;
}
