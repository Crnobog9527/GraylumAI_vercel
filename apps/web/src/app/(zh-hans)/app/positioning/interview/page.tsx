/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { notFound } from 'next/navigation';

// Reserve the retired interview path so it cannot be read as a draft ID.
export default function RetiredInterview() {
  notFound();
}
