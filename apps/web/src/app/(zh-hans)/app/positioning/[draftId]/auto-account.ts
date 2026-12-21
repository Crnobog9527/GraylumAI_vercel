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

const ALIASES: Record<string, string[]> = { x: ['twitter'] };
const names = (code: string) => [(PLATFORM_NAMES[code] ?? code).toLowerCase(), code, ...(ALIASES[code] ?? [])];
/** A Latin name counts only as a whole word ("x" is not every x in a sentence, review of #2197); a Chinese name anywhere. */
const mentions = (text: string, name: string) => /[a-z0-9]/.test(name)
  ? new RegExp(`(^|[^a-z0-9])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`).test(text) : text.includes(name);

/** The platform code of the report's main platform (then any platform it names), among those the user can add; else null. */
export function reportPlatform(data: Data, allowed: readonly string[]): string | null {
  const named = [...(data?.platforms ?? [])].sort((a, b) => Number(b.role === "main") - Number(a.role === "main"));
  for (const { platform } of named) {
    const text = (platform ?? "").trim().toLowerCase();
    if (!text) continue;
    const code = allowed.find(candidate => candidate === text || PLATFORM_NAMES[candidate]?.toLowerCase() === text)
      ?? allowed.find(candidate => names(candidate).some(name => mentions(text, name)));
    if (code) return code;
  }
  return null;
}

/** A handle the report gives as a plain handle ("@weekend_tax" or "weekend.tax"), lower-cased; a reminder sentence is not one. */
export function reportHandle(data: Data): string | null {
  const raw = (data?.accountKit?.handle ?? "").trim().replace(/^@/, "").toLowerCase();
  return /^[a-z0-9][a-z0-9._-]{1,59}$/.test(raw) && ACCOUNT_KEY.test(raw) ? raw : null;
}

/**
 * The new account's key and the name it shows. Without a handle the key comes from `seed` (the report's execution id): the same
 * report always asks for the same account, so a 定稿 whose answer was lost is replayed, not refused (review of #2197).
 */
export function autoAccount(platform: string, data: Data, seed: string) {
  const handle = reportHandle(data);
  const tail = seed.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8) || "account";
  return handle ? { account: handle, displayName: null }
    : { account: `${platform}-${tail}`, displayName: `我的 ${platformName(platform)} 账号` };
}
