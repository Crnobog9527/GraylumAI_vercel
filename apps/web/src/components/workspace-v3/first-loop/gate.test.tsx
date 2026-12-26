/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { FirstLoopGate } from './gate';

const query = vi.hoisted(() => vi.fn());
vi.mock('@/trpc/client', () => ({ trpc: { firstLoop: { access: { useQuery: query } } } }));
vi.mock('next/dynamic', () => ({ default: () => ({ actor }: { actor: string }) => <p>{actor}</p> }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('NOT_FOUND'); } }));
vi.mock('@/components/opc/signed-in-shell', () => ({ SignedInShell: () => <p>loading</p> }));

function render(data: { actor: string } | null | undefined, error?: unknown, fetched = true) {
  query.mockReturnValue({ isFetchedAfterMount: fetched, isError: !!error, error, data });
  return renderToStaticMarkup(<FirstLoopGate />);
}

it('requires a fresh grant on each mount even when there is cached data', () => {
  const actor = { actor: 'example' };
  expect(render(actor, undefined, false)).toContain('loading');
  expect(render(actor)).toContain('example');
  for (const error of [new Error('offline'), { data: { httpStatus: 503 } }, { meta: { response: { status: 429 } } }]) {
    expect(() => render(actor, error)).toThrow('NOT_FOUND');
    expect(() => render(undefined, error)).toThrow('NOT_FOUND');
  }
});
it('never opens on missing access, revocation or invalid credentials', () => {
  expect(() => render(undefined, new Error('offline'))).toThrow('NOT_FOUND');
  expect(() => render(null)).toThrow('NOT_FOUND');
  for (const httpStatus of [401, 403]) {
    expect(() => render({ actor: 'example' }, { data: { httpStatus } })).toThrow('NOT_FOUND');
  }
});
