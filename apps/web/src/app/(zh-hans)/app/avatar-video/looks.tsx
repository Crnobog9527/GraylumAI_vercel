/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { AudioLines, Equal, Plus } from 'lucide-react';
import s from './creation.module.css';

export const looks = ['米白西装 · 播客间', '深蓝衬衫 · 书房', '珊瑚针织衫 · 户外'];

// Illustrations only. Local media never becomes an input to a rendering service.
export function Portrait({ look = 0, smile = false }: { look?: number; smile?: boolean }) {
  const shirt = ['#fff2d8', '#284463', '#db644c'][look];
  return <svg viewBox="0 0 160 200" aria-hidden="true" width="160" height="200">
    <rect width="160" height="200" fill={['#c48d72', '#9bb2ae', '#b9deda'][look]} />
    {look === 0 ? <>
      <path fill="none" stroke="#b37a61" strokeWidth="7" strokeDasharray="2 11" d="M0 0H160V160H0Z" />
      {Array.from({ length: 14 }, (_, i) => <path key={i} stroke="#a76853" strokeWidth="3" d={'M' + (i * 12) + ' 0v200'} />)}
      <circle cx="129" cy="38" r="21" fill="#ffde91" /><circle cx="129" cy="38" r="14" fill="#fff1bf" />
    </> : look === 1 ? <>
      <path fill="#526e69" d="M0 20h160v6H0zM0 86h160v6H0z" />
      <path fill="#eec79d" d="M6 42h11v44H6zM20 36h10v50H20zM130 40l10-3 13 45-10 3z" />
    </> : <>
      <circle cx="34" cy="37" r="21" fill="#ffedbd" />
      <path fill="#628970" d="M0 87Q8 62 35 72Q76 75 96 98Q145 56 160 62V200H0Z" />
    </>}
    <path fill="#302432" d="M81 22Q36 16 34 75T18 137Q84 163 145 137Q129 113 127 71T81 22" />
    <path fill="#e09a77" d="M65 96h30l3 29 20 8-36 48-37-47 18-10z" />
    <path fill="#b56f55" d="M65 102h30v11l-28 8z" />
    <path fill="#f7b68e" d="M44 66Q68 64 92 39Q98 56 116 66L112 89Q107 105 82 114Q56 108 49 89Z" />
    <path d="M54 70q7-5 15-1M91 69q8-4 15 1" fill="none" stroke="#57342d" strokeWidth="2.6" strokeLinecap="round" />
    <g fill="#392936"><ellipse cx="63" cy="77" rx="2.7" ry="3.2" /><ellipse cx="98" cy="77" rx="2.7" ry="3.2" /></g>
    <path d="M80 77l-4 11h6" stroke="#d58165" fill="none" strokeWidth="2" />
    <path d={smile ? 'M68 94Q80 97 93 93Q83 112 68 94' : 'M71 95Q81 99 90 94'} fill="#ad4841" stroke="#a34640" strokeWidth="2" />
    {smile && <path fill="#fff" d="M70 95Q80 97 91 94Q84 103 70 95" />}
    <circle cx="45" cy="91" r="4" fill="#f3ce76" /><circle cx="115" cy="91" r="4" fill="#f3ce76" />
    <path fill={shirt} d="M0 200l7-46q2-12 19-17l35-14q17 24 39 0l34 14q17 5 19 17l7 46z" />
    {look !== 2 && <path fill={look ? '#456584' : '#dfc6a6'} d="M58 121l-20 15 17 7-10 10 32 47zM102 121l20 15-17 7 10 10-32 47z" />}
    {!look && <g transform="rotate(-28 120 151)">
      <path d="M120 144v35l34 28" stroke="#352938" strokeWidth="8" fill="none" />
      <rect x="108" y="121" width="24" height="47" rx="12" fill="#282230" />
      <path d="M113 130h14m-14 6h14m-14 6h14" stroke="#867d88" strokeWidth="2" />
    </g>}
  </svg>;
}

export function Formula() {
  return <div className={s.formula}>
    <div><Portrait /><span>外观</span></div>
    <Plus />
    <div className={s.motion}><Portrait look={1} smile /><span>动作</span></div>
    <Plus />
    <div className={s.voice}><AudioLines /><span>音色</span></div>
    <Equal />
    <div><Portrait smile /><span>数字分身</span></div>
  </div>;
}
