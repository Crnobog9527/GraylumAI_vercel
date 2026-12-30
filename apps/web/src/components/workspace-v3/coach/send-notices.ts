/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { turnCodeNotice } from '@/lib/turn-notices';

// The stream uses upper case, turn_session_view returns the stored lower-case code.
// Only use the shared notices that don't assume a particular refund or chat control.
const configuration = '服务配置有误。请提交工单，我们帮你处理。';
const unavailable = '服务暂时不可用。请稍后重试。';
const access = '当前账号无法访问这段对话。请核对账号，或提交工单。';
const changed = '访谈资料已变化。请核对当前步骤和笔记后再试。';
const tooLong = '整段对话太长，教练无法继续处理。请先核对已有笔记，或提交工单。';
const interrupted = '本轮回复中断。请查看最新对话，再决定是否重发。';
const refused = '服务未接受这次请求。请重试。';
const frequent = '发送太频繁，已达限额。请先核对已有资料，等限额恢复后再试。';
const credits = '积分不足。请查看积分余额，补足后再试。';
const reasons: Record<string, string> = {
  TURN_RATE_LIMITED: frequent,
  TURN_RATE_LIMIT: frequent,
  STOP_LOSS_REACHED: '今天的服务用量已达上限。请先核对已有资料，等额度恢复后再试。',
  TURN_LIMIT_UNAVAILABLE: '暂时查不到剩余额度。请稍后重试。',
  TURN_PROVIDER_LIMIT_UNAVAILABLE: '暂时查不到服务的并发上限。请稍后重试。',
  TURN_CALL_LIMIT: '本轮调用次数已达上限。请查看已有结果，再决定是否继续。',
  TURN_SUPERSEDE_LIMIT: '本轮重试次数已达上限。请核对对话后再试。',
  TURN_STOP_LOSS_CONFIG: configuration,
  SUMMARY_MODEL_MUST_DIFFER: configuration,
  SUMMARY_MODEL_NOT_CONFIGURED: configuration,
  SUMMARY_OUTPUT_LIMIT_INVALID: configuration,
  TURN_TOOLS_INVALID: configuration,
  TURN_USAGE_CONFIGURATION_REQUIRED: configuration,
  TURN_PROVIDER_LIMIT_INVALID: configuration,
  TURN_CONFIGURATION: configuration,
  TURN_DATABASE_MISMATCH: configuration,
  TURN_POLICY_INVALID: configuration,
  TURN_BILLING_UNIT_UNAVAILABLE: configuration,
  TURN_TOOL_MULTIPLIER_INVALID: configuration,
  TURN_START_THRESHOLD_UNCONFIGURED: configuration,
  TURN_RESUME_COST_PENDING: '上一笔用量还没核实。请稍后再继续。',
  TURN_RESUME_INPUT_LOST: '暂停记录未能保存，本轮已结束。请核对对话后再试。',
  RESUME_INPUT_LOST: '暂停记录未能保存，本轮已结束。请核对对话后再试。',
  COACH_STEP_CHANGED: '笔记或步骤已更新，原回复已结束。请按最新内容继续。',
  TURN_RESUME_DENIED: '暂停的回合已变化。请重新核对。',
  TURN_INSUFFICIENT_CREDITS: credits,
  TURN_BALANCE_EMPTY: credits,
  TURN_IMAGE_CREDITS_LOW: credits,
  TURN_CREDIT_ACCOUNT_REVIEW: '积分账户需要核对。请提交工单，我们帮你处理。',
  TURN_REFUND_INCOMPLETE: '积分退回尚未完成。请提交工单，我们帮你处理。',
  TURN_PROVIDER_BUSY: '模型服务繁忙。请稍后重试。',
  TURN_PROVIDER_402: unavailable,
  TURN_PROVIDER_KEY_UNAVAILABLE: unavailable,
  TURN_DATABASE_UNAVAILABLE: unavailable,
  TURN_MODEL_NOT_ADMITTED: unavailable,
  TURN_MODEL_METERING_BLOCKED: unavailable,
  TURN_WORK_SOURCE_ERASED: '来源稿件已删除或更换。请先核对资料来源。',
  TURN_CALL_DENIED: '教练暂时无法完成这次请求。请稍后重试。',
  TURN_SKILL_UNAVAILABLE: '教练所需的技能暂时不可用。请稍后重试。',
  TURN_QUOTE_UNAVAILABLE: '暂时无法获取报价。请稍后重试。',
  TURN_PRICE_UNAVAILABLE: '暂时无法获取价格。请稍后重试。',
  TURN_NEW_CALLS_PAUSED: '服务已暂停接收新请求。请等服务恢复后再试。',
  TURN_PAYG_DISABLED: '按量计费服务尚未开启。请提交工单，我们帮你处理。',
  TURN_CORE_DISABLED: '对话服务暂未开放。请等服务恢复后再试。',
  TURN_ACCOUNT_DENIED: access,
  TURN_ACCOUNT_ERASING: '账号正在注销，无法发送。需要帮助请提交工单。',
  TURN_MEMBERSHIP_REQUIRED: '当前功能需要会员资格。请核对会员状态。',
  TURN_SESSION_DENIED: access,
  TURN_DENIED: access,
  TURN_SESSION_BUSY: turnCodeNotice('TURN_SESSION_BUSY').text,
  TURN_UNAUTHENTICATED: turnCodeNotice('TURN_UNAUTHENTICATED').text,
  TURN_SESSION_ERASED: '对话已删除。请返回业务列表。',
  TURN_TOMBSTONED: '对话已删除。请返回业务列表。',
  TURN_MENTOR_ARCHIVED: '这份定位已归档。请返回业务列表查看。',
  OPC_BUSINESS_ARCHIVED: '这个业务已归档。请返回业务列表查看。',
  TURN_MENTOR_DENIED: '当前无法继续访谈。请核对账号和定位步骤，或提交工单。',
  TURN_MENTOR_DEPENDENCIES_UNCONFIRMED: '前面的步骤尚未确认。请先返回确认。',
  TURN_MENTOR_STEP_DENIED: changed,
  TURN_MENTOR_CONTEXT_INVALID: changed,
  TURN_PREPARE_STALE: changed,
  TURN_REFRESH_INVALID: changed,
  TURN_SOURCE_CHECK_REQUIRED: '资料来源尚未核实。请核对来源后再试。',
  TURN_ANSWER_SOURCE_DENIED: '提问卡已失效。请查看最新对话后重新回答。',
  TURN_CONTENT_BLOCKED: '内容不符合使用规范。请修改内容后在对话框发送。',
  TURN_IMAGE_INVALID: '无法读取图片。请改用文字说明。',
  TURN_IMAGE_UNSUPPORTED: '当前模型不支持图片。请改用文字说明。',
  TURN_REQUEST_INVALID: '请求格式有误。请核对输入后再试。',
  TURN_REQUEST_CONFLICT: '这次请求与之前的记录不一致。请核对最新对话，或提交工单。',
  TURN_CONTINUE_DENIED: '这段回复无法接着生成。请查看最新对话。',
  TURN_CALL_TOO_LARGE: '请求超过单次处理上限。请核对已有资料，或提交工单。',
  RESEARCH_TOOLS_CONTEXT_CAPACITY: '对话内容太长，无法继续查询对标。请核对已有资料，或提交工单。',
  RESEARCH_TOOLS_LINK_CONTEXT_CAPACITY: '对话内容太长，无法查询链接。请核对已有资料，或提交工单。',
  RESEARCH_TOOLS_LINK_UNAVAILABLE: '暂时无法查询账号，请稍后再试。',
  RESEARCH_TOOLS_UNAVAILABLE: '暂时无法查询对标。请稍后重试，或先核对已有资料。',
  TURN_BENCHMARK_ACCOUNTS_UNAVAILABLE: '暂时无法查询对标账号。请稍后重试。',
  TURN_KIND_INVALID: configuration,
  TURN_KIND_RESULT_INVALID: configuration,
  TURN_KIND_RESULT_UNSUPPORTED: configuration,
  TURN_HOLD_RETRY: '暂时无法确认可用积分。请稍后重试。',
  TURN_NOT_RUNNING: '本轮已停止。请查看最新对话。',
  TURN_OPEN_FAILED: refused,
  RECOVERY_INTERRUPTED: interrupted,
  RECOVERY_EXPIRED: '本轮等待超时。请核对最新对话后再试。',
  TURN_CALL_UNKNOWN: interrupted,
};

