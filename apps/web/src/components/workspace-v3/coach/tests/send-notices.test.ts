/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { sendReason } from '../send-notices';

for (const [code, expected] of [
  ['TURN_PROVIDER_LIMIT_UNAVAILABLE', '并发上限'],
  ['TURN_CALL_LIMIT', '本轮调用次数'],
  ['TURN_STOP_LOSS_CONFIG', '配置'],
  ['TURN_CREDIT_ACCOUNT_REVIEW', '提交工单'],
  ['TURN_INPUT_TOO_LARGE', '整段对话'],
  ['TURN_CALL_UNKNOWN', '回复中断'],
  ['TURN_RESUME_INPUT_LOST', '暂停记录未能保存'],
  ['RESUME_INPUT_LOST', '暂停记录未能保存'],
  ['TURN_ANSWER_SOURCE_DENIED', '提问卡'],
  ['RESEARCH_TOOLS_LINK_UNAVAILABLE', '暂时无法查询账号，请稍后再试'],
] as const) {
  it('matches stream and stored codes exactly for ' + code, () => {
    expect(sendReason(code, true)).toContain(expected);
    expect(sendReason(code.toLowerCase(), true)).toEqual(sendReason(code, true));
    expect(sendReason(code + '_OTHER', true)).toEqual(sendReason('', true));
  });
}
it('distinguishes input length and conversation length, without a needless reload', () => {
  expect(sendReason('TURN_INPUT_TOO_LARGE', false)).toContain('这条消息');
  expect(sendReason('TURN_OPEN_FAILED', false)).not.toContain('刷新');
  expect(sendReason('TURN_OPEN_FAILED', false)).toContain('请重试');
  expect(sendReason('TURN_CREDIT_ACCOUNT_REVIEW', false)).not.toContain('联系支持人员');
  expect(sendReason('UNEXPECTED_CREDIT_LIMIT', false)).toEqual(sendReason('', false));
});
