/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createRoot } from 'react-dom/client';
import { CoachStart, Interview } from '../interview';
import { stepBody } from '@/components/opc/capture-state';
import { stepConfirmation } from '../../../../../../../packages/api/src/shared/opcStepConfirmation';
import styles from '../../position-start/position.module.css';

const request = (url, init) => fetch(url, { ...init, headers:{ ...init?.headers, 'x-fixture':document.querySelector('#scenario')?.value ?? 'normal' } });
async function call(url, data) {
  const response = await request(url, data ? { method:'POST', body:JSON.stringify(data) } : {});
  if (!response.ok) throw new Error('conflict');
  return response.json();
}
const read = async () => {
  const draft = await call('/read');
  return {...draft,stepConfirmation:{ about:stepConfirmation(draft.information.about,draft.snapshot.steps.about.valid) }};
};
const io = { access: target => call('/access',target), start: input => call('/start',input), read, request,
  save:input=>call('/save',input), resolve:input=>call('/resolve',input),
  confirm: async input => {
    const draft = await read();
    const result = await call('/confirm',{...input,body:stepBody(draft.information.about.schema,input.values)});
    const latest = result.draft;
    return {ok:true, draft:{...latest,stepConfirmation:{ about:stepConfirmation(latest.information.about,true) }} };
  },
};
async function mount() {
  const {id,started} = await call('/state');
  const reload = () => location.reload();
  createRoot(document.getElementById('root')).render(<>
    <div id="test">本机模拟 · 无真实调用，不扣积分
      <select id="scenario" aria-label="模拟场景">
        <option value="normal">正常</option><option value="slow">慢回复</option><option value="lost">断线后保存</option>
        <option value="notes">整理失败</option><option value="limit">整理时到日限</option><option value="denied">撤权</option>
      </select>
      <button onClick={async()=>{await call('/reset',{});reload();}}>新建模拟案例</button>
    </div>
    <main><section><div className={styles.canvas}>
      <header><h2>账号定位</h2></header>
      {started ? <Interview id={id} io={io}/> : <CoachStart actor={id.actor} io={io} created={reload}/>}
    </div></section></main>
  </>);
}
void mount();