export function sendReason(raw: string, opened: boolean) {
  const code = raw.toUpperCase();
  if (code === 'TURN_INPUT_TOO_LARGE') return opened ? tooLong : '这条消息太长。请在对话框里简短说明需求。';
  if (code === 'TURN_FAILED' && opened) return interrupted;
  if (Object.hasOwn(reasons, code)) return reasons[code]!;
  return opened ? '本轮没有完成。请查看最新对话，再决定是否重发。' : refused;
}

export function openingReason(code: string, reason: string) {
  switch (code.toUpperCase()) {
    case 'TURN_INSUFFICIENT_CREDITS': case 'TURN_BALANCE_EMPTY': case 'TURN_IMAGE_CREDITS_LOW':
    case 'TURN_NEW_CALLS_PAUSED': case 'TURN_CORE_DISABLED': case 'TURN_PAYG_DISABLED':
    case 'TURN_RATE_LIMITED': case 'TURN_RATE_LIMIT': case 'STOP_LOSS_REACHED': case 'TURN_LIMIT_UNAVAILABLE':
    case 'TURN_PROVIDER_LIMIT_UNAVAILABLE': case 'TURN_PROVIDER_BUSY': case 'TURN_CALL_LIMIT':
    case 'TURN_SUPERSEDE_LIMIT': case 'TURN_CREDIT_ACCOUNT_REVIEW':
      return reason;
    default:
      return reason === unavailable || reason === configuration ? reason
        : reason.split(/[。，]/, 1)[0] + '。请直接输入第一句话。';
  }
}
