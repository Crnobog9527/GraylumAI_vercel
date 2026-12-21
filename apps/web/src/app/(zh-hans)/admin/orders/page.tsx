/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { Suspense } from 'react';
import { AdminPaymentOrders } from '@/components/admin/AdminPaymentOrders';
import AdminLoadingState from '@/components/admin/AdminLoadingState';

export default function AdminOrdersPage() {
  // The list reads `?user=` from the address, which needs a Suspense boundary.
  return <Suspense fallback={<AdminLoadingState />}><AdminPaymentOrders /></Suspense>;
}
