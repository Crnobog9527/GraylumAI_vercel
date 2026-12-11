/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffect, useState } from "react";
import resultStyles from "@/components/opc/positioning-result.module.css";

/**
 * POSITIONING-LAYOUT (Owner 2026-12-08, v5): the open question card is a message in the conversation, so it can scroll out of
 * view. `ref` goes on the open card's wrapper; `offscreen` is true only while that card exists and is outside the message list's
 * visible area. An answered card has no wrapper, so the reminder never shows for it.
 */
export function useOpenCardInView() {
  const [node, setNode] = useState<HTMLElement | null>(null), [offscreen, setOffscreen] = useState(false);
  useEffect(() => {
    setOffscreen(false);
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setOffscreen(!entry.isIntersecting),
      { root: node.closest<HTMLElement>("[role=log]"), threshold: 0 });
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  return {
    ref: setNode,
    offscreen: Boolean(node) && offscreen,
    show: () => node?.scrollIntoView?.({ block: "nearest", behavior: "smooth" }),
  };
}

/** "有 1 个提问等你回答", floating just above the message box; one tap scrolls back to the card. */
export function OpenCardPill({ shown, onShow }: { shown: boolean; onShow: () => void }) {
  return (
    <div className={resultStyles.cardPillRow}>
      {shown && <button type="button" className={resultStyles.cardPill} onClick={onShow}>
        <span aria-hidden="true"/>有 1 个提问等你回答</button>}
    </div>
  );
}
