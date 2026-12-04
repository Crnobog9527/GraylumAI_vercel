/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Why a module could not be deleted, in words that match the real reason.
//
// Owner 2026-12-03: a module nobody used can be deleted, a used one cannot. The database function
// admin_delete_unused_modules decides and deletes in one transaction; when it refuses it names what the module was used
// for, and that becomes the sentence here. The old message blamed "cards, conversations or projects" for every case,
// including the most common one (the module had published a Skill), which sent the administrator looking for references
// that did not exist.

/** The table whose rows still point at the module, read from the database's foreign key error. Never shown to the user. */
export function blockingTable(error: { message?: string | null; details?: string | null } | null | undefined): string | null {
  const text = `${error?.details ?? ''} ${error?.message ?? ''}`;
  // The detail names it outright. The message alone reads `… on table "modules" violates … on table "<the one>"`: the last one.
  return text.match(/referenced from table "([a-z_]+)"/)?.[1] ?? [...text.matchAll(/on table "([a-z_]+)"/g)].at(-1)?.[1] ?? null;
}

/** Why admin_delete_unused_modules refused, as it names the reason. */
export type ModuleUse = 'conversations' | 'projects' | 'accounts' | 'drafts' | 'cards' | 'other' | 'chat';
const USES: Record<ModuleUse, string> = {
  conversations: '已经有用户用它对话过',
  projects: '已经有用户在它下面建了项目',
  accounts: '已经有用户在它下面绑定了账号',
  drafts: '已经有用户的定位或稿件在用它发布的流程',
  cards: '还有功能卡片指向它',
  other: '它有不是从后台发布的流程记录',
  // An ordinary chat keeps no record of the Skill it loaded, so any chat since the module was created counts.
  chat: '它发布后已经有用户在普通聊天里对话过，聊天可能用到了它的 Skill',
};
// The same reasons by the table a foreign key error names: the plain delete, used while the function is not on the database yet.
const TABLES: Record<string, string> = {
  artifact_workflows: '发布过 Skill，系统要保留它的发布记录（用户已有的工作可能还在用）',
  artifact_projects: USES.projects,
  artifact_accounts: USES.accounts,
  conversations: USES.conversations,
  modules: USES.cards,
};
const WAY_OUT = '不想让用户再看到它，请用“下架”；要让它彻底停止运行，再到 Skill 一栏里归档它的 Skill。';
const sentence = (reason: string, many: boolean) => (many
  ? `选中的模块里有不能删除的（${reason}），本次一个都没有删除。${WAY_OUT}`
  : `这个模块不能删除：${reason}。${WAY_OUT}`);

/** The sentence for a foreign key error of the plain delete. `many` when several modules were asked for and none was deleted. */
export function moduleDeleteBlockMessage(error: { message?: string | null; details?: string | null } | null | undefined, many: boolean): string {
  return sentence(TABLES[blockingTable(error) ?? ''] ?? '还有别的记录在引用它', many);
}

/** The sentence for a module the database function found in use. Only modules nobody used can be deleted.
 *  In a batch, `titles` names the modules that held it back (the first one's reason is given), so the administrator knows
 *  which one to leave out. */
export function moduleInUseMessage(reason: string | null | undefined, many: boolean, titles: readonly string[] = []): string {
  const why = USES[reason as ModuleUse] ?? '还有别的记录在引用它';
  const names = titles.filter(Boolean);
  if (!many || !names.length) return sentence(why, many);
  const shown = names.slice(0, 3).map(title => `“${title}”`).join('、') + (names.length > 3 ? ` 等 ${names.length} 个模块` : '');
  return `选中的模块里，${shown}不能删除（${names.length > 1 ? '第一个的原因：' : ''}${why}），本次一个都没有删除。${WAY_OUT}`;
}

/** True when the database does not have the function yet (the code was deployed before the migration was applied). */
export function isMissingFunction(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  return error?.code === 'PGRST202' || error?.code === '42883';
}
