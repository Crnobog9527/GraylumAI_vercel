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

it('keeps the same editor during a transient refetch error after admission', () => {
  const actor = { actor: 'example' };
  expect(render(actor, undefined, false)).toContain('loading');
  expect(render(actor)).toContain('example');
  expect(render(actor, new Error('offline'))).toContain('example');
  expect(render(actor, { data: { httpStatus: 503 } })).toContain('example');
});
it('never opens on missing access, revocation or invalid credentials', () => {
  expect(() => render(undefined, new Error('offline'))).toThrow('NOT_FOUND');
  expect(() => render(null)).toThrow('NOT_FOUND');
  for (const httpStatus of [401, 403]) {
    expect(() => render({ actor: 'example' }, { data: { httpStatus } })).toThrow('NOT_FOUND');
  }
});
