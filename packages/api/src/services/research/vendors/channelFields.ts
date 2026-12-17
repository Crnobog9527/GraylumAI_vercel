/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { channelProfile } from '../../../shared/channelProfile';
import { text } from './fields';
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
