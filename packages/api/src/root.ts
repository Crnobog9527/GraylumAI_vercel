import { paymentDisputesRouter } from './routers/paymentDisputes';
import { firstLoopRouter } from './routers/firstLoop';
import { avatarVideoRouter } from './routers/avatarVideo';
import { researchRouter } from './routers/research';
import { libraryRouter } from './routers/library';
import { voiceRouter } from './routers/voice';
import { voiceFlagRouter } from './routers/voiceFlag';
import { reportModelRouter } from './routers/reportModel';
import { socialMediaFlagRouter } from './routers/socialMediaFlag';
import { skillTranslationsRouter } from './routers/skillTranslations';
import { opcRouter } from './routers/opc';
import { runtimeRouter } from './routers/runtime';
import { workbenchRouter } from './routers/workbench';
import { mergeRouters, router } from './trpc';
import { runtimeRateLimitsRouter } from './routers/runtimeRateLimits';
import { modelIdentityRouter } from './routers/modelIdentity';
import { platformSecretsRouter } from './routers/platformSecrets';
import { paymentNoticesRouter } from './routers/paymentNotices';
import { researchToolsRouter } from './routers/researchTools';
import { mentorBudgetRouter } from './routers/mentorBudget';
import { chatRouter } from './routers/chat';
import { userRouter } from './routers/user';
import { creditsRouter } from './routers/credits';
import { ticketRouter } from './routers/ticket';
import { settingsRouter } from './routers/settings';
import { modelRouter } from './routers/model';
import { modelReasoningRouter } from './routers/modelReasoning';
import { modelPricingRouter } from './routers/modelPricing';
import { billingReportRouter } from './routers/billingReport';
import { adminRouter } from './routers/admin';
import { adminAccessRouter } from './routers/adminAccess';
import { modulesRouter } from './routers/modules';
import { diagnosticsRouter } from './routers/diagnostics';
import { costsRouter } from './routers/costs';
import { paymentsRouter } from './routers/payments';
import { skillsRouter } from './routers/skills';
import { accountRouter } from './routers/account';
import { dataUseRouter } from './routers/dataUse';
import { analyticsRouter } from './routers/analytics';
import { founderRouter } from './routers/founder';
import { expertConsultRouter } from './routers/expertConsult';
import { publishMonitorRouter } from './routers/publishMonitor';
import { fusionSettingsRouter } from './routers/fusionSettings';
import { fusionReviewRouter } from './routers/fusionReview';
import { fusionCompareRouter } from './routers/fusionCompare';
import { connectorsRouter } from './routers/connectors';
import { chatPhotosRouter } from './routers/chatPhotos';
import { positioningTrialRouter } from './routers/positioningTrial';
import { workspaceV3Router } from './routers/workspaceV3';
import { growthRouter } from './routers/growth';

/**
 * 主路由器
 *
 * 在这里注册所有子路由器
 */
export const appRouter = router({
  chat: chatRouter,
  avatarVideo: avatarVideoRouter,
  firstLoop: firstLoopRouter,
  user: userRouter,
  analytics: analyticsRouter,
  credits: creditsRouter,
  ticket: ticketRouter,
  settings: settingsRouter,
  model: modelRouter,
  modelReasoning: modelReasoningRouter,
  modelPricing: modelPricingRouter,
  billingReport: billingReportRouter,
  mentorBudget: mentorBudgetRouter,
  reportModel: reportModelRouter,
  fusionSettings: fusionSettingsRouter,
  fusionReview: fusionReviewRouter,
  fusionCompare: fusionCompareRouter,
  socialMediaFlag: socialMediaFlagRouter,
  skillTranslations: skillTranslationsRouter,
  runtimeRateLimits: runtimeRateLimitsRouter,
  modelIdentity: modelIdentityRouter,
  platformSecrets: platformSecretsRouter,
  paymentNotices: paymentNoticesRouter,
  paymentDisputes: paymentDisputesRouter,
  researchTools: researchToolsRouter,
  research: researchRouter,
  admin: mergeRouters(adminRouter, adminAccessRouter),
  modules: modulesRouter,
  diagnostics: diagnosticsRouter,
  costs: costsRouter,
  payments: paymentsRouter,
  skills: skillsRouter,
  workbench: workbenchRouter,
  runtime: runtimeRouter,
  opc: opcRouter,
  account: accountRouter,
  dataUse: dataUseRouter,
  founder: founderRouter,
  expertConsult: expertConsultRouter,
  publishMonitor: publishMonitorRouter,
  library: libraryRouter,
  voice: voiceRouter,
  voiceFlag: voiceFlagRouter,
  // INTEGRATION-SHOTVIVA: the user's own connector state.
  connectors: connectorsRouter,
  chatPhotos: chatPhotosRouter,
  workspaceV3: workspaceV3Router,
  positioningTrial: positioningTrialRouter,
  // GROWTH-LOOP (unfinished): off outside the workspace_v3 list.
  growth: growthRouter,
});

/**
 * 导出类型供客户端使用
 */
export type AppRouter = typeof appRouter;
export type { AdminSkill } from './routers/skills';
