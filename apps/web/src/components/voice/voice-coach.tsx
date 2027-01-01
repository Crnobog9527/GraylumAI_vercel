/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { CoachPanel, Decision, useThread, type Values } from '../assistant-preview/panel';
import type { VoiceProfile } from '@/lib/voice/format';
import s from './voice-coach.module.css';

const labels = {tone:'语气和口吻',sentenceLength:'句子长短和节奏',openings:'怎么开头',stance:'观点和表态',
  phrases:'常用的说法',avoid:'不会用的说法',platforms:'各平台的差别'};
const questions = [
  {key:'tone',prompt:'没有文章也可以先聊三句。你平时和客人说话，更像哪种？',choices:['像和熟客聊天','干脆，直接说重点','温和，有耐心','爱开玩笑']},
  {key:'sentenceLength',prompt:'一句话通常说多长？',choices:['短句，一句一件事','会把来龙去脉讲完']},
  {key:'avoid',prompt:'有没有你绝对不想出现的词？',choices:['绝绝子、家人们','赋能、闭环','没有特别的']},
];
const options=['更直接一点','更轻松一点','句子再短一点','更专业一点'];
const sample='先别急着脱模，蛋糕刚刚出炉，还要等十分钟。';

function rewrite(example:string) {
  return '同一句演示\n「'+example+'」\n像你吗？';
}

const stronger:Record<string,string>={
  '别急着脱模。等十分钟，蛋糕才不容易裂。':'现在别脱模。等足十分钟，别让蛋糕裂了。',
  '蛋糕也要缓口气，再给它十分钟吧。':'别催啦，蛋糕刚下班。让它歇十分钟再脱模吧！',
  '让蛋糕再歇十分钟，我们再轻轻脱模吧。':'不着急，陪蛋糕再等十分钟，咱们慢慢脱模就好。',
  '出炉后静置十分钟再脱模，避免蛋糕开裂。':'为降低开裂风险，建议出炉后静置十分钟，再沿模具边缘脱模。',
  '等十分钟。再脱模。':'十分钟后脱模。',
  '蛋糕为什么总裂？试试等十分钟再脱模。':'又裂了？先等十分钟再脱模。',
};

function intensify(proposal:Values, previous:Values) {
  const example=stronger[proposal.example];
  if(!example) return {reply:'这一档已经很明显了。还想调整哪里？'};
  const next={...proposal};
  for(const key of ['tone','sentenceLength','openings','stance']) {
    if(next[key] && next[key]!==previous[key] && !next[key].endsWith('再明显一些')) next[key]+='，再明显一些';
  }
  return {reply:'力度加了一档。'+rewrite(example),proposal:{...next,example}};
}

function suggest(text:string, current:Values) {
  if (/^不用(太|那么|这么)?长[。！! ]*$/.test(text)) text='句子再短一点';
  const changes: Values = {};
  const platform=text.match(/TikTok|Instagram|YouTube|小红书|抖音|微博|微信|\bX\b/i);
  const word=text.match(/(别说|不用|别用|不要用|禁用|常说|多用|多说|喜欢说)[「“" ]*([^」”"，。,！!]+)/);
  if(platform) changes.platforms=[current.platforms,text].filter(Boolean).join(' · ');
  else if(word) {
    const key=/常说|多用|多说|喜欢说/.test(word[1])?'phrases':'avoid';
    const terms=new Set([...(current[key]||'').split(/[，、,]/),word[2].trim()].filter(Boolean));
    if(terms.size>12) return {reply:'词条已满 12 条，请先整理原有词条。'};
    changes[key]=[...terms].join('、');
  } else {
    if (/直接|干脆|犀利/.test(text)) Object.assign(changes,{tone:'直接，少铺垫',stance:'先亮观点，再讲理由',example:'别急着脱模。等十分钟，蛋糕才不容易裂。'});
    if (/轻松|幽默|玩笑/.test(text)) Object.assign(changes,{tone:'像朋友聊天，偶尔自嘲',example:'蛋糕也要缓口气，再给它十分钟吧。'});
    if (/温和|温柔|亲切/.test(text)) Object.assign(changes,{tone:'温和，有耐心',example:'让蛋糕再歇十分钟，我们再轻轻脱模吧。'});
    if (/专业|严谨|正式/.test(text)) Object.assign(changes,{tone:'专业，少用口头语',stance:'结论后跟依据',example:'出炉后静置十分钟再脱模，避免蛋糕开裂。'});
    if (/短|简洁/.test(text)) Object.assign(changes,{sentenceLength:'短句，一句一件事',example:'等十分钟。再脱模。'});
    if (/开头|开场/.test(text)) Object.assign(changes,{openings:text,example:'蛋糕为什么总裂？试试等十分钟再脱模。'});
    if (/观点|表态/.test(text)) changes.stance=text;
    if (/长句|展开讲/.test(text)) changes.sentenceLength=text;
  }
  for(const key of ['tone','sentenceLength','openings','stance']) {
    if(changes[key] && current[key]) changes[key]=current[key].includes(changes[key]) ? current[key] : current[key]+' · '+changes[key];
  }
  const fields=Object.keys(changes).filter(k=>k!=='example').map(k=>labels[k as keyof typeof labels]);
  if(!fields.length) return {reply:'想改语气、句子长短，还是某个词？可以说「别用绝绝子」。'};
  const reply='建议调整'+fields.join('、')+'。'+(changes.example ? rewrite(changes.example) : '左边可以比较改前和改后。');
  return {reply,proposal:{...current,...changes}};
}

