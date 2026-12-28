/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useRef, useState } from 'react';
import { Hash } from 'lucide-react';
import { captionTooLong } from '@/lib/publish-monitor/publish-flow';
import { PLATFORMS } from '../platforms';
import type { Platform, TextFields } from './platform-data';
import s from './platform.module.css';
import w from './writing.module.css';

type Supported = 'instagram' | 'tiktok';
type Suggestion = { tag: string; source: string };
const key = (value: string) => value.normalize('NFKC').toLowerCase();
const skip = new Set([
  '这个 那个 一个 今天 怎么 如何 可以 我们 你们 就是 模拟 脚本 实际 例子 一次 先看 再试一次',
  '为什么 怎样 什么 哪些 你的 我的 他的 她的 自己 总是 因为 所以 但是 如果 没有 也能 都会',
  '很多 一点 这样 注意 遇到 问题 在家 方法 成功 其实 非常 需要 这些 那些 还有 现在 一起 分享',
  'the and for this with your are you how to at it is if on in by an of or as do be we my its was were',
  'why what when where who which can could would should will from that have has had does did our they them',
  'then than but not into about just get want make think easier better start here there some home fresh',
].join(' ').split(' '));

const singleStops = '比的了着过也在有是一二三四五六七八九十个这那我你他她它和或与把被就都能会要做教用让从到来去很不更最吗呢吧啊';
const existingTags = (text: string) => Array.from(key(text).matchAll(/#([\p{L}\p{M}\p{N}_]+)/gu), m => m[1]);

function* words(segmenter: Intl.Segmenter, plain: string) {
  // ICU can split a name into a word and a single Han character, or a compound into individual characters.
  let pending = '';
  let singleRun = false;
  for (const {segment, isWordLike} of segmenter.segment(plain)) {
    const single = /^\p{Script=Han}$/u.test(segment);
    const usable = isWordLike && !skip.has(key(segment)) && !(single && singleStops.includes(segment));
    if (single && usable && !pending.endsWith(segment) && ((singleRun && pending.length < 4) ||
      (/^\p{Script=Han}{2}$/u.test(pending) && '克斯尔特亚式感风'.includes(segment)))) {
      pending += segment;
      continue;
    }
    if (pending) yield pending;
    pending = usable ? segment : '';
    singleRun = single && !!pending;
  }
  if (pending) yield pending;
}

// Only use text already visible in this platform version. Never inspect another target or the media library.
export function hashtagIdeas(platform: Supported, text: TextFields) {
  const seen = new Set(existingTags(text.description));
  const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
  const suggestions: Suggestion[] = [];
  const sources = [
    [text.title, '标题'], [text.description, '原简介'], [text.body, platform === 'tiktok' ? '视频脚本' : '稿件'],
  ];
  // Prefer the title on Instagram and the spoken words on TikTok. Leave room for more than one source.
  if (platform === 'tiktok') sources.reverse();
  for (const [value, source] of sources) {
    const plain = value.normalize('NFKC')
      .replace(/(?:https?:\/\/|www\.)\S+|(?<!\S)\S*@\S+|#[\p{L}\p{M}\p{N}_]+/giu, ' ');
    let added = 0;
    for (const segment of words(segmenter, plain)) {
      const word = key(segment);
      if (!/^\p{L}[\p{L}\p{M}\p{N}_]{1,29}$/u.test(segment) || skip.has(word) || seen.has(word)) continue;
      seen.add(word);
      suggestions.push({ tag: '#' + segment, source });
      if (++added === 2 || suggestions.length === 5) break;
    }
    if (suggestions.length === 5) break;
  }
  return suggestions;
}

type Props = {
  platform: Platform; text: TextFields; version: number; dirty: boolean; final: boolean;
  apply: (description: string) => void; undo?: () => void;
};

export function PlatformHashtags({ platform, text, version, dirty, final, apply, undo }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [ideas, setIdeas] = useState<Suggestion[]>([]);
  const [selected, select] = useState<string[]>([]);
  const name = PLATFORMS[platform].name;
  if (platform !== 'instagram' && platform !== 'tiktok') {
    return <small>{name} 暂不提供话题标签建议，可直接编辑简介。</small>;
  }
  if (dirty) return <small>请先保存或放弃本平台的修改，再添加话题标签。</small>;
  if (final) return <small>要加话题标签，请先另起新版。</small>;
  const existing = existingTags(text.description).length;
  function show(target: Supported) {
    const next = hashtagIdeas(target, text);
    setIdeas(next);
    select(next.slice(0, Math.max(0, Math.min(3, 5 - existing))).map(item => item.tag));
    dialog.current?.showModal();
  }
  const tags = ideas.filter(item => selected.includes(item.tag)).map(item => item.tag);
  const after = [text.description, tags.join(' ')].filter(Boolean).join('\n');
  const tooLong = captionTooLong(after, [platform]).length > 0;
  return <div className={s.buttons}>
    <button onClick={() => show(platform)}><Hash size={15}/>加话题标签</button>
    {undo && <button onClick={undo}>撤销添加标签</button>}
    <dialog ref={dialog} className={s.dialog + ' ' + s.hashtags} aria-label={name + ' 话题标签'}>
      <h3>{name} 话题标签<small>第 {version} 版</small></h3>
      <p>根据本版稿件演示，不代表实时热度。</p>
      {ideas.length ? <>
        <fieldset className={s.list}>
          <legend>选择要追加的标签 <small>已有 {existing} 个，建议共 3–5 个</small></legend>
          {ideas.map(({ tag, source }) => <label key={tag} className={s.check}>
            <input type="checkbox" checked={selected.includes(tag)}
              onChange={e => select(e.target.checked ? [...selected, tag] : selected.filter(v => v !== tag))}/>
            <b>{tag}</b><small>来自{source}</small>
          </label>)}
        </fieldset>
        <div className={s.field}><strong>原简介</strong><p tabIndex={0}>{text.description || '未填写'}</p></div>
        <div className={s.field}>
          <strong aria-live="polite">确认后的简介 · {Array.from(after).length} 字</strong>
          <p tabIndex={0}>{after || '未填写'}</p>
        </div>
        {tooLong && <p role="alert">超出 {name} 简介长度限制，请少选标签或先缩短原文。</p>}
      </> : <p>没有找到可追加的新词。已有标签会保留，你也可以直接编辑简介。</p>}
      <div className={s.buttons}>
        <button onClick={() => dialog.current?.close()}>不加了</button>
        {!!ideas.length && <button className={w.next} disabled={!tags.length || tooLong} onClick={() => {
          dialog.current?.close();
          apply(after);
        }}>确认添加 {tags.length} 个标签</button>}
      </div>
    </dialog>
  </div>;
}
