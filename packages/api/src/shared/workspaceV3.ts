/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';
import { GROWTH_PLATFORMS } from './growth/platforms';

/**
 * WORKSPACE-V3 (unfinished): what the new workspace's frame shows of all of a user's brands, from one database read (migration
 * workspace_v3_summary). Which posts count and which number they have is decided there; here they are only put together by work.
 */
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const count = z.number().nullable();
const platform = z.enum(GROWTH_PLATFORMS);
export const workspaceV3Rows = z.object({ brands: z.array(z.object({
  id: z.string().uuid(), name: z.string(), asOf: day,
  platforms: z.array(z.object({ platform, name: z.string(), handle: z.string().nullable(), fans: count, weekNewFans: count,
    /** The day the platform was last read to its end. null: never, or not finished, so no posts in `sent` means "not known". */
    readOn: day.nullable() }).strict()),
  /** This month's posts, and publications whose post has not been found (no numbers). `work` is the post's own id when no work is known. */
  sent: z.array(z.object({ work: z.string().uuid(), platform, on: day, reach: count, likes: count }).strict()),
}).strict()) }).strict();

type Sent = z.infer<typeof workspaceV3Rows>['brands'][number]['sent'][number];
type Publication = Pick<Sent, 'platform' | 'reach' | 'likes'> & { status: 'published'; publishedOn: string };

export function workspaceV3Summary({ brands }: z.infer<typeof workspaceV3Rows>) {
  return { source: 'live' as const, brands: brands.map(({ sent, ...brand }) => {
    const works = new Map<string, Publication[]>();
    for (const { work, platform: on, on: publishedOn, reach, likes } of sent) {
      works.set(work, [...works.get(work) ?? [], { platform: on, status: 'published', publishedOn, reach, likes }]);
    }
    return { ...brand, works: [...works].map(([id, publications]) => ({ id, publications })) };
  }) };
}
