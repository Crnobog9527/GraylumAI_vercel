/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { trpc } from '@/trpc/client';
import { artworkIO } from './artwork-data';
import { Images, X } from 'lucide-react';
import type { CanvasData } from '@repo/api/src/shared/growth';
import type { ArtworkChoices, ArtworkImage, ArtworkKey, ArtworkPage, ArtworkSave } from '@repo/api/src/shared/growth';
import { useWorkspaceLeaveGuard } from '../workspace-history';
import { PLATFORMS } from '../platforms';
import { keyOf, type Detail, type Target } from './platform-data';
import { imageRef, usages, type ArtworkIO, type Photo, type Usage, type Version } from './artwork-data';
import s from './platform.module.css';
import a from './artwork.module.css';

type Context = { io:ArtworkIO; scope:ArtworkKey };

function Picture({io,scope,photo}:Context & {photo:Photo}) {
  const holder = useRef<HTMLSpanElement>(null);
  const [url,setUrl] = useState('');
  const [failed,fail] = useState(false);
  const preview = useEffectEvent(() => io.preview(scope,photo));
  useEffect(() => {
    let live = true;
    let sequence = 0;
    async function read() {
      const turn = ++sequence;
      setUrl('');
      try {
        const result = await preview();
        if (!result.jpeg || result.jpeg.length >= 200000 || !/^[A-Za-z0-9+/]+=*$/.test(result.jpeg)) throw Error();
        if (live && turn === sequence) {
          fail(false);
          setUrl('data:image/jpeg;base64,' + result.jpeg);
        }
      } catch {
        if (live && turn === sequence) fail(true);
      }
    }
    let visible = false;
    const refresh = () => {
      if (visible && !document.hidden) void read();
      else {
        sequence++;
        setUrl('');
      }
    };
    const observer = new IntersectionObserver(entries => {
      visible = entries.some(entry => entry.isIntersecting);
      refresh();
    });
    observer.observe(holder.current!);
    document.addEventListener('visibilitychange',refresh);
    window.addEventListener('focus',refresh);
    const timer = window.setInterval(refresh,55000);
    return () => {
      live = false;
      observer.disconnect();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange',refresh);
      window.removeEventListener('focus',refresh);
    };
  },[photo.id,photo.accessRevision,photo.version,photo.claimRevision]);
  return <span ref={holder} className={a.photo}>
    {failed ? '图片不可用' : !url ? '读取中…' :
      <img className={a.photo} alt={photo.name} src={url} referrerPolicy="no-referrer" onError={() => fail(true)}/>}
  </span>;
}

type Props = {
  data:CanvasData; target:Target; detail:Detail; io:ArtworkIO; dirty:boolean; disabled:boolean;
};

export function ArtworkEntry(props:Omit<Props,'io'>) {
  const {client} = trpc.useUtils();
  const [enabled,enable] = useState(false);
  const check = useEffectEvent(async () => {
    try { return await client.library.imageUploadOn.query(); } catch { return false; }
  });
  useEffect(() => {
    let live = true;
    void check().then(value => { if (live) enable(value); });
    return () => { live = false; };
  },[]);
  return enabled ? <Artwork {...props} io={artworkIO(client)}/> : null;
}

export function Artwork({data,target,detail,io,dirty,disabled}:Props) {
  const [opened,open] = useState(false);
  const [saved,remember] = useState<number>();
  const {targetId,selectedId,bindingId,targetRevision} = detail;
  const scope = selectedId && { ...keyOf(data), targetId, selectedId, bindingId, targetRevision,
    accountId:target.accountId, manifestRevision:data.view.manifestRevision };
  return <div className={a.actions}>
    <button disabled={disabled || dirty || !scope} onClick={() => open(true)}><Images size={16}/>封面和配图</button>
    <small>{dirty || !scope ? '请先保存平台稿' : saved ? '已存第 '+saved+' 版 · 仅制作预览' : '仅制作预览'}</small>
    {opened && scope && <Editor io={io} scope={scope} title={detail.content?.title || data.title}
      platform={PLATFORMS[target.platform].name} close={() => open(false)} remembered={remember}/>}
  </div>;
}

