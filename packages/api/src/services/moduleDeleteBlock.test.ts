/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { blockingTable, isMissingFunction, moduleDeleteBlockMessage, moduleInUseMessage } from './moduleDeleteBlock';

// The error as the database returns it through PostgREST for a module with publication records (staging, 2026-12-03).
const published = { code: '23503',
  message: 'update or delete on table "modules" violates foreign key constraint "artifact_workflows_module_id_fkey" on table "artifact_workflows"',
  details: 'Key (id)=(0e26a63b-7223-4ea4-aafc-2a3190c78761) is still referenced from table "artifact_workflows".' };

describe('why a module cannot be deleted', () => {
  it('reads the blocking table from the foreign key error', () => {
    expect(blockingTable(published)).toBe('artifact_workflows');
    expect(blockingTable({ details: 'Key (id)=(x) is still referenced from table "conversations".' })).toBe('conversations');
    // without the detail, the message names the deleted table first and the blocking one last
    expect(blockingTable({ message: published.message })).toBe('artifact_workflows');
    expect(blockingTable({ message: 'something else' })).toBeNull();
    expect(blockingTable(null)).toBeNull();
  });

  it('says a published module is kept for its publication records, and points to 下架 and archiving', () => {
    const text = moduleDeleteBlockMessage(published, false);
    expect(text).toContain('发布过 Skill');
    expect(text).toContain('下架');
    expect(text).toContain('归档');
    // the old sentence blamed references that did not exist
    expect(text).not.toMatch(/功能卡片|对话或项目/);
  });

  it('names the real reason for each kind of reference, and stays general when it cannot tell', () => {
    expect(moduleDeleteBlockMessage({ details: 'still referenced from table "conversations".' }, false)).toContain('对话过');
    expect(moduleDeleteBlockMessage({ details: 'still referenced from table "artifact_projects".' }, false)).toContain('建了项目');
    expect(moduleDeleteBlockMessage({ details: 'still referenced from table "modules".' }, false)).toContain('功能卡片');
    expect(moduleDeleteBlockMessage({ message: 'violates foreign key constraint' }, false)).toContain('还有别的记录在引用它');
  });

  it('says none was deleted when several were asked for', () => {
    expect(moduleDeleteBlockMessage(published, true)).toMatch(/^选中的模块里有不能删除的（发布过 Skill.*本次一个都没有删除。/);
  });

  it('never shows a table name, a constraint name or an id', () => {
    for (const many of [true, false]) {
      expect(moduleDeleteBlockMessage(published, many)).not.toMatch(/artifact_|_fkey|[0-9a-f]{8}-[0-9a-f]{4}|table|Key/);
    }
  });

  it('words what the database function found, and knows a missing function from any other error', () => {
    expect(moduleInUseMessage('drafts', false)).toMatch(/^这个模块不能删除：已经有用户的定位或稿件在用它发布的流程。/);
    expect(moduleInUseMessage('cards', true)).toContain('本次一个都没有删除');
    expect(moduleInUseMessage(null, false)).toContain('还有别的记录在引用它');
    expect([isMissingFunction({ code: 'PGRST202' }), isMissingFunction({ code: '42883' }), isMissingFunction({ code: '42501' }),
      isMissingFunction(null)]).toEqual([true, true, false, false]);
  });

  it('names the modules that held a batch back', () => {
    expect(moduleInUseMessage('chat', true, ['甲'])).toMatch(/^选中的模块里，“甲”不能删除（它发布后已经有用户在普通聊天里对话过.*），本次一个都没有删除。/);
    expect(moduleInUseMessage('conversations', true, ['甲', '乙'])).toContain('“甲”、“乙”不能删除（第一个的原因：已经有用户用它对话过）');
    expect(moduleInUseMessage('conversations', true, ['a', 'b', 'c', 'd'])).toContain('“a”、“b”、“c” 等 4 个模块不能删除');
    expect(moduleInUseMessage('conversations', true, [])).toMatch(/^选中的模块里有不能删除的（已经有用户用它对话过）/);
    expect(moduleInUseMessage('conversations', false, ['甲'])).toMatch(/^这个模块不能删除：/);
  });
});
