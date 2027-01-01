/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { randomUUID as id } from 'node:crypto';
import { expect, it } from 'vitest';
import { artworkSave, artworkReceipt } from './artwork';

const image = (usage:string) => ({id:id(),version:1,accessRevision:0,claimRevision:0,usage});
const key = {businessId:id(),workItemId:id(),targetId:id(),accountId:id(),bindingId:id(),selectedId:id(),
  targetRevision:1,manifestRevision:1,requestId:id(),parentId:null,confirmed:true};
const command = {...key,action:'save',direction:'左边留白',images:['cover','illustration','subject','scene','product'].map(image)};

it('keeps production references separate from publishing assets and confirmation', () => {
  expect(artworkSave.parse(command)).toEqual(command);
  expect(artworkSave.safeParse({...command,images:[]}).success).toBe(true);
  for (const patch of [{confirmed:false},{actor:id()},{assets:[]},{selectedId:null},{direction:'a'.repeat(2001)},
    {images:[image('slide')]},{images:[image('cover'),image('cover')]},{images:[...command.images,command.images[1]]},
    {images:Array.from({length:21},()=>image('illustration'))}]) {
    expect(artworkSave.safeParse({...command,...patch}).success).toBe(false);
  }
});
it('restores only by version and never returns content in a receipt', () => {
  const restore = {...key,action:'restore',sourceId:id()};
  expect(artworkSave.parse(restore)).toEqual(restore);
  expect(artworkSave.safeParse({...restore,...command,action:'restore'}).success).toBe(false);
  expect(artworkReceipt.safeParse({versionId:id(),version:1,images:[]}).success).toBe(false);
});
