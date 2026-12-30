/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { randomUUID as id } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { artwork } from './store';

const actor = id();
const input = {businessId:id(),workItemId:id(),targetId:id(),accountId:id(),bindingId:id(),selectedId:id(),
  targetRevision:1,manifestRevision:1,image:{id:id(),version:2,accessRevision:3,claimRevision:null}};
const row = {...input.image,name:'图'};
const page = (items:object[]) => ({data:{brand:'花园',account:'花园日记',items,more:false},error:null});

it('checks scoped read access before and after creating a private thumbnail', async () => {
  const rpc = vi.fn().mockResolvedValue(page([row]));
  const thumbnail = vi.fn().mockResolvedValue({jpeg:'private'});
  const api = artwork({rpc} as unknown as Parameters<typeof artwork>[0],actor);
  await expect(api.preview(input,thumbnail)).resolves.toEqual({jpeg:'private'});
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(rpc).toHaveBeenCalledWith('growth_artwork_read',{a:actor,p:expect.objectContaining({targetId:input.targetId,documentId:row.id})});
  rpc.mockResolvedValueOnce(page([{...row,accessRevision:5}]));
  await expect(api.preview(input,thumbnail)).rejects.toThrow('GROWTH_VERSION_CONFLICT');
  expect(thumbnail).toHaveBeenCalledTimes(1);
  rpc.mockResolvedValueOnce(page([row])).mockResolvedValueOnce(page([]));
  await expect(api.preview(input,thumbnail)).rejects.toThrow('GROWTH_VERSION_CONFLICT');
  expect(thumbnail).toHaveBeenCalledTimes(2);
});
