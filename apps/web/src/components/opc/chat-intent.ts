/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Only propose a switch. A mention, negation or a history replay never authorizes a charge.
export function wantsPlan(text:string){
 const s=text.replace(/\s+/g,'');
 return !/(?:不要|不用|不想|别|无需|暂不|为什么|什么是|如何|怎么|解释|翻译|总结|分析)/.test(s)
  && /(?:策划|规划|安排|生成|推荐|列出|想出|给我|帮我|来|做|出|设计|提供|准备|换).{0,25}(?:选题|内容计划|发什么|拍什么|视频主题)|(?:选题|内容)策划|^(?:第[一1]周|本周|下周|下个月)选题[。！!？?]?$/.test(s);
}
export function wantsScript(text:string){
 return !/(不要|不想|别|不用|如何|怎么|分析|解释|改写选题)/.test(text)
  && /(?:写|起草|生成|改成|做成|创作|扩写|撰写).{0,24}(?:稿|脚本|正文|文章|文案)|(?:开始|继续)写/.test(text);
}
export function writingTarget(text:string,items:{id:string;title:string}[]){
 const named=items.filter(x=>x.title&&text.includes(x.title));
 if(named.length)return named.length===1?named[0].id:null;
 const at=text.match(/第\s*([一二三四五六七八九十两\d]+)\s*[条个篇项]/g);
 if(!at)return items.length===1?items[0].id:null;
 if(at.length!==1)return null;
 const index=at[0].replace(/[第条个篇项\s]/g,'').replace('两','二');
 const i=Number(index)||'一二三四五六七八九十'.split('').indexOf(index)+1;
 return items[i-1]?.id??null;
}
