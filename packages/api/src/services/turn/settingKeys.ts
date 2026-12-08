/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
/** CORE-PATH-V2 settings, read with the admission configuration (runtime/admissionConfiguration.ts), never on their own. */
export const CORE_PATH_SETTING = 'core_path_v2';
/** The route profiles of the one quote path (2.8, Fable 10-28): runtime_payg_production's shape without window or expiry. */
export const RUNTIME_PAYG_SETTING = 'runtime_payg';
/** BILL-ACTUAL PR-4: the providers this environment's OpenRouter workspace may route to (admission/routeAdmission.ts). Its own key,
 * so writing it never touches runtime_payg, which an earlier release still validates strictly. */
export const RUNTIME_PAYG_PROVIDERS_SETTING = 'runtime_payg_providers';
