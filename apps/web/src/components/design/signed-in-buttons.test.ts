/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// UI-POLISH U3: on the library, 我的文档, 我的文风 and integrations pages a dark primary button, an outlined button and
// a delete button each have one look, taken from the design tokens (DESIGN.md: `--gl-action`, 8px, at least 34px). These
// pages used to write their own colours (#242424, #8a3d2e), radii (7px) and heights (30 to 39px).
const FILES = ['app/(zh-hans)/app/library/library.module.css', 'components/library/my-documents.module.css',
  'components/voice/my-voice.module.css', 'components/integrations/integrations.module.css'];
const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
/** Every rule whose selector mentions a button or one of the button classes, outside the phone layouts. */
function buttonRules(css: string) {
  const desktop = css.replace(/@media[^{]*\{(?:[^{}]|\{[^{}]*\})*\}/g, '');
  return [...desktop.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => ({ selector: match[1].trim(), body: match[2] }))
    .filter(rule => /button|\.pick|\.saveTopic|\.primary|\.secondary|\.danger|\.confirm|\.quiet/.test(rule.selector));
}

describe.each(FILES)('buttons in %s', file => {
  const rules = buttonRules(read(file));

  it('has button rules to check', () => { expect(rules.length).toBeGreaterThan(0); });

  it('fills a primary button with the action token, never with a colour of its own', () => {
    for (const rule of rules) {
      expect(rule.body, rule.selector).not.toMatch(/background(?:-color)?:\s*#(?:242424|222|292929|1f1f1f)\b/i);
    }
  });

  it('colours a delete button with the error token', () => {
    const destructive = rules.filter(item => /\.danger\b|\.confirm\b/.test(item.selector));
    for (const rule of destructive) expect(rule.body, rule.selector).not.toMatch(/#8a3d2e|#c73535|#dc2626/i);
    // where a page has a delete button, its colour comes from the token
    if (destructive.length) expect(destructive.some(rule => /var\(--gl-error/.test(rule.body))).toBe(true);
  });

  it('gives no bordered or filled button a height under 34px or a 7px corner', () => {
    for (const rule of rules.filter(item => /border:\s*1px|background:\s*var\(--gl-(?:action|error)/.test(item.body))) {
      const height = rule.body.match(/(?:min-)?height:\s*(\d+)px/);
      if (height) expect(Number(height[1]), rule.selector).toBeGreaterThanOrEqual(34);
      expect(rule.body, rule.selector).not.toMatch(/border-radius:\s*7px/);
    }
  });
});
