/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {isAnswerSourceDenied,isInputTooLong,isReleasedRefusal} from "./mentor-turn";
import {DEFINITE_REFUSAL_NOTICE} from "@/app/(zh-hans)/app/runtime/gate-notices";
import {STEP_SUMMARY_REFUSED} from "./step-summary";
import {gateAdmissionNotice} from "@/lib/runtime-gate-notice";
import {unsavedBalanceText} from "@/lib/balance-cut";
import {RUNTIME_INPUT_TOO_LONG_MESSAGE} from "../../../../../../../../packages/api/src/shared/runtimeInputMessages";
const admissionPaths=['opc.prepareStep','opc.mentorTurnStream','runtime.prepare'];
const retained=' 原请求与输入已保留；条件恢复后可继续核对同一请求。';
/** Only an explicit admission response can replace the unknown-outcome notice.
 * This changes wording only: the original request and recovery identity stay.
 * Refusals keep their fixed server wording (PRECONDITION_FAILED/FORBIDDEN come
 * from the fixed staging table); any other 503 gets one fixed notice and never
 * its server text, nor a rate-limit notice it is not. */
export function admissionMessage(cause:unknown):string|null {
 if(isAnswerSourceDenied(cause))return '这张卡已经过期，请看最新的回复。';
 // A sent turn that ended without a reply: its words are back in the box and its notice says so (failed-turn.ts).
 if(cause instanceof Error&&cause.name==='TurnEnded')return cause.message;
 // BILL-ACTUAL: a turn refused for the balance says so, not the unspecific failure.
 if(cause instanceof Error&&cause.name==='TurnRefused'&&unsavedBalanceText(String((cause as {code?:unknown}).code)))return cause.message;
 // Only a released summary click (step-summary.ts); an ordinary turn's refusal keeps its retained request.
 if(cause instanceof Error&&cause.message===STEP_SUMMARY_REFUSED)return (cause as {code?:unknown}).code==='OPC_CAPTURE_INPUT_LIMIT'
  ? '这一步的内容超出了 AI 教练单次能处理的长度，这次小结没有生成，也没有扣费。可以直接在右侧清单核对后确认。'
  : '这次“这一步先到这里”没有被接受，没有扣费。可以继续和 AI 教练聊，或稍后再点一次。';
 const gate=gateAdmissionNotice(cause,admissionPaths);
 if(gate)return gate;
 if(!(cause instanceof Error)||!('data' in cause)||!cause.data||typeof cause.data!=='object')return null;
 const data=cause.data as {code?:unknown;path?:unknown};
 // Refused before admission and released: say why, never that the request is kept.
 if(isReleasedRefusal(cause))return isInputTooLong(cause)?RUNTIME_INPUT_TOO_LONG_MESSAGE
  :['PRECONDITION_FAILED','FORBIDDEN'].includes(String(data.code))?cause.message:DEFINITE_REFUSAL_NOTICE;
 if(!admissionPaths.includes(String(data.path)))return null;
 if(data.code==='SERVICE_UNAVAILABLE')return '服务暂时不可用，请稍后再试。'+retained;
 if(!['PRECONDITION_FAILED','FORBIDDEN'].includes(String(data.code)))return null;
 // Too-long input is not a retained request waiting for a condition: ask the user to split it.
 if(isInputTooLong(cause))return RUNTIME_INPUT_TOO_LONG_MESSAGE;
 return cause.message+retained;
}
