/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { Coins } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { adminUserContact } from '@/lib/adminUserContact';
import { formatLastLogin } from './lastLogin';
import { formatDay } from './userDetailLabels';
import {
  UserActivitySection, UserOrdersSection, UserSubscriptionSection, UserTicketsSection, UserTransactionsSection,
} from './UserDetailSections';
import {
  membershipConfig, statusConfig, type AdminUser, type MembershipLevel, type UserRole, type UserStatus,
} from './usersShared';
import type { UsersAdmin } from './useUsersAdmin';

const cardStyle = { background: 'var(--bg-secondary)', border: '1px solid var(--border-primary)' };
const fieldStyle = { background: 'var(--bg-tertiary)', borderColor: 'var(--border-primary)' };
const menuStyle = { background: 'var(--bg-secondary)', borderColor: 'var(--border-primary)' };
const muted = { color: 'var(--text-tertiary)' };
const strong = { color: 'var(--text-primary)' };

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg p-3 text-center" style={{ background: 'var(--bg-tertiary)' }}>
      <p className="text-xl font-bold" style={strong}>{value}</p>
      <p className="text-xs" style={muted}>{label}</p>
    </div>
  );
}

function Manage<T extends string>({ label, testId, value, options, onChange }: {
  label: string; testId: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void;
}) {
  return (
    <label className="space-y-1 text-xs" style={muted}>
      <span>{label}</span>
      <Select value={value} onValueChange={(next) => onChange(next as T)}>
        <SelectTrigger data-testid={testId} className="h-9" style={fieldStyle}><SelectValue /></SelectTrigger>
        <SelectContent style={menuStyle}>
          {options.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </label>
  );
}

const statusOptions = (Object.keys(statusConfig) as UserStatus[]).map(value => ({ value, label: statusConfig[value].label }));
const membershipOptions = (Object.keys(membershipConfig) as MembershipLevel[])
  .map(value => ({ value, label: membershipConfig[value].label }));
const roleOptions: { value: UserRole; label: string }[] = [{ value: 'user', label: '普通用户' }, { value: 'admin', label: '管理员' }];

// 用户详情：一个账号的全貌和对它的全部操作都在这一处。
// 资料与管理、使用情况、会员订阅、订单、积分流水、工单、操作记录。改动都走表格同一套确认。
export function UserDetailSheet({ admin }: { admin: UsersAdmin }) {
  const {
    detailSheetOpen, setDetailSheetOpen, userDetails, isLoadingDetails, detailsError, retryDetails,
    handleStatusChange, handleMembershipChange, handleRoleChange, setSelectedUser, setCreditDialogOpen,
  } = admin;
  const user = userDetails ? userDetails.profile as AdminUser : null;

  return (
    <Sheet open={detailSheetOpen} onOpenChange={setDetailSheetOpen}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-[640px]" style={{ background: 'var(--bg-primary)', borderColor: 'var(--border-primary)' }}>
        <SheetHeader>
          <SheetTitle style={strong}>用户详情</SheetTitle>
          <SheetDescription className="sr-only">查看这个账号的会员、订单、积分、工单和操作记录，并修改它。</SheetDescription>
        </SheetHeader>

        {isLoadingDetails ? (
          <div className="flex items-center justify-center py-12" role="status" aria-label="正在读取用户详情">
            <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-t-2 border-[var(--color-primary)]" />
          </div>
        ) : detailsError ? (
          <div className="mt-6 space-y-3 rounded-lg p-4 text-sm" style={cardStyle} role="alert">
            <p style={strong}>这个用户的详情没有读出来。</p>
            <Button variant="outline" size="sm" onClick={retryDetails} className="border-[var(--border-primary)]">重新读取</Button>
          </div>
        ) : userDetails && user ? (
          <div className="mt-6 space-y-4">
            <Card style={cardStyle}>
              <CardContent className="space-y-4 pt-6">
                <div className="flex items-center gap-4">
                  <Avatar className="h-14 w-14">
                    <AvatarImage src={user.avatar_url || undefined} />
                    <AvatarFallback className="bg-[var(--color-primary-20)] text-lg text-[var(--color-primary)]">
                      {user.nickname?.[0] || user.email?.[0]?.toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  <div className="min-w-0 flex-1">
                    <h3 className="truncate text-lg font-semibold" style={strong}>{user.nickname || '未设置昵称'}</h3>
                    <p className="break-all text-sm" style={muted}>{adminUserContact(user)}</p>
                    <p className="mt-1 text-xs" style={muted}>
                      注册 {formatDay(user.created_at)} · 最后登录 {formatLastLogin(userDetails.profile)}
                      {user.last_ip ? ` · IP ${user.last_ip}` : ''}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" data-testid="admin-user-detail-manage">
                  <Manage label="账号状态" testId="admin-user-detail-status" value={user.status || 'active'} options={statusOptions}
                    onChange={(to) => handleStatusChange(user, to)} />
                  <Manage label="会员等级" testId="admin-user-detail-membership" value={user.membership_level || 'free'}
                    options={membershipOptions} onChange={(to) => handleMembershipChange(user, to)} />
                  <Manage label="角色" testId="admin-user-detail-role" value={user.role} options={roleOptions}
                    onChange={(to) => handleRoleChange(user, to)} />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg p-3" style={{ background: 'var(--bg-tertiary)' }}>
                  <p className="text-sm" style={muted}>
                    积分余额 <span className="ml-1 text-lg font-bold text-amber-400">{(user.credits || 0).toLocaleString()}</span>
                  </p>
                  <Button data-testid="admin-user-detail-credit" variant="outline" size="sm"
                    onClick={() => { setSelectedUser(user); setCreditDialogOpen(true); }}
                    className="border-[var(--border-primary)] text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]">
                    <Coins className="mr-1 h-3 w-3" />
                    加扣积分
                  </Button>
                </div>
                <p className="text-xs" style={muted}>改状态、会员、角色或积分都会先让你确认并填写原因，保存后立即生效。</p>
              </CardContent>
            </Card>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="admin-user-detail-usage">
              <Figure label="对话数" value={userDetails.stats.totalConversations.toLocaleString()} />
              <Figure label="消息数" value={userDetails.stats.totalMessages.toLocaleString()} />
              <Figure label="累计消耗积分" value={userDetails.stats.totalCreditsSpent.toLocaleString()} />
              <Figure label="工单数" value={userDetails.stats.totalTickets.toLocaleString()} />
            </div>

            <UserSubscriptionSection details={userDetails} />
            <UserOrdersSection details={userDetails} />
            <UserTransactionsSection details={userDetails} />
            <UserTicketsSection details={userDetails} />
            <UserActivitySection details={userDetails} />
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
