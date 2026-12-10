/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { ElementType } from 'react';
import {
  LayoutDashboard, Bot, Wand2, Package, Users, CreditCard, Settings, DollarSign, Megaphone, Headphones, Activity,
  Stethoscope, BarChart3, Receipt, RotateCcw, KeyRound, Mail, BadgeCheck, ShieldAlert, LineChart, TriangleAlert,
} from 'lucide-react';

export interface AdminMenuItem {
  name: string;
  icon: ElementType;
  href: string;
}

export interface AdminMenuGroup {
  /** Empty for the pinned block at the top, which has no heading. */
  title: string;
  items: AdminMenuItem[];
}

// Grouped by what the Owner comes here to do. The first block is pinned: the pages used most often.
export const adminMenuGroups: AdminMenuGroup[] = [
  {
    title: '',
    items: [
      { name: '仪表盘', icon: LayoutDashboard, href: '/admin' },
      { name: '用户管理', icon: Users, href: '/admin/users' },
      { name: '功能模块', icon: Wand2, href: '/admin/prompts' },
    ],
  },
  {
    title: '用户与支持',
    items: [
      { name: '工单管理', icon: Headphones, href: '/admin/tickets' },
      { name: '创始会员', icon: BadgeCheck, href: '/admin/founders' },
    ],
  },
  {
    title: '订单与退款',
    items: [
      { name: '支付订单', icon: Receipt, href: '/admin/orders' },
      { name: '交易记录', icon: CreditCard, href: '/admin/transactions' },
      { name: '月付退款', icon: RotateCcw, href: '/admin/refunds' },
      { name: '付款争议', icon: ShieldAlert, href: '/admin/refunds#payment-disputes' },
      { name: '付款提醒邮件', icon: Mail, href: '/admin/payment-notices' },
      { name: '财务统计', icon: DollarSign, href: '/admin/finance' },
    ],
  },
  {
    title: '模型与定价',
    items: [
      { name: 'AI 模型', icon: Bot, href: '/admin/models' },
      { name: 'AI 成本监控', icon: BarChart3, href: '/admin/costs' },
      { name: '积分包', icon: Package, href: '/admin/packages' },
    ],
  },
  {
    title: '内容',
    items: [
      { name: '公告管理', icon: Megaphone, href: '/admin/announcements' },
      { name: '数据复盘', icon: LineChart, href: '/admin/publish-monitor' },
      { name: '外部待处理', icon: TriangleAlert, href: '/admin/publish-monitor/cleanup' },
    ],
  },
  {
    title: '系统',
    items: [
      { name: '系统设置', icon: Settings, href: '/admin/settings' },
      { name: '第三方密钥', icon: KeyRound, href: '/admin/secrets' },
      { name: '性能监控', icon: Activity, href: '/admin/performance' },
      { name: '系统诊断', icon: Stethoscope, href: '/admin/diagnostics' },
    ],
  },
];

export const adminMenuItems: AdminMenuItem[] = adminMenuGroups.flatMap(group => group.items);

function matches(pathname: string, href: string) {
  if (href.includes('#')) return false; // in-page anchors never own a page
  if (href === '/admin') return pathname === '/admin';
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** The entry that owns this path: the longest matching one, so a sub-page is not claimed by its parent. */
export function getAdminPageMeta(pathname: string | null): AdminMenuItem {
  const owner = adminMenuItems
    .filter(item => pathname !== null && matches(pathname, item.href))
    .sort((a, b) => b.href.length - a.href.length)[0];
  return owner ?? adminMenuItems[0];
}
