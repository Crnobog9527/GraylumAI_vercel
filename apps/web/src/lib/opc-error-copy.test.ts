/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { OPC_SAVED_HISTORY_STALE, workWriteRefusal, opcRejectedCopy, opcSavedCopy, opcUnconfirmedCopy, type OpcAction } from './opc-error-copy';

const ACTIONS: OpcAction[] = ['topic', 'draft', 'finalize', 'publication', 'restore'];
const KNOWN = ['OPC_VERSION_CONFLICT', 'OPC_REQUEST_CONFLICT', 'OPC_DENIED', 'OPC_LIBRARY_INVALID', 'OPC_CONTENT_DENIED',
  'OPC_CONTENT_INVALID', 'OPC_CONTENT_SOURCE', 'OPC_CONTENT_BINDING'];
// Words a user should never read: internal codes and developer vocabulary.
const DEVELOPER_WORDS = /OPC_|[A-Z]{3,}_[A-Z]|服务端|原请求|冻结|身份|幂等|您/;

describe('opc error copy', () => {
  it('only releases confirmed refusals, preserving uncertain writes', () => {
    for (const code of KNOWN) expect(workWriteRefusal(new Error(code))).toBe(code);
    expect(workWriteRefusal(new Error('OPC_BUSINESS_ARCHIVED'))).toBe('OPC_DENIED');
    expect(workWriteRefusal(Object.assign(new Error(), { data: { code: 'FORBIDDEN' } }))).toBe('OPC_DENIED');
    expect(workWriteRefusal(Object.assign(new Error('network'), { status: 403 }))).toBeUndefined();
    expect(workWriteRefusal(new Error('OPC_CONTENT_BINDING: details'))).toBeUndefined();
    expect(workWriteRefusal(new Error('OPC_UNAVAILABLE'))).toBeUndefined();
  });

  it('gives every known code its own sentence, without the code', () => {
    for (const action of ACTIONS) {
      const fallback = opcRejectedCopy('SOMETHING_NEW', action);
      for (const code of KNOWN) {
        const text = opcRejectedCopy(code, action);
        expect(text).not.toMatch(DEVELOPER_WORDS);
        expect(text).not.toBe(fallback);
        expect(text.endsWith('。')).toBe(true);
      }
    }
  });

  it('falls back to a plain sentence for an unknown or empty code', () => {
    expect(opcRejectedCopy('OPC_SOMETHING_NEW', 'topic')).toBe('这次没有保存成功，请稍后再试。');
    expect(opcRejectedCopy('', 'finalize')).toBe('这次没有定稿成功，请稍后再试。');
    expect(opcRejectedCopy('relation "x" does not exist', 'restore')).toBe('这次没有恢复成功，请稍后再试。');
  });

  it('says what the screen did after a version conflict', () => {
    expect(opcRejectedCopy('OPC_VERSION_CONFLICT', 'restore')).toContain('列表已刷新');
    expect(opcRejectedCopy('OPC_VERSION_CONFLICT', 'finalize')).toContain('页面已更新到最新内容');
    expect(opcRejectedCopy('OPC_CONTENT_INVALID', 'draft', { kept: true })).toContain('你的编辑还在');
  });

  it('names the button to press when the result is unknown', () => {
    for (const action of ACTIONS) {
      const text = opcUnconfirmedCopy(action, '恢复原保存');
      expect(text).toContain('「恢复原保存」');
      expect(text).not.toMatch(DEVELOPER_WORDS);
    }
  });

  it('keeps the saved notices free of developer words', () => {
    expect(opcSavedCopy(3, 'final')).toBe('已保存 v3 · 已定稿');
    expect(opcSavedCopy(2, 'draft')).toBe('已保存 v2 · 草稿');
    expect(OPC_SAVED_HISTORY_STALE).not.toMatch(DEVELOPER_WORDS);
  });
});

// Goes red if one of these screens glues an error code into its message again, or brings the developer wording back.
// The list is every file these three screens are made of, not only the ones that call the helper: the first version of this
// check left out the draft view, whose conflict button still said "服务端" (found on staging, 2026-12-03).
const WITH_HELPER = ['app/(zh-hans)/app/library/page.tsx', 'app/(zh-hans)/app/workbench/search/page.tsx',
  'components/opc/content-editor.tsx'];
const RENDERED_BY_THEM = ['components/opc/content-draft-view.tsx', 'components/opc/version-compare.tsx',
  ...readdirSync(fileURLToPath(new URL('../components/library', import.meta.url)))
    .filter(name => name.endsWith('.tsx') && !name.includes('.test.')).map(name => `components/library/${name}`)];

describe('library, search and draft editor never show a raw code or developer wording', () => {
  it('covers the draft view and the library components', () => {
    expect(RENDERED_BY_THEM).toContain('components/opc/content-draft-view.tsx');
    expect(RENDERED_BY_THEM.filter(file => file.startsWith('components/library/')).length).toBeGreaterThan(0);
  });

  for (const file of [...WITH_HELPER, ...RENDERED_BY_THEM]) {
    it(file, () => {
      const source = readFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url)), 'utf8');
      // `code` (or the caught error) joined into a string or a template, or shown as it is.
      const glued = /['"`）（]\s*\+\s*(code|cause|error)\b|\b(code|cause)\s*\+\s*['"`]|\$\{\s*(code|cause)\b|setError\(\s*(code|cause)\s*\)/g;
      expect(source.match(glued) ?? []).toEqual([]);
      expect(source.match(/服务端|原请求|幂等|被拒绝|待核实/g) ?? []).toEqual([]);
      // An internal code may be compared in logic, but never sits in a sentence a person reads: a quoted Chinese sentence, or
      // Chinese text between tags, with a code such as OPC_VERSION_CONFLICT in it (on one line).
      const code = '\\bOPC_[A-Z_]+\\b', chinese = '[\\u4e00-\\u9fff]'; // the codes these screens receive all start with OPC_
      const inQuotes = new RegExp(`['"\`][^'"\`\\n]*(?:${chinese}[^'"\`\\n]*${code}|${code}[^'"\`\\n]*${chinese})`, 'g');
      const betweenTags = new RegExp(`>[^<>{}\\n]*(?:${chinese}[^<>{}\\n]*${code}|${code}[^<>{}\\n]*${chinese})[^<>{}\\n]*<`, 'g');
      expect([...(source.match(inQuotes) ?? []), ...(source.match(betweenTags) ?? [])]).toEqual([]);
      if (WITH_HELPER.includes(file)) expect(source).toContain("from '@/lib/opc-error-copy'");
    });
  }
});
