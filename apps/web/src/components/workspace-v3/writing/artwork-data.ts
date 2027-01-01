/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { ArtworkChoices, ArtworkImage, ArtworkKey, ArtworkPage, ArtworkSave } from '@repo/api/src/shared/growth';
import { identifyImage, transferImage } from '@/lib/library-documents/production-image';
import type { trpc } from '@/trpc/client';

export type Photo = ArtworkChoices['items'][number];
export type Usage = ArtworkImage['usage'];
export type Version = ArtworkPage['versions'][number];
export const usages = {
  cover:'封面', illustration:'配图', subject:'主体参考', scene:'场景参考', product:'产品参考',
};
export const imageRef = ({id,version,accessRevision,claimRevision}:Photo) => ({id,version,accessRevision,claimRevision});
export type ArtworkIO = {
  history: (key:ArtworkKey & {before?:number})=>Promise<ArtworkPage>;
  choices: (key:ArtworkKey & {afterId?:string;documentId?:string})=>Promise<ArtworkChoices>;
  preview: (key:ArtworkKey, image:Photo)=>Promise<{jpeg:string}>;
  save: (input:ArtworkSave,retry:boolean)=>Promise<{version:number}>;
  receipt: (requestId:string)=>Promise<{version:number}|null>;
  upload: (file:File,signal:AbortSignal,tell:(s:string)=>void)=>Promise<string>;
};

export function artworkIO(client:ReturnType<typeof trpc.useUtils>['client']):ArtworkIO {
  const api = client.growth;
  const receipt = (requestId:string) => api.artworkReceipt.query({requestId});
  return {
    history: input => api.artworkHistory.query(input),
    choices: input => api.artworkChoices.query(input),
    preview: (key,photo) => api.artworkPreview.mutate({...key,image:imageRef(photo)}),
    receipt,
    async save(input,retry) {
      const prior = retry && await receipt(input.requestId);
      if (prior) return prior;
      try {
        return await api.artworkSave.mutate(input);
      } catch (e) {
        if (e instanceof Error && /^GROWTH_(?!UNAVAILABLE)/.test(e.message)) throw e;
        const result = await receipt(input.requestId);
        if (!result) throw e;
        return result;
      }
    },
    async upload(file,signal,tell) {
      const job = await identifyImage(file);
      let documentId = '';
      try {
        await transferImage(job, async args => {
          const result = await client.library.imageUpload.mutate(args);
          documentId = result.documentId;
          return result;
        },signal,tell);
      } catch (e) {
        if (e instanceof Error && /^LIBRARY_(IMAGE_INVALID|UPLOAD_EXPIRED|NOT_FOUND|DISABLED)$/.test(e.message)) {
          sessionStorage.removeItem(job.key);
        }
        throw e;
      }
      sessionStorage.removeItem(job.key);
      return documentId;
    },
  };
}
