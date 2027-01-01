/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
export type Choice = { id: string; kind: 'keywords' | 'candidates' | 'continue' | 'generate'; text: string };
export type Latest = { step: 2 | 3; id: string };

// Card creation order is not confirmation order. Never revive a superseded choice,
// even when the most recent one was sent, became ineligible or is still loading.
export function choiceForStep(choices: Choice[], latest: Latest | null, step: 2 | 3, enough: boolean,
  sent: (id: string) => boolean, blocked: boolean) {
  const choice = latest ? latest.step === step && choices.find(c => c.id === latest.id)
    : step === 2 && choices.length === 1 && choices[0];
  if (!choice || sent(choice.id) || (choice.kind === 'generate' && (step !== 2 || enough))) return;
  return { ...choice, action: blocked ? 'locked' : 'send' };
}

// Same-origin tabs share only the scoped confirmation ID. The message always comes from server records.
export function readLatest(key: string): Latest | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    return (value?.step === 2 || value?.step === 3) && typeof value.id === 'string' ? value : null;
  } catch { return null; }
}

export function rememberLatest(key: string, { step, id }: Latest) {
  try { localStorage.setItem(key, JSON.stringify({ step, id })); } catch { /* Keep the current tab usable. */ }
}
