'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import light from '@/components/design/light-tokens.module.css';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {trpc} from '@/trpc/client';
import { CONVERSATION_ERASURE_WARNING, type DeletionChoice } from '@/lib/conversation-erasure';

// The dialog is portalled to <body>, outside the workbench's scope, so it carries its own `.light` tokens
// (DESIGN.md Base components: white, 18px radius, dialog shadow).
const panelStyle = {
  background: 'var(--gl-surface)', borderColor: 'var(--gl-border)', color: 'var(--gl-text)',
  borderRadius: 'var(--gl-radius-dialog)', boxShadow: 'var(--gl-shadow-dialog)',
};
const ghostStyle = { background: 'transparent', borderColor: 'var(--gl-border-control)', color: 'var(--gl-text-body)' };
const dangerStyle = { background: '#dc2626', color: '#fff' };

function positioningEdits(key:string){
  // In-flight positioning messages are kept separately from the editor.
  for(let i=0;i<sessionStorage.length;i++){
    if(sessionStorage.key(i)?.startsWith('opc-step:'+key+':'))return true;
  }
  const raw=sessionStorage.getItem('opc-edit:'+key);
  if(!raw)return false;
  // Just visiting stores activeStep, even with no edits. Older tabs kept one input per step.
  const draft=JSON.parse(raw);
  if(!draft||typeof draft!=='object'||Array.isArray(draft))return true;
  return Boolean(draft.mentorInput?.trim()
    ||Object.values(draft.mentorInputs??{}).some(value=>typeof value==='string'&&value.trim())
    ||Object.values(draft.infoEdits??{}).some(fields=>fields&&Object.keys(fields).length));
}
function localEdits(id:string,related:string[]){
  try{
    // An interrupted send clears the editor before storage has been confirmed.
    return Boolean(localStorage.getItem('opc-runtime-pending:'+id)
      ||localStorage.getItem('opc-topic-operation:'+id)
      ||localStorage.getItem('opc-final-turn:'+id)
      ||sessionStorage.getItem('opc-write:'+id)
      ||localStorage.getItem('opc-runtime-input:'+id)?.trim()||localStorage.getItem('opc-topic-input:'+id)?.trim()
      ||related.some(positioningEdits));
  }catch{return true;}
}
export function ConversationDeleteDialog({ sessionId, related=[], name, onConfirm, onCancel, onArchive }: {
  sessionId:string; related?:string[];
  name: string;
  onConfirm: (choice?:DeletionChoice) => void;
  onCancel: () => void;
  onArchive:()=>void;
}) {
  const preview=trpc.account.conversationPreview.useQuery({sessionId},{retry:false,gcTime:0,refetchOnWindowFocus:false});
  const data=preview.data;
  const unsaved=data&&(data.messages+data.notes+data.results+data.drafts+data.comparisons)>0;
  const local=localEdits(sessionId,related);
  const pending=preview.isFetching||preview.isPending;
  return <Dialog open onOpenChange={(open) => { if (!open) onCancel(); }}>
    <DialogContent className={`${light.light} sm:max-w-md max-h-[90dvh] overflow-auto`} style={panelStyle}>
      <DialogHeader>
        <DialogTitle style={{ color: 'var(--text-primary)' }}>{local?'先处理本机草稿？':unsaved?'先保存这条对话？':'删除对话？'}</DialogTitle>
        <DialogDescription style={{ color: 'var(--text-secondary)' }}>
          {name ? <>将删除「<span className="break-all">{name}</span>」。</> : null}{CONVERSATION_ERASURE_WARNING}
        </DialogDescription>
      </DialogHeader>
      {pending?<p role="status">正在检查未入库内容…</p>:preview.error||!data?
        <p role="alert">暂时无法核对内容。请等对话结束后重试。</p>:unsaved&&!local&&
        <div className="space-y-2 text-sm">
          <p>对话中有 {data.messages} 条消息、{data.drafts} 版选题草稿、{data.results} 份定位报告或对话成果、{data.notes} 条纪要、{data.comparisons} 次对比。已入库的成果会保留。</p>

          {data.restrictedReport && <p role="alert">未订阅，保存后删除只会留下受限报告的记录，不会保存正文。要保留报告，请取消并改为归档。</p>}
          <p>可保存的文字会存为资料库参考文档，不含图片、仅在本机修改的内容和未发送的输入。要保留完整对话，请改为归档。</p>
        </div>}
      {local&&<p className="text-sm">本机草稿无法自动入库。请取消并先处理草稿，或改为归档。放弃并删除会清除草稿。</p>}
      <DialogFooter className="gap-2 sm:flex-wrap">
        <Button variant="outline" style={ghostStyle} onClick={onCancel}>取消</Button>
        {!pending&&!preview.error&&data&&(unsaved||local?<>
          {!local&&<Button onClick={()=>onConfirm({decision:'save',revision:data.revision})}>保存后删除</Button>}
          <Button variant="outline" onClick={onArchive}>改为归档</Button>
          <Button style={dangerStyle} onClick={()=>onConfirm({decision:'discard',revision:data.revision})}>放弃并删除</Button>
        </>:<Button style={dangerStyle} onClick={()=>onConfirm()}>删除</Button>)}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
