/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { relative } from 'node:path';

const deadlines = new Set([
  'provider timeout after its headers (240 s deadline): the turn closes, its freeze is held, then refunded once',
  'provider silent until the deadline: no identity is refunded once after 24 hours',
]);

export function onlyOneDeadline(rootDir, tests) {
  if (tests.length !== 2 || tests.some(test => test.expectedStatus !== 'passed')) return false;
  const inFile = (test, file) => relative(rootDir, test.location.file) === file;
  return tests.some(test => inFile(test, '00-warmup.spec.ts') && test.title === 'warm-up: compile the routes the journeys use')
    && tests.some(test => inFile(test, '02-failures.spec.ts') && deadlines.has(test.title));
}

// Playwright supplies the actual selected tests before spawning its worker. If a selector starts matching
// another journey, the worker inherits its original full warm-up. No test selection or result changes.
export default class WarmupReporter {
  onBegin(config, suite) {
    if (process.env.SIM_CI_WARMUP === 'inspect' && onlyOneDeadline(config.rootDir, suite.allTests())) {
      process.env.SIM_CI_WARMUP = 'deadline';
    }
  }
}