export function VoiceCoach({actor,brand,source,profile}:{actor:string;brand:string;source:string;profile?:VoiceProfile|null}) {
  const chat=useThread({actor,brand,work:'voice',platform:'personal',node:'voice',field:'profile',source});
  const {thread}=chat;
  const {values,proposed}=thread;
  const step=profile ? -1 : questions.findIndex(q=>!(q.key in values));
  const asking=step>=0;
  const previous: Values = {...(profile && {tone:profile.tone,sentenceLength:profile.sentenceLength,openings:profile.openings,
    stance:profile.stance,phrases:profile.phrases.join('、'),avoid:profile.avoid.join('、'),platforms:profile.platforms}), ...values};
  function answer(text:string) {
    const correction=text.match(/^不像[^，,。]*[，,。]\s*(.+)/)?.[1];
    const decline=/^(不用改了?|不用了|不改了?|退回)/;
    if(!asking && correction && !decline.test(correction)) return suggest(correction,previous);
    if(step===2 && /^(不用了|没有特别的|没有|无)[。！! ]*$/.test(text)) text='没有特别的';
    if (decline.test(text) || text.startsWith('不像')) return {reply:'保留原样。',verdict:'decline' as const};
    if (/^(就用这版|就这样|可以了?|好的|存下来)[。！! ]*$/.test(text)) return {reply:'只处理当前预览。',verdict:'accept' as const};
    if (proposed && /再明显一点|再多一点|还不够/.test(text)) return intensify(proposed,previous);
    if (/^不用(那么|这么|太)?正式/.test(text)) return suggest('更轻松一点',previous);
    const edit=!profile && text.match(/^(语气|句长|禁用词)(?:改成|改为|换成|[：:])(.+)/);
    if(edit) {
      const field=edit[1]==='语气'?'tone':edit[1]==='句长'?'sentenceLength':'avoid';
      return {values:{...values,[field]:field==='avoid' && edit[2]==='没有特别的'?'':edit[2]},reply:'已更新这项预览。'};
    }
    if (!asking) return suggest(text,proposed ?? previous);
    const key=questions[step].key;
    const next={...values,[key]:key==='avoid' && /^没有特别的[。！! ]*$/.test(text) ? '' : text};
    const nextQuestion=questions.find(q=>!(q.key in next));
    return {values:next,reply:nextQuestion?.prompt ?? '左边是根据三次回答整理的草稿。没有保存，也没有启用。'};
  }
  const shown=proposed ?? previous;
  const feedback=proposed ? ['就这样',...(stronger[proposed.example] ? ['再明显一点'] : []),'不像，退回去'] : [];
  return <div className={s.split}>
    <section className={s.sheet} aria-label="文风预览">
      <h3>{profile?'当前文风对比':asking?'聊三句定文风':'文风草稿预览'} <small>仅预览 · 未生效</small></h3>
      <dl>{Object.entries(labels).map(([key,label])=><div key={key}><dt>{label}</dt>
        <dd>{proposed && shown[key]!==previous[key]?<><del>{previous[key] || '未设置'}</del><ins>{shown[key]}</ins></>:shown[key] || '未设置'}
        </dd></div>)}</dl>
      {(proposed || chat.stale) && <fieldset disabled={!!thread.pending}>
        {proposed?.example && <><b>同一句演示</b><p>改前　{previous.example ?? sample}</p><p>改后　{proposed.example}</p></>}
        <Decision chat={chat} voice/>
      </fieldset>}
    </section>
    <CoachPanel chat={chat} role="编剧" subject={asking?'第 '+(step+1)+' / 3 问':'聊聊怎么改'}
      intro={profile?'哪里不像你，直接说。改前改后放在一起给你看。':questions[0].prompt}
      quick={asking?questions[step].choices:[...feedback,...options]} answer={answer}
      placeholder={asking?'也可以用自己的话说…':'比如，再直接一点，别说「绝绝子」'}/>
  </div>;
}