function Editor({io,scope,title,platform,close,remembered}:Context & {
  title:string; platform:string; close:()=>void; remembered:(version:number)=>void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const lock = useRef(false);
  const [page,setPage] = useState<ArtworkPage>();
  const [choices,list] = useState<ArtworkChoices>();
  const [images,select] = useState<ArtworkImage[]>([]);
  const [direction,edit] = useState('');
  const [usage,pick] = useState<Usage>('cover');
  const [dirty,mark] = useState(false);
  const [busy,wait] = useState(false);
  const [message,tell] = useState('');
  const [pending,hold] = useState<ArtworkSave>();
  const [blocked,block] = useState(false);
  const [showPicker,show] = useState(false);
  const key = 'artwork/'+scope.workItemId+'/'+scope.targetId;
  const latest = page?.versions[0];
  const current = latest?.selectedId === scope.selectedId ? latest : undefined;
  const claims = images.filter(i => i.claimRevision !== null);
  const destination = choices && '品牌「'+choices.brand+'」的 '+platform+' 账号「'+choices.account+'」';
  useWorkspaceLeaveGuard(dirty,busy || !!pending);

  async function run(task:()=>Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    wait(true);
    tell('');
    try { await task(); }
    catch { tell('暂时无法读取，请刷新画布并核对稿件与授权。'); }
    finally {
      lock.current = false;
      wait(false);
    }
  }
  async function load() {
    const next = await io.history(scope);
    const first = next.versions[0];
    const match = first?.selectedId === scope.selectedId ? first : undefined;
    setPage(next);
    select(match?.images ?? []);
    edit(match?.direction ?? '');
    list(undefined);
    show(false);
    block(false);
    mark(false);
    if (match) remembered(match.version);
  }
  const initialize = () => run(async () => {
    const requestId = sessionStorage.getItem(key);
    if (requestId) {
      const result = await io.receipt(requestId);
      tell(result ? '已查回上次保存的第 '+result.version+' 版。' : '上次保存尚无回执，请核对历史。');
      if (result) sessionStorage.removeItem(key);
    }
    await load();
  });
  const start = useEffectEvent(initialize);
  useEffect(() => {
    dialog.current!.showModal();
    void start();
  },[]);
  function leave() {
    if (!busy && (!dirty || window.confirm('放弃这次未保存的修改？已上传的私有图片仍会保留。'))) close();
  }
  function choosePhoto(photo:Photo, slot:Usage = usage) {
    if (images.some(i => i.id === photo.id)) return tell('这张图已选用，请先移除原用途。');
    if (slot === 'illustration' && images.filter(i => i.usage === slot).length >= 20) return tell('配图最多选 20 张。');
    select([...images.filter(i => slot === 'illustration' || i.usage !== slot),{...photo,usage:slot}]);
    mark(true);
    show(false);
    tell('已选为'+usages[slot]+'，保存后生效。');
  }
  function browse(afterId?:string) {
    void run(async () => {
      list(await io.choices({...scope,afterId}));
      show(true);
    });
  }
  function upload(file?:File) {
    if (!file || busy || pending || blocked || !page) return;
    void run(async () => {
      tell('正在检查图片…');
      try {
        const documentId = await io.upload(file,new AbortController().signal,tell);
        const next = await io.choices({...scope,documentId});
        list(next);
        const photo = next.items.find(item => item.id === documentId);
        if (photo) choosePhoto(photo);
        else tell('已上传，请从资料库重新选用。');
      } catch (e) {
        const reason = e instanceof Error ? e.message : '';
        tell(reason === 'IMAGE_SIZE' || reason === 'IMAGE_FORMAT' || reason === 'LIBRARY_IMAGE_INVALID'
          ? '请选择 32 MB 内的有效 JPEG、PNG 或 WebP 静态图。' : '未能确认上传，请重选同一文件续传，或在资料库核对。');
      }
    });
  }
  function save(source?:Version) {
    const base = {...scope,requestId:crypto.randomUUID(),parentId:latest?.versionId ?? null,confirmed:true as const};
    const input:ArtworkSave = pending ?? (source ? {...base,action:'restore',sourceId:source.versionId} : {
      ...base,action:'save',direction,images:images.map(i => ({...imageRef(i),usage:i.usage})),
    });
    if (!pending && source && !window.confirm('将第 '+source.version+' 版恢复到这版稿件？会另存新版，原历史保留。')) return;
    if (!pending && !source && claims.length && (!destination ||
      !window.confirm('将「'+claims.map(i=>i.name).join('、')+'」归到'+destination+'，并保存本版包装？'))) return;
    void run(async () => {
      sessionStorage.setItem(key,input.requestId);
      let result;
      try {
        result = await io.save(input,!!pending);
      } catch (e) {
        if (e instanceof Error && /^GROWTH_(?!UNAVAILABLE)/.test(e.message)) {
          sessionStorage.removeItem(key);
          hold(undefined);
          block(true);
          select([]);
          list(undefined);
          tell('稿件或图片授权已变。请复制要保留的方向，关闭后刷新画布再选。');
        } else {
          hold(input);
          tell('暂未收到回执，核对原请求不会重复保存。');
        }
        return;
      }
      sessionStorage.removeItem(key);
      hold(undefined);
      mark(false);
      block(true);
      remembered(result.version);
      try {
        await load();
        tell('已保存第 '+result.version+' 版。');
      } catch { tell('已保存，重新打开可查看最新版本。'); }
    });
  }
  const ctx = {io,scope};
  return <dialog ref={dialog} className={s.dialog+' '+a.panel} aria-label="封面和配图" onCancel={e => {e.preventDefault();leave();}}>
    <header><strong>{platform} · 封面和配图</strong>
      <button aria-label="关闭包装" disabled={busy} onClick={leave}><X size={16}/></button></header>
    <div className={a.body}>
      {!page && !busy && <button onClick={() => void initialize()}>重新读取</button>}
      {page && <fieldset disabled={busy || !!pending || blocked}>
        <div><b>{title}</b><p>仅供制作预览，图片和参考都不会自动发布。</p></div>
        {latest && !current && <p>平台稿已换版。旧图保留在历史中，可核对后恢复。</p>}
        {!!current?.unavailable && <p role="alert">有 {current.unavailable} 张图片已失效，保存新版将移除失效引用。手写方向保留。</p>}
        <label>封面方向<textarea rows={2} maxLength={2000} value={direction} placeholder="例如，产品靠右，左边留出标题位置"
          onChange={e => {edit(e.target.value);mark(true);}}/></label>
        <div className={a.actions} role="group" aria-label="图片用途">
          {(Object.keys(usages) as Usage[]).map(u => <button key={u} aria-pressed={usage===u}
            onClick={() => pick(u)}>{usages[u]}</button>)}
        </div>
        <div className={a.drop} onDragOver={e => e.preventDefault()} onDrop={e => {
          e.preventDefault();
          if (e.dataTransfer.files.length !== 1) return tell('请一次拖入一张图片。');
          upload(e.dataTransfer.files[0]);
        }}>
          <div className={a.actions}>
            <input type="file" hidden ref={fileInput} accept="image/jpeg,image/png,image/webp" onChange={e => {
              upload(e.target.files?.[0]);
              e.target.value = '';
            }}/>
            <button onClick={() => fileInput.current?.click()}>上传{usages[usage]}</button>
            <button onClick={() => showPicker ? show(false) : browse()}>{showPicker ? '收起资料库' : '从资料库选图'}</button>
          </div>
          <small>也可拖入一张 JPEG、PNG 或 WebP，最多 32 MB。上传先存入个人资料库，占用一次空间。</small>
        </div>
        {showPicker && choices && <>
          <small>{destination} · 未归属的图片将在保存时确认授权。</small>
          {!choices.items.length && <p>没有可用的自带图，请上传或核对资料库授权。</p>}
          <div className={a.tiles}>{choices.items.map(photo =>
            <button key={photo.id} disabled={images.some(i => i.id === photo.id)} onClick={() => choosePhoto(photo)}>
              <Picture {...ctx} photo={photo}/><span>{photo.name} · {photo.claimRevision === null ? '已授权' : '未归属'}</span>
            </button>)}</div>
          <div className={a.actions}>
            <button onClick={() => browse()}>回到第一页</button>
            {choices.more && <button onClick={() => browse(choices.items.at(-1)?.id)}>下一页</button>}
          </div>
        </>}
        <div className={a.images}>{images.map(photo => <div key={photo.id} className={a.item+(photo.usage==='cover'?' '+a.cover:'')}>
          <Picture {...ctx} photo={photo}/><small>{usages[photo.usage]} · {photo.name}</small>
          <button onClick={() => {select(images.filter(i=>i.id!==photo.id));mark(true);}}>移除{usages[photo.usage]}</button>
        </div>)}</div>
        {!!claims.length && <small>保存时将确认 {claims.length} 张图片归到{destination}。</small>}
        {!!page.versions.length && !blocked && <details>
          <summary>制作历史 · 最新第 {latest!.version} 版</summary>
          {page.versions.map(v => <div key={v.versionId} className={a.past}>
            <b>第 {v.version} 版 · 平台稿 v{v.manuscript}{v===current && ' · 当前'}</b>
            <p>{v.direction}</p>
            <div className={a.images}>{v.images.map(photo => <div key={photo.id} className={a.item}>
              <Picture {...ctx} photo={photo}/><small>{usages[photo.usage]} · {photo.name}</small>
              {!images.some(i => i.id === photo.id) &&
                <button onClick={() => choosePhoto(photo,photo.usage)}>选用此{usages[photo.usage]}</button>}
            </div>)}</div>
            {v.unavailable ? <small>图片已失效，无法整版恢复。</small> : v!==current &&
              <button disabled={dirty} onClick={() => save(v)}>恢复第 {v.version} 版并另存</button>}
          </div>)}
          {page.more && <button onClick={() => void run(async () => {
            const next = await io.history({...scope,before:page.versions.at(-1)?.version});
            setPage({...next,versions:[...page.versions,...next.versions]});
          })}>更早版本</button>}
        </details>}
      </fieldset>}
      {blocked && <textarea aria-label="取回封面方向" readOnly value={direction}/>}
    </div>
    <footer><span role="status">{message || (busy ? '处理中…' : dirty ? '尚未保存' : '只影响当前平台')}</span>
      <button className={a.primary} disabled={busy || blocked || (!pending && !dirty)} onClick={() => save()}>
        {pending ? '核对原请求' : claims.length ? '确认归属并保存' : '保存包装'}</button></footer>
  </dialog>;
}
