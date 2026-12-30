/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
export function guardTestRun(endpoint: string): {
  owner: string;
  labels: string[];
  done(): void;
  watchApp(pid: number, port: number): void;
};
