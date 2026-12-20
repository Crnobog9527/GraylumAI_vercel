/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { PLATFORM_NAMES, platformName } from "@/components/publish-monitor/labels";

/*
 * Owner 2026-12-20 (g-graylum#1193, "定稿时账号怎么建？：自动建"): 定稿 files the positioning under the report's main platform and
 * an account made for it, without asking the user to pick or type. The account is named by the report's handle when it is a
 * real handle, else "我的 <平台> 账号" (shown name), renamed later in the rail. Code only: nothing here calls a model.
 */
type Platforms = readonly { platform?: string; role?: string }[] | undefined;
type Data = { platforms?: Platforms; accountKit?: { handle?: string } } | undefined;

const ACCOUNT_KEY = /^[a-z0-9][a-z0-9._:-]{0,127}$/;

/** The platform code of the report's main platform (then any platform it names), among those the user can add; else null. */
export function reportPlatform(data: Data, allowed: readonly string[]): string | null {
  const named = [...(data?.platforms ?? [])].sort((a, b) => Number(b.role === "main") - Number(a.role === "main"));
  for (const { platform } of named) {
    const text = (platform ?? "").trim().toLowerCase();
    if (!text) continue;
    const code = allowed.find(candidate => candidate === text || PLATFORM_NAMES[candidate]?.toLowerCase() === text)
      ?? allowed.find(candidate => text.includes((PLATFORM_NAMES[candidate] ?? candidate).toLowerCase()));
    if (code) return code;
  }
  return null;
}

/** A handle the report gives as a plain handle ("@weekend_tax" or "weekend.tax"), lower-cased; a reminder sentence is not one. */
export function reportHandle(data: Data): string | null {
  const raw = (data?.accountKit?.handle ?? "").trim().replace(/^@/, "").toLowerCase();
  return /^[a-z0-9][a-z0-9._-]{1,59}$/.test(raw) && ACCOUNT_KEY.test(raw) ? raw : null;
}

/** The new account's key and the name it shows. Without a handle the key is unique per call (`random` is injectable for tests). */
export function autoAccount(platform: string, data: Data, random: () => string = () => crypto.randomUUID().slice(0, 8)) {
  const handle = reportHandle(data);
  return handle ? { account: handle, displayName: null }
    : { account: `${platform}-${random()}`, displayName: `我的 ${platformName(platform)} 账号` };
}
