/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { ReactNode } from 'react';
import { ChatPhotoStrip } from '@/components/chat-display/runtime-messages';

/** A message the user sent in the topic discussion, with the images sent with it (chat photos, or this browser's copy while sending). */
export function TopicUserMessage({ text, photos, pending, children }: { text: string; photos?: readonly string[]; pending?: boolean;
  children?: ReactNode }) {
  return (
    <div className="flex flex-col items-end gap-2" data-message-role={pending ? 'user' : undefined}>
      <ChatPhotoStrip photos={photos}/>
      <p className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl bg-[#f5f5f6] px-4 py-3 text-[15px] leading-[1.75] text-[#303030]">
        {text}{children}
      </p>
    </div>
  );
}
