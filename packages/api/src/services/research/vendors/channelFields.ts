/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { channelProfile } from '../../../shared/channelProfile';
import { get, text } from './fields';
import type { ResearchItem } from './types';

type Raw = Record<string, unknown>;
/** Only the author's own fields. A video's cover and description do not describe the channel. */
export function withChannel(item: ResearchItem, raw: Raw, source: 'profile' | 'youtube' | 'author' | 'user') {
  const avatar = ['avatar_url', 'avatar', 'avatar.0.url', 'avatar.thumbnails.0.url', 'avatar_thumb.url_list.0',
    'avatar_medium.url_list.0', 'avatar_larger.url_list.0', 'imageb', 'images', 'image', 'face', 'profile_image_url_https',
    'legacy.profile_image_url_https', 'channel_avatar', 'channel_avatar_url', 'channel_thumbnail', 'channel_thumbnail.0.url',
    'channel_logo', 'channel_icon', 'channel.icon', 'channel.avatar', 'channel.thumbnail',
    'channel_avatar.0.url', 'channel_avatar.thumbnails.0.url', 'channel_logo.0.url', 'channel_thumbnail.url',
    'channel_thumbnails.0.url', 'channel.avatar.0.url', 'channel_thumbnail.thumbnails.0.url', 'avatar.url', 'avatar_url_list.0'];
  const bio = ['signature', 'description', 'bio', 'desc', 'sign', 'legacy.description', 'channel_description', 'channel.description'];
  const read = (paths: string[]) => text(raw, source === 'youtube' ? paths.filter(path => path.startsWith('channel'))
    : source === 'profile' ? paths : paths.map(path => source + '.' + path));
  Object.assign(item.fields, channelProfile({ avatarUrl: read(avatar), bio: read(bio) }));
  return item;
}

/** get_channel_videos returns the public channel header alongside videos. Only a requested missing
 * field is deliverable here. Videos, unrelated channels or previously known values cannot trigger a charge.
 */
export function channelHeader(json: unknown, account: string | undefined, missing: { avatar: boolean; bio: boolean }): ResearchItem[] {
  const header = get(json, 'data.channel');
  if (!account || !header || typeof header !== 'object' || get(header, 'id') !== account) return [];
  const profile = withChannel({ fields: { id: account }, missing: [] }, header as Raw, 'profile');
  return (missing.avatar && profile.fields.avatarUrl) || (missing.bio && profile.fields.bio) ? [profile] : [];
}
