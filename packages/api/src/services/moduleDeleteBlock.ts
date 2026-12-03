/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Why a module could not be deleted, in words that match the real reason.
//
// A module is kept by five foreign keys. The one an administrator meets most is `artifact_workflows`: every publication of
// a Skill writes a row there, and the enabled row is the workflow the runtime runs, which users' drafts point to
// (`opc_drafts.registration`). So a module that ever published a Skill cannot be deleted, used or not, and the API could
// not remove those rows anyway: the table is closed to service_role. The old message blamed "cards, conversations or
// projects" for every case, which sent the administrator looking for references that did not exist.

/** The table whose rows still point at the module, read from the database's foreign key error. Never shown to the user. */
export function blockingTable(error: { message?: string | null; details?: string | null } | null | undefined): string | null {
  const text = `${error?.details ?? ''} ${error?.message ?? ''}`;
  // The detail names it outright. The message alone reads `… on table "modules" violates … on table "<the one>"`: the last one.
  return text.match(/referenced from table "([a-z_]+)"/)?.[1] ?? [...text.matchAll(/on table "([a-z_]+)"/g)].at(-1)?.[1] ?? null;
}

const REASONS: Record<string, string> = {
  artifact_workflows: '发布过 Skill，系统要保留它的发布记录（用户已有的工作可能还在用）',
  artifact_projects: '已经有用户在它下面建了项目',
  artifact_accounts: '已经有用户在它下面绑定了账号',
  conversations: '已经有用户用它开过对话',
  modules: '还有功能卡片指向它',
};
const WAY_OUT = '不想让用户再看到它，请用“下架”；发布过 Skill 的模块如果要彻底停止运行，再到 Skill 一栏里归档它的 Skill。';

/** The sentence for the administrator. `many` when several modules were asked for and none was deleted. */
export function moduleDeleteBlockMessage(error: { message?: string | null; details?: string | null } | null | undefined, many: boolean): string {
  const reason = REASONS[blockingTable(error) ?? ''] ?? '还有别的记录在引用它';
  return many
    ? `选中的模块里有不能删除的（${reason}），本次一个都没有删除。${WAY_OUT}`
    : `这个模块不能删除：${reason}。${WAY_OUT}`;
}
