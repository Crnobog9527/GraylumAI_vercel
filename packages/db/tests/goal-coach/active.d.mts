/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { Client } from 'pg';
export function activeGoal(client: Client, fourPlatforms?: boolean): Promise<{
  actor: string; business: string; item: string; id: string;
}>;
