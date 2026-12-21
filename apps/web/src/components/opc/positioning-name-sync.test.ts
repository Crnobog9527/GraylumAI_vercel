/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it, vi } from 'vitest';
import { UNNAMED_BUSINESS, useAutoPositioningName } from './positioning-name';

const mocks = vi.hoisted(() => ({ name: '', list: '', edit: vi.fn().mockResolvedValue({}) }));
vi.mock('react', () => ({ useRef: () => ({ current: false }), useEffect: (run: () => void) => run() }));
vi.mock('@/trpc/client', () => ({
  trpc: {
    opc: {
      list: { useQuery: () => ({ data: { drafts: [{ draftId: 'd', businessId: 'b', businessName: mocks.list }] } }) },
      library: { useQuery: () => ({ data: { businesses: [{ businessId: 'b', name: mocks.name, revision: 3 }] } }) },
      editLibrary: { useMutation: () => ({ mutateAsync: mocks.edit }) },
    },
    useUtils: () => ({ opc: { list: { invalidate: vi.fn() }, library: { invalidate: vi.fn() } } }),
  },
}));

it.each([
  [UNNAMED_BUSINESS, '手动改名', false],
  ['手动改名', UNNAMED_BUSINESS, false],
  [UNNAMED_BUSINESS, UNNAMED_BUSINESS, true],
] as const)('list %s, library %s', (list, name, allowed) => {
  mocks.edit.mockClear();
  Object.assign(mocks, { list, name });
  useAutoPositioningName('d', { s1: { schema: [{ id: 'track' }], values: { track: { value: '摄影', status: 'confirmed' } } } });
  expect(mocks.edit).toHaveBeenCalledTimes(allowed ? 1 : 0);
  if (allowed) expect(mocks.edit).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 3, patch: { name: '摄影' } }));
});
