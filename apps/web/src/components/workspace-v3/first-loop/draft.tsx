/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
export type Packaging = { topic: string; title: string; cover: string; caption: string };
export type Script = Packaging & { id: string; text: string };
export type Draft = { packaging: Packaging | null; script: Script | null };

export function matchesPackaging(a: Packaging, b: Packaging) {
  return a.topic === b.topic && a.title === b.title && a.cover === b.cover && a.caption === b.caption;
}

export function savePackaging(draft: Draft, input: Packaging): Draft {
  const packaging = {
    topic: input.topic.trim(), title: input.title.trim(), cover: input.cover.trim(), caption: input.caption.trim(),
  };
  if (Object.values(packaging).some(value => !value) || packaging.topic.length > 200
    || packaging.title.length > 200 || packaging.cover.length > 300 || packaging.caption.length > 2000) {
    throw new Error('INVALID_PACKAGING');
  }
  return { ...draft, packaging };
}

export function saveScript(draft: Draft, selected: Packaging, text: string, id: string): Draft {
  if (!draft.packaging || !matchesPackaging(selected, draft.packaging)) throw new Error('PACKAGING_CHANGED');
  const value = text.trim();
  if (!value || value.length > 8000) throw new Error('INVALID_SCRIPT');
  if (draft.script && matchesPackaging(draft.script, selected) && draft.script.text === value) return draft;
  if (!id || id === draft.script?.id) throw new Error('VERSION_REUSED');
  return { ...draft, script: { ...draft.packaging, text: value, id } };
}

export function DraftSteps({ topic, draft, onSave }: {
  topic: string; draft: Draft; onSave: (draft: Draft) => void;
}) {
  const { packaging, script } = draft;
  const current = packaging?.topic === topic ? packaging : null;
  return <>
    <form onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const field = (name: string) => String(data.get(name) ?? '').trim();
      onSave(savePackaging(draft, { topic, title: field('title'), cover: field('cover'), caption: field('caption') }));
    }}>
      <h2>包装</h2>
      {packaging && !current && <p>选题已换。请检查下面的旧包装，再确认使用。</p>}
      <label>标题<input name="title" required maxLength={200} defaultValue={packaging?.title ?? topic} /></label>
      <label>封面构思<input name="cover" required maxLength={300} defaultValue={packaging?.cover}
        placeholder="例如，成品切面特写" /></label>
      <label>简介<textarea name="caption" required maxLength={2000} defaultValue={packaging?.caption} /></label>
      <button type="submit">确认包装</button> <button type="reset">放弃编辑</button>
    </form>
    {current && <form onSubmit={event => {
      event.preventDefault();
      const value = String(new FormData(event.currentTarget).get('script') ?? '');
      onSave(saveScript(draft, current, value, crypto.randomUUID()));
    }}>
      <h2>脚本</h2>
      <p>按已确认的「{current.title}」写稿，开头先呈现结果。</p>
      {script && !matchesPackaging(current, script) && <p role="status">包装已变，下面保留原稿。请核对后重新保存。</p>}
      <label>视频稿<textarea name="script" rows={7} required maxLength={8000} defaultValue={script?.text} /></label>
      <button type="submit">保存稿子</button> <button type="reset">放弃编辑</button>
    </form>}
  </>;
}
