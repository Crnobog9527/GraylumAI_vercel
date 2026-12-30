/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useRef, useState } from 'react';
import { trpc } from '@/trpc/client';
import { libraryErrorCode, libraryErrorMessage } from '@/lib/library-documents/format';
import { identifyImage, transferImage } from '@/lib/library-documents/production-image';
import s from './my-documents.module.css';

type Job = Awaited<ReturnType<typeof identifyImage>>;

export function ProductionImage({reload}:{reload:()=>void}) {
  const enabled = trpc.library.imageUploadOn.useQuery(undefined,{retry:false,gcTime:0});
  return enabled.data && !enabled.isError ? <ImageForm reload={reload} /> : null;
}

function ImageForm({reload}:{reload:()=>void}) {
  const page = trpc.library.grantPage.useQuery({},{retry:false,gcTime:0});
  const utils = trpc.useUtils();
  const run = trpc.library.imageUpload.useMutation({retry:false}).mutateAsync;
  const [brand,choose] = useState('');
  const [notice,tell] = useState('');
  const [busy,setBusy] = useState(false);
  const [cancelling,setCancelling] = useState(false);
  const [job,save] = useState<Job>();
  const active = useRef<AbortController | null>(null);
  const brands = page.data?.brands ?? [];
  const selected = brand || (brands.length === 1 ? brands[0]!.id : '');
  const input = useRef<HTMLInputElement>(null);

  function reset(current:Job, message:string) {
    sessionStorage.removeItem(current.key);
    save(undefined);
    tell(message);
    void utils.library.grantPage.invalidate();
    reload();
  }

  async function cancel(current:Job) {
    setCancelling(true);
    tell('正在核对上传状态…');
    try {
      const result = await run({action:'abort',file:current.input});
      reset(current,result.status === 'ready' ? '图片已经保存。' : '已取消，临时文件和预留空间将自动清理。');
    } catch (error) {
      if (libraryErrorCode(error) === 'LIBRARY_NOT_FOUND') reset(current,'没有待传的图片。');
      else tell('还没确认取消结果，请联网后重试取消。');
    }
  }

  async function upload(file?:File, discard = false) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    let current = job;
    try {
      if (discard && current) return await cancel(current);
      if (file) {
        tell('正在检查图片…');
        current = await identifyImage(file,selected);
        save(current);
      }
      if (!current) return;
      tell('正在核对剩余空间…');
      await transferImage(current,run,controller.signal,tell);
      reset(current,'已保存为品牌私有图片。可在下方管理账号授权。');
    } catch (error) {
      if (!current) {
        tell(error instanceof Error && error.message === 'IMAGE_SIZE'
          ? '请选择非空且不超过 32 MB 的图片。' : '请重新选择 JPEG、PNG 或 WebP 图片。');
      } else if (controller.signal.aborted) {
        await cancel(current);
      } else {
        const code = libraryErrorCode(error);
        if (code === 'LIBRARY_IMAGE_INVALID') reset(current,'图片格式不符、损坏或像素过多，请换一张静态图片。');
        else if (code && !['LIBRARY_UNAVAILABLE','LIBRARY_UPLOAD_UNAVAILABLE','LIBRARY_UPLOAD_INCOMPLETE'].includes(code)) {
          reset(current,libraryErrorMessage(error));
        } else tell('上传中断，重试只补传缺少的部分。');
      }
    } finally {
      setCancelling(false);
      active.current = null;
      setBusy(false);
    }
  }

  return <section className={s.panel}>
    <h2>上传制作图</h2>
    <p className={s.hint}>JPEG、PNG、WebP 静态图，单张最多 32 MB、4000 万像素。原图占用资料库空间，默认仅自己可用。</p>
    <p className={s.hint}>中断后可在本页重试。取消或过期后会自动清理分片，空间将在清理后释放。</p>
    <div className={s.purposes}>
      <select aria-label="制作图所属品牌" disabled={busy || !!job} value={selected} onChange={e => choose(e.target.value)}>
        <option value="">请选择品牌</option>
        {brands.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
      <input hidden ref={input} type="file" accept="image/jpeg,image/webp,image/png" onChange={e => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) void upload(file);
      }} />
      {!job && <button className={s.pick} aria-disabled={busy || !selected} disabled={busy || !selected} onClick={() => input.current?.click()}>选择制作图</button>}
      {job && !busy && <button className={s.pick} onClick={() => void upload()}>继续上传</button>}
      {job && <button className={s.linkButton} disabled={cancelling} onClick={() => {
        if (!busy) return void upload(undefined,true);
        setCancelling(true);
        tell('正在取消上传…');
        active.current?.abort();
      }}>{cancelling ? '正在取消…' : '取消上传'}</button>}
    </div>
    {page.isError ? <button onClick={() => void page.refetch()}>品牌读取失败，重试</button> :
      page.data && !brands.length && <p className={s.hint}>请先在工作区创建品牌。</p>}
    <p role="status" className={s.hint}>{notice}</p>
  </section>;
}
