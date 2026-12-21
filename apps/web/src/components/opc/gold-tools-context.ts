'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createContext, useContext } from 'react';

/**
 * 多模型对比 and 评审团 for the message box's "+" menu (Owner 2026-12-20, g-graylum#1208: they left the rail). The signed-in frame
 * (workspace-frame.tsx) provides the entries of rail-gold-tools.tsx and keeps their dialogs; without a frame the menu shows none.
 */
export type GoldTools = { onCompare?: () => void; onJury?: () => void };
export const GoldToolsContext = createContext<GoldTools>({});
export const useGoldTools = () => useContext(GoldToolsContext);
