'use client';

import { useState } from 'react';
import { trpc } from '@/trpc/client';
import {
  Activity, MessageSquare, MessagesSquare, Bot, RefreshCw, Calendar, TrendingUp, Users, Clock,
  Shield, AlertTriangle, CheckCircle, XCircle, HardDrive, ArrowUpRight, Server,
} from 'lucide-react';
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import AdminErrorState from '@/components/admin/AdminErrorState';

type TimeRange = '7d' | '14d' | '30d';
type HealthStatus = 'healthy' | 'warning' | 'critical';

const healthConfig: Record<HealthStatus, { label: string; color: string; bgColor: string; icon: React.ElementType }> = {
  healthy: { label: '健康', color: 'text-emerald-400', bgColor: 'bg-emerald-500/20', icon: CheckCircle },
  warning: { label: '警告', color: 'text-amber-400', bgColor: 'bg-amber-500/20', icon: AlertTriangle },
  critical: { label: '异常', color: 'text-red-400', bgColor: 'bg-red-500/20', icon: XCircle },
};

const formatNumber = (num: number) => {
  if (num >= 1000000) return `${(num / 1000000).toFixed(2)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}K`;
  return num.toString();
};

export default function AdminPerformancePage() {
  const [timeRange, setTimeRange] = useState<TimeRange>('14d');

  const { data, isLoading, error, refetch } = trpc.admin.getPerformanceStats.useQuery({
    timeRange,
  });

  if (error && !data) {
    return <AdminErrorState error={error} onRetry={() => refetch()} />;
  }

  const isInitialLoading = isLoading && !data;

  const conversations = data?.conversations ?? { total: 0, today: 0, thisWeek: 0, thisMonth: 0, inRange: 0 };
  const messages = data?.messages ?? {
    total: 0, userMessages: 0, assistantMessages: 0,
    today: 0, thisWeek: 0, thisMonth: 0, inRange: 0
  };
  const dailyChart = data?.dailyChart ?? [];
  const averages = data?.averages ?? { messagesPerConversation: 0, conversationsPerDay: 0, messagesPerDay: 0, requestsPerDay: 0 };
  const aiPerformance = data?.aiPerformance ?? {
    totalRequests: 0, rangeRequests: 0, avgResponseTime: 0, p95ResponseTime: 0,
    errorRate: 0, cacheHitRate: 0, healthStatus: 'healthy' as HealthStatus
  };

  const healthInfo = healthConfig[aiPerformance.healthStatus];
  const cacheHitRateText = aiPerformance.cacheHitRate === null ? '未知' : `${aiPerformance.cacheHitRate}%`;
  const HealthIcon = healthInfo.icon;

  return (
    <div className="p-8 overflow-auto" data-testid="admin-performance-page">
      {/* Page Header */}
      <div className="flex items-center justify-between mb-8">
        <div className="flex items-center gap-4">
          <div>
            <h1 className="text-3xl font-bold" style={{ color: 'var(--text-primary)' }}>
              AI 性能监控
            </h1>
            <p className="mt-1" style={{ color: 'var(--text-tertiary)' }}>
              对话量、AI 回复速度和调用错误率
            </p>
            <p className="mt-2 text-sm" style={{ color: 'var(--text-disabled)' }}>
              状态只看所选时间范围内的模型调用错误率：超过 2% 记为“异常”，超过 1% 记为“警告”。成本、Token 和各模型用量在「AI 成本监控」里看。
            </p>
          </div>
          {/* Health Status Badge */}
          <Badge className={`${healthInfo.bgColor} ${healthInfo.color} px-3 py-1 text-sm`}>
            <HealthIcon className="h-4 w-4 mr-1" />
            AI 服务 {healthInfo.label}
          </Badge>
        </div>
        <div className="flex items-center gap-3">
          {isInitialLoading ? (
            <Badge
              variant="secondary"
              className="border border-[var(--border-primary)] bg-[var(--bg-secondary)] text-[var(--text-tertiary)]"
            >
              正在加载性能数据...
            </Badge>
          ) : null}
          {/* Time Range Selector */}
          <Select value={timeRange} onValueChange={(v) => setTimeRange(v as TimeRange)}>
            <SelectTrigger className="w-[140px] bg-[var(--bg-secondary)] border-[var(--border-primary)] text-[var(--text-primary)]">
              <Calendar className="h-4 w-4 mr-2 text-[var(--text-tertiary)]" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent style={{ background: 'var(--bg-secondary)', border: '1px solid var(--border-primary)' }}>
              <SelectItem value="7d">近 7 天</SelectItem>
              <SelectItem value="14d">近 14 天</SelectItem>
              <SelectItem value="30d">近 30 天</SelectItem>
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            onClick={() => refetch()}
            className="border-[var(--border-primary)] text-[var(--text-secondary)] hover:bg-[var(--bg-tertiary)]"
          >
            <RefreshCw className="h-4 w-4 mr-2" />
            {isInitialLoading ? '加载中...' : '刷新数据'}
          </Button>
        </div>
      </div>

      <div className="space-y-6" data-testid="admin-performance-overview">
          {/* Performance Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
            <Card data-testid="admin-performance-overview-requests" style={{ background: 'var(--bg-secondary)', border: '1px solid var(--border-primary)' }}>
              <CardContent className="p-6">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm" style={{ color: 'var(--text-tertiary)' }}>AI 回复数（累计）</p>
                    <p className="text-2xl font-bold mt-1" style={{ color: 'var(--text-primary)' }}>
                      {formatNumber(aiPerformance.totalRequests)}
                    </p>
                    <p className="text-xs mt-1" style={{ color: 'var(--text-tertiary)' }}>
                      {timeRange === '7d' ? '本周' : timeRange === '14d' ? '近两周' : '本月'}: {formatNumber(aiPerformance.rangeRequests)}
                    </p>
                  </div>
                  <div className="p-3 rounded-xl bg-[var(--color-primary-20)]">
                    <Server className="h-6 w-6 text-[var(--color-primary)]" />
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card data-testid="admin-performance-overview-latency" style={{ background: 'var(--bg-secondary)', border: '1px solid var(--border-primary)' }}>
              <CardContent className="p-6">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm" style={{ color: 'var(--text-tertiary)' }}>平均响应时间</p>
                    <p className="text-2xl font-bold mt-1" style={{ color: 'var(--text-primary)' }}>
                      {aiPerformance.avgResponseTime}ms
                    </p>
                    <p className="text-xs mt-1" style={{ color: 'var(--text-tertiary)' }}>
                      P95: {aiPerformance.p95ResponseTime}ms
                    </p>
                  </div>
                  <div className="p-3 rounded-xl bg-blue-500/20">
                    <Clock className="h-6 w-6 text-blue-400" />
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card data-testid="admin-performance-overview-cache" style={{ background: 'var(--bg-secondary)', border: '1px solid var(--border-primary)' }}>
              <CardContent className="p-6">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm" style={{ color: 'var(--text-tertiary)' }}>缓存命中率</p>
                    <p className="text-2xl font-bold mt-1" style={{ color: 'var(--text-primary)' }}>
                      {cacheHitRateText}
                    </p>
                    {(aiPerformance.cacheHitRate ?? 0) > 0 && (
                      <div className="flex items-center gap-1 mt-1">
                        <ArrowUpRight className="h-3 w-3 text-emerald-400" />
                        <span className="text-xs text-emerald-400">节省成本</span>
                      </div>
                    )}
                  </div>
                  <div className="p-3 rounded-xl bg-emerald-500/20">
                    <HardDrive className="h-6 w-6 text-emerald-400" />
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card data-testid="admin-performance-overview-errors" style={{ background: 'var(--bg-secondary)', border: '1px solid var(--border-primary)' }}>
              <CardContent className="p-6">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm" style={{ color: 'var(--text-tertiary)' }}>错误率</p>
                    <p className="text-2xl font-bold mt-1" style={{ color: 'var(--text-primary)' }}>
                      {aiPerformance.errorRate}%
                    </p>
                    <div className="flex items-center gap-1 mt-1">
                      {aiPerformance.errorRate < 1 ? (
                        <>
                          <CheckCircle className="h-3 w-3 text-emerald-400" />
                          <span className="text-xs text-emerald-400">正常</span>
                        </>
                      ) : (
                        <>
                          <AlertTriangle className="h-3 w-3 text-amber-400" />
                          <span className="text-xs text-amber-400">需关注</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className={`p-3 rounded-xl ${aiPerformance.errorRate < 1 ? 'bg-emerald-500/20' : 'bg-amber-500/20'}`}>
                    <Shield className={`h-6 w-6 ${aiPerformance.errorRate < 1 ? 'text-emerald-400' : 'text-amber-400'}`} />
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Activity Stats */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Card style={{ background: 'var(--bg-secondary)', border: '1px solid var(--border-primary)' }}>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium flex items-center gap-2" style={{ color: 'var(--text-tertiary)' }}>
                  <MessagesSquare className="h-4 w-4" />
                  对话统计
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-3">
                  <div className="flex justify-between items-center">
                    <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>今日对话</span>
                    <Badge className="bg-blue-500/20 text-blue-400">{conversations.today}</Badge>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>本周对话</span>
                    <Badge className="bg-purple-500/20 text-purple-400">{conversations.thisWeek}</Badge>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>本月对话</span>
                    <Badge className="bg-amber-500/20 text-amber-400">{conversations.thisMonth}</Badge>
                  </div>
                  <div className="flex justify-between items-center pt-2 border-t border-[var(--border-primary)]">
                    <span className="text-sm font-medium" style={{ color: 'var(--text-secondary)' }}>日均对话</span>
                    <span className="text-lg font-bold" style={{ color: 'var(--color-primary)' }}>
                      {averages.conversationsPerDay}
                    </span>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card style={{ background: 'var(--bg-secondary)', border: '1px solid var(--border-primary)' }}>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium flex items-center gap-2" style={{ color: 'var(--text-tertiary)' }}>
                  <MessageSquare className="h-4 w-4" />
                  消息统计
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-3">
                  <div className="flex justify-between items-center">
                    <div className="flex items-center gap-2">
                      <Users className="h-4 w-4 text-emerald-400" />
                      <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>用户消息</span>
                    </div>
                    <span className="text-emerald-400">{formatNumber(messages.userMessages)}</span>
                  </div>
                  <div className="flex justify-between items-center">
                    <div className="flex items-center gap-2">
                      <Bot className="h-4 w-4 text-blue-400" />
                      <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>AI 回复</span>
                    </div>
                    <span className="text-blue-400">{formatNumber(messages.assistantMessages)}</span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>今日消息</span>
                    <Badge className="bg-[var(--color-primary-20)] text-[var(--color-primary)]">{messages.today}</Badge>
                  </div>
                  <div className="flex justify-between items-center pt-2 border-t border-[var(--border-primary)]">
                    <span className="text-sm font-medium" style={{ color: 'var(--text-secondary)' }}>日均消息</span>
                    <span className="text-lg font-bold" style={{ color: 'var(--color-primary)' }}>
                      {averages.messagesPerDay}
                    </span>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card style={{ background: 'var(--bg-secondary)', border: '1px solid var(--border-primary)' }}>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium flex items-center gap-2" style={{ color: 'var(--text-tertiary)' }}>
                  <Activity className="h-4 w-4" />
                  性能指标
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-3">
                  <div className="flex justify-between items-center">
                    <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>平均消息/对话</span>
                    <span style={{ color: 'var(--text-primary)' }}>{averages.messagesPerConversation}</span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>日均 AI 回复</span>
                    <span style={{ color: 'var(--text-primary)' }}>{averages.requestsPerDay}</span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>总对话数</span>
                    <span style={{ color: 'var(--text-primary)' }}>{formatNumber(conversations.total)}</span>
                  </div>
                  <div className="flex justify-between items-center pt-2 border-t border-[var(--border-primary)]">
                    <span className="text-sm font-medium" style={{ color: 'var(--text-secondary)' }}>总消息数</span>
                    <span className="text-lg font-bold" style={{ color: 'var(--color-primary)' }}>
                      {formatNumber(messages.total)}
                    </span>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Activity Chart */}
          <Card data-testid="admin-performance-activity-trend" style={{ background: 'var(--bg-secondary)', border: '1px solid var(--border-primary)' }}>
            <CardHeader>
              <CardTitle className="flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
                <TrendingUp className="h-5 w-5" />
                {timeRange === '7d' ? '近7天' : timeRange === '14d' ? '近14天' : '近30天'}活动趋势
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-2">
                <div className="flex items-center gap-4 text-xs mb-4" style={{ color: 'var(--text-tertiary)' }}>
                  <div className="flex items-center gap-1">
                    <div className="w-3 h-3 bg-blue-400 rounded"></div>
                    <span>用户消息</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <div className="w-3 h-3 bg-emerald-400 rounded"></div>
                    <span>AI 回复</span>
                  </div>
                </div>
                <div className="h-40 flex items-end gap-1">
                  {dailyChart.map((day) => {
                    const top = Math.max(...dailyChart.map(d => d.messages || 0)) || 1;
                    const height = (value: number) => ({ height: `${(value / top) * 100}%`, minHeight: value > 0 ? '2px' : '0' });
                    const replies = day.requests || 0;
                    return (
                      <div key={day.date} className="flex h-full flex-1 flex-col justify-end gap-0.5"
                        title={`${day.date}：${day.conversations} 个新对话，${(day.messages || 0) - replies} 条用户消息，${replies} 条 AI 回复`}>
                        <div className="rounded-t bg-blue-400" style={height((day.messages || 0) - replies)} />
                        <div className="rounded-b bg-emerald-400" style={height(replies)} />
                      </div>
                    );
                  })}
                </div>
                <div className="flex justify-between text-xs" style={{ color: 'var(--text-disabled)' }}>
                  <span>{dailyChart[0]?.date?.slice(5) || ''}</span>
                  <span>{dailyChart[dailyChart.length - 1]?.date?.slice(5) || ''}</span>
                </div>
              </div>
            </CardContent>
          </Card>
      </div>

        {/* Token Usage Tab */}

    </div>
  );
}
