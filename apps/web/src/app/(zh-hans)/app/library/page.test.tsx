/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {beforeEach,expect,it,vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import type {ReactNode} from 'react';
const state=vi.hoisted(()=>({library:{} as Record<string,unknown>,drafts:{} as Record<string,unknown>}));
vi.mock('@/trpc/client',()=>({trpc:{opc:{library:{useQuery:()=>state.library},list:{useQuery:()=>state.drafts},editLibrary:{useMutation:()=>({})},saveContentManual:{useMutation:()=>({})},publicationUiChange:{useMutation:()=>({})}},fusionReview:{versionMarks:{useQuery:()=>({data:undefined})}}}}));
vi.mock('@/hooks/use-scan-recognition',()=>({useScanRecognition:()=>({progress:{},start:()=>undefined,listen:()=>()=>undefined,busy:false,serverEnabled:false})}));
vi.mock('@/components/opc/workspace-frame',()=>({WorkspaceFrame:({children}:{children:ReactNode})=>children}));
vi.mock('@/components/opc/content-editor',()=>({ContentEditor:()=>null}));
vi.mock('@/components/opc/version-compare',()=>({VersionCompare:()=>null}));
vi.mock('@/components/opc/strategy-overview-dialog',()=>({StrategyOverviewDialog:()=>null}));
import LibraryPage from './page';
const populated={businesses:[{businessId:'business',accounts:[{projectId:'account',platform:'测试平台',account:'测试账号',stage:'starting',items:[{workItemId:'item',title:'合成保存选题',content:[]}]}]}]};
beforeEach(()=>{state.library={isSuccess:true,isPending:false,data:{businesses:[]},error:null,refetch:vi.fn()};
 state.drafts={isPending:false,error:null,data:{drafts:[{draftId:'d-1',state:'published'}]}};});
function render(){const html=renderToStaticMarkup(<LibraryPage/>);return {html,text:html.replace(/<[^>]*>/g,'')};}
function expectUnknownCounts(html:string,text:string){
 expect(text).toContain('— 个选题 · — 个账号');expect(text).toContain('显示 —–— / — 条');
 for(const label of ['全部选题','全部','待创作','草稿','已定稿','已发布'])expect(html).toContain(label+' <span>—</span>');
 expect(text).not.toContain('0 个选题');expect(text).not.toContain('0 个账号');expect(text).not.toContain('显示 0–0 / 0 条');
 expect(text).not.toContain('这个范围还没有收录选题');expect(text).not.toContain('尚无可用定位策略');
 expect(html).toContain('disabled="">上一页');expect(html).toContain('disabled="">下一页');
}
it('shows unknown counts while loading, without claiming an empty library',()=>{
 state.library={...state.library,isSuccess:false,isPending:true,data:undefined};
 const {html,text}=render();expectUnknownCounts(html,text);expect(html).toContain('aria-busy="true"');expect(text).not.toContain('正在读取');
});
it.each(['FORBIDDEN','PRECONDITION_FAILED','INTERNAL_SERVER_ERROR'])('keeps %s separate from true zero counts',code=>{
 state.library={...state.library,isSuccess:false,data:undefined,error:{data:{code},message:'当前资料暂不可用。'}};
 const {html,text}=render();expectUnknownCounts(html,text);expect(html).toContain('role="alert"');expect(text).toContain('重试');
});
it('preserves cached items on refresh failure without presenting their counts as current',()=>{
 state.library={...state.library,isSuccess:false,data:populated,error:{data:{code:'FORBIDDEN'},message:'当前资料暂不可用。'}};
 const {html,text}=render();expectUnknownCounts(html,text);expect(text).toContain('测试账号');expect(text).toContain('合成保存选题');
 expect(html).toContain('测试账号<span>—</span>');expect(html).toContain('测试平台<span>—</span>');
});
it('shows real zero counts and the empty explanation only after a successful read',()=>{
 const {html,text}=render();expect(text).toContain('0 个选题 · 0 个账号');expect(text).toContain('显示 0–0 / 0 条');
 for(const label of ['全部选题','全部','待创作','草稿','已定稿','已发布'])expect(html).toContain(label+' <span>0</span>');
 expect(text).toContain('这个范围还没有收录选题');expect(html).not.toContain('role="alert"');expect(text).not.toContain('— 个账号');
});
it('retains successful populated counts and existing item rendering',()=>{
 state.library={...state.library,data:populated};const {html,text}=render();
 expect(text).toContain('1 个选题 · 1 个账号');expect(text).toContain('显示 1–1 / 1 条');
 expect(html).toContain('待创作 <span>1</span>');expect(text).toContain('合成保存选题');expect(text).toContain('测试账号');
});
it('offers the 我的文档 tab next to the topics view, topics first',()=>{
 const {html}=render();expect(html).toContain('aria-selected="true">选题与稿件</button>');expect(html).toContain('aria-selected="false">我的文档</button>');
});
it('lets the kept-mounted documents pane fill and scroll, and hides it with [hidden]',async()=>{
 const {readFileSync}=await import('node:fs');
 const css=readFileSync(new URL('./library.module.css',import.meta.url),'utf8');
 expect(css).toMatch(/\.documentsPane\{display:flex;flex-direction:column;flex:1;min-height:0\}/);
 expect(css).toContain('.documentsPane[hidden]{display:none}');
});
// Controller 2026-11-13: a platform is stored by its code; the library showed the code. It shows the name, as the rail and the start page do (#1917, #1918).
it('names a platform (小红书, 抖音), not its stored code, and leaves a platform it does not know as it is',()=>{
 const account=(platform:string,name:string)=>({projectId:name,platform,account:name,stage:'starting',items:[{workItemId:'item-'+name,title:'选题 '+name,content:[]}]});
 state.library={...state.library,data:{businesses:[{businessId:'business',accounts:[account('xiaohongshu','甲账号'),account('douyin','乙账号'),account('测试平台','丙账号')]}]}};
 const {html,text}=render();
 expect(text).toContain('小红书');expect(text).toContain('抖音');expect(text).toContain('测试平台');
 expect(html).not.toContain('xiaohongshu');expect(html).not.toContain('douyin');
 // The group's heading in the list of accounts, and each topic's line.
 expect(html).toMatch(/<strong>小红书</);expect(text).toContain('小红书 · 甲账号');expect(text).toContain('抖音 · 乙账号');
});
// POSITIONING-FIX (Owner 2026-12-07): with every positioning deleted, the library still listed the platform and account they left
// behind (crnobog2026, qa-youtube-test), and its "返回当前工作" led to a deleted positioning.
it('lists no account its deleted positioning left behind, and offers to start one when nothing is left to return to',()=>{
 state.library={...state.library,data:{businesses:[{businessId:'business',accounts:[
  {projectId:'gone',platform:'x',account:'留下的账号',stage:'unknown',sourceVersionId:null,strategyDraftId:null,items:[]},
  ...populated.businesses[0]!.accounts]}]}};
 let {text}=render();
 expect(text).not.toContain('留下的账号');expect(text).toContain('测试账号');expect(text).toContain('返回当前工作');
 state.drafts={isPending:false,error:null,data:{drafts:[{draftId:'d-1',state:'published',currentVersion:4,conversationDeleted:true}]}};
 state.library={...state.library,data:{businesses:[{businessId:'business',accounts:[
  {projectId:'gone',platform:'x',account:'留下的账号',stage:'unknown',items:[]}]}]}};
 ({text}=render());
 expect(text).not.toContain('留下的账号');expect(text).not.toContain('返回当前工作');expect(text).toContain('还没有进行中的工作，开始定位 →');
});
