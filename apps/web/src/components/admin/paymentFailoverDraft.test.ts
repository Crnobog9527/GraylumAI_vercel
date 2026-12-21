/*
 * Copyright (c) 2026 Grayscale Luminary LLC.
 * All rights reserved.
 * This code is proprietary and confidential.
 */
import {expect,it} from 'vitest';
import {buildPaymentChannelSave,readPaymentChannelSetting} from './paymentFailoverDraft';
it('defaults only a valid legacy method route to Stripe and sends a version claim',()=>{
  expect(readPaymentChannelSetting({version:8,card:{enabled:true}})).toEqual({version:8,channel:'stripe'});
  expect(readPaymentChannelSetting({version:9,card:{enabled:true},newPurchaseChannel:'waffo'})).toEqual({version:9,channel:'waffo'});
  for(const value of [null,{channel:'stripe',version:1},{version:0,card:{enabled:true}},
    {version:1,card:{enabled:true},newPurchaseChannel:'paypal'}]) expect(readPaymentChannelSetting(value)).toBeNull();
  expect(buildPaymentChannelSave({version:8,channel:'stripe'},'waffo')).toEqual({expectedVersion:8,channel:'waffo'});
});
import {PAYMENT_CHANNEL_SAVE_ERROR_TEXT,classifyPaymentChannelSaveError} from './paymentFailoverDraft';
it('classifies a stale version as a conflict that needs a re-read',()=>{
  expect(classifyPaymentChannelSaveError({data:{code:'CONFLICT'}})).toBe('conflict');
  expect(classifyPaymentChannelSaveError({data:{code:'BAD_REQUEST'}})).toBe('failed');
  expect(classifyPaymentChannelSaveError(null)).toBe('failed');
});
it('never claims an unconfirmed save left the setting unchanged',()=>{
  expect(PAYMENT_CHANNEL_SAVE_ERROR_TEXT.failed).not.toContain('没有改变');
  expect(PAYMENT_CHANNEL_SAVE_ERROR_TEXT.failed).toContain('重新读取');
});
