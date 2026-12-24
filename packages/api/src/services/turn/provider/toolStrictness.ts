/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */

/*
 * CORE-PATH-V2: from version 5.6 on, Claude refuses a `strict` tool whose schema uses a keyword outside its structured-output subset
 * (staging turn 7229, 2026-12-24: HTTP 400 "For 'array' type, property 'maxItems' is not supported", so every positioning turn
 * failed). Our schemas carry such limits on purpose (2 to 5 options, text lengths), and the Agents SDK marks every tool strict.
 * For these models the tools are sent without `strict`: the model still sees the whole schema, and the arguments are checked by
 * the tool's own Zod schema as before (runner.ts errorFunction / invalidResult). Every other model's request keeps its exact bytes.
 */
const CLAUDE = /^anthropic\/claude-[a-z]+-(\d+)(?:\.(\d+))?$/;

export function refusesStrictLimits(model: string): boolean {
  const version = CLAUDE.exec(model);
  if (!version) return false;
  const major = Number(version[1]), minor = Number(version[2] ?? 0);
  return major > 5 || (major === 5 && minor >= 6);
}

/** The request body as this model accepts it; the same string when nothing has to change. */
export function withAcceptedTools(model: string, body: string): string {
  if (!refusesStrictLimits(model)) return body;
  const request = JSON.parse(body) as { tools?: Array<{ function?: { strict?: unknown } }> };
  if (!Array.isArray(request.tools) || !request.tools.some(tool => tool.function && 'strict' in tool.function)) return body;
  for (const tool of request.tools) if (tool.function) delete tool.function.strict;
  return JSON.stringify(request);
}
