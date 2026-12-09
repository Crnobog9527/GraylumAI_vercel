/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useState } from 'react';
import { trpc } from '@/trpc/client';
import { useDebouncedValue } from '../tickets/useDebouncedValue';
import { toast } from '@/components/ui/sonner';
import { getSafeErrorMessage } from '@/lib/safe-error-message';
import type { AdminUser, UserStatus, MembershipLevel, UserRole } from './usersShared';
import { creditAdjustmentResult, describeUserChange, isSameAsCurrent, type PendingUserChange } from './userChange';

type User = AdminUser; // the name the moved code uses
export const SEARCH_DEBOUNCE_MS = 300;

// 用户管理后台页的全部状态、查询、请求和操作。从 page.tsx 原样搬出：页面只负责加载/出错状态和摆放各块界面。
export function useUsersAdmin() {
  // Filter state
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<UserStatus | 'all'>('all');
  const [membershipFilter, setMembershipFilter] = useState<MembershipLevel | 'all'>('all');
  const [roleFilter, setRoleFilter] = useState<UserRole | 'all'>('all');

  // Pagination state
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  // Dialog state
  const [creditDialogOpen, setCreditDialogOpen] = useState(false);
  const [selectedUser, setSelectedUser] = useState<User | null>(null);
  const [creditAdjustment, setCreditAdjustment] = useState({ amount: 0, reason: '' });
  const [creditError, setCreditError] = useState<string | null>(null);

  // A status, membership or role change waits here until the Owner confirms it with a reason.
  const [pendingChange, setPendingChange] = useState<PendingUserChange | null>(null);
  const [changeError, setChangeError] = useState<string | null>(null);

  // Detail sheet state
  const [detailSheetOpen, setDetailSheetOpen] = useState(false);
  const [detailUserId, setDetailUserId] = useState<string | null>(null);

  // Queries
  // The search box asks once typing pauses, not on every letter; the list on screen stays until the new one arrives, so a
  // search never blanks the page into its loading state (Owner on staging 12-09: the page reloaded on each letter).
  const search = useDebouncedValue(searchQuery, SEARCH_DEBOUNCE_MS);
  const { data, isLoading, error, refetch } = trpc.admin.getAllUsers.useQuery({
    limit: pageSize,
    offset: (currentPage - 1) * pageSize,
    search: search || undefined,
    status: statusFilter === 'all' ? undefined : statusFilter,
    membershipLevel: membershipFilter === 'all' ? undefined : membershipFilter,
    role: roleFilter === 'all' ? undefined : roleFilter,
  }, { placeholderData: previous => previous });

  const { data: userDetails, isLoading: isLoadingDetails, error: detailsError, refetch: refetchDetails } =
    trpc.admin.getUserDetails.useQuery({ userId: detailUserId! }, { enabled: !!detailUserId && detailSheetOpen });
  const retryDetails = () => { void refetchDetails(); };

  const users = data?.users ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.ceil(total / pageSize);

  // Mutations
  const utils = trpc.useUtils();

  // 主操作成功后刷新；操作日志没写上时单独提示，不重做主操作。
  const onUserChanged = (result: { auditRecorded?: boolean }) => {
    if (result.auditRecorded === false) toast.warning('操作已生效，但操作日志未记录');
    // 返回 Promise，等列表和详情真正刷新完再结束
    return Promise.all([utils.admin.getAllUsers.invalidate(), utils.admin.getUserDetails.invalidate()]);
  };

  const updateCredits = trpc.admin.adjustUserCredits.useMutation({
    onSuccess: async (result, input) => {
      await onUserChanged(result);
      const outcome = creditAdjustmentResult(input.amount, result);
      toast[outcome.tone](outcome.text);
      setCreditDialogOpen(false);
      setCreditAdjustment({ amount: 0, reason: '' });
      setSelectedUser(null);
    },
    onError: (error) => setCreditError(getSafeErrorMessage(error, '积分没有调整成功，请稍后再试')),
  });

  // One success and one failure path for the three confirmed changes: the dialog closes only when the change is saved.
  const confirmed = {
    onSuccess: async (result: { auditRecorded?: boolean }) => {
      const change = pendingChange;
      await onUserChanged(result);
      if (change) toast.success(describeUserChange(change).done);
      setPendingChange(null);
    },
    onError: (error: unknown) => setChangeError(getSafeErrorMessage(error, '没有保存成功，请稍后再试')),
  };
  const updateStatus = trpc.admin.updateUserStatus.useMutation(confirmed);
  const updateMembership = trpc.admin.updateUserMembership.useMutation(confirmed);
  const updateRole = trpc.admin.updateUserRole.useMutation(confirmed);
  const changePending = updateStatus.isPending || updateMembership.isPending || updateRole.isPending;

  // Handlers
  const handleAdjustCredits = async () => {
    const reason = creditAdjustment.reason.trim();
    if (!selectedUser || creditAdjustment.amount === 0 || !reason) return;
    setCreditError(null);
    updateCredits.mutate({ userId: selectedUser.id, amount: creditAdjustment.amount, reason });
  };

  const requestChange = (change: PendingUserChange) => {
    if (isSameAsCurrent(change)) return;
    setChangeError(null);
    setPendingChange(change);
  };
  const handleStatusChange = (user: User, to: UserStatus) => requestChange({ kind: 'status', user, to });
  const handleMembershipChange = (user: User, to: MembershipLevel) => requestChange({ kind: 'membership', user, to });
  const handleRoleChange = (user: User, to: UserRole) => requestChange({ kind: 'role', user, to });

  const confirmPendingChange = (reason: string) => {
    if (!pendingChange || changePending) return;
    setChangeError(null);
    const userId = pendingChange.user.id;
    if (pendingChange.kind === 'status') updateStatus.mutate({ userId, status: pendingChange.to, reason });
    else if (pendingChange.kind === 'membership') updateMembership.mutate({ userId, membershipLevel: pendingChange.to, reason });
    else updateRole.mutate({ userId, role: pendingChange.to, reason });
  };
  const cancelPendingChange = () => { setPendingChange(null); setChangeError(null); };

  const openUserDetail = (userId: string) => {
    setDetailUserId(userId);
    setDetailSheetOpen(true);
  };

  const hasActiveFilters = statusFilter !== 'all' || membershipFilter !== 'all' || roleFilter !== 'all' || searchQuery;

  const clearAllFilters = () => {
    setSearchQuery('');
    setStatusFilter('all');
    setMembershipFilter('all');
    setRoleFilter('all');
    setCurrentPage(1);
  };

  return {
    searchQuery, setSearchQuery, statusFilter, setStatusFilter, membershipFilter, setMembershipFilter, roleFilter, setRoleFilter,
    currentPage, setCurrentPage, pageSize, setPageSize,
    creditDialogOpen, setCreditDialogOpen, selectedUser, setSelectedUser, creditAdjustment, setCreditAdjustment,
    creditError, setCreditError, pendingChange, changeError, changePending, confirmPendingChange, cancelPendingChange,
    detailSheetOpen, setDetailSheetOpen,
    isLoading, error, refetch, userDetails, isLoadingDetails, detailsError: detailsError ?? null, retryDetails, users, total, totalPages,
    // the dialog only reads whether the adjustment is in flight (the full tRPC mutation type cannot be exported by name)
    updateCredits: { isPending: updateCredits.isPending },
    handleAdjustCredits, handleStatusChange, handleMembershipChange, handleRoleChange, openUserDetail,
    hasActiveFilters, clearAllFilters,
  };
}

export type UsersAdmin = ReturnType<typeof useUsersAdmin>;
