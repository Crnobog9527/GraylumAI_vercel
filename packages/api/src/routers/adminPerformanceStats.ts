/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { adminProcedure } from '../trpc';
import { z } from 'zod';
import { calculateTokenCacheHitRate } from '../services/performanceCostReport';
import { readAdminActivity, readUsageDays, sumDaysSince, usageDaysAsTokenRows } from '../services/adminActivity';
import { createAdminOperationError, logAdminEndpointMetric } from './adminShared';

// Part of the admin router (merged in ./admin.ts): the procedure paths stay `admin.<name>`.
export const adminPerformanceProcedures = {
  /**
   * Get performance statistics with AI performance metrics
   */
  getPerformanceStats: adminProcedure
    .input(z.object({
      timeRange: z.enum(['7d', '14d', '30d']).default('14d'),
    }))
    .query(async ({ ctx, input }) => {
      const startedAt = Date.now();
      const now = new Date();
      const daysMap = { '7d': 7, '14d': 14, '30d': 30 };
      const days = daysMap[input.timeRange];
      const rangeStart = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
      const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

      // Conversations, messages, finished calls and the cache hit rate come from the per-turn core (turn_admin_activity,
      // turn_admin_usage_days). Charts cover 30 days; calls and tokens cover the chosen range. Cost, tokens and per-model usage
      // are the AI cost page's job and are not repeated here.
      const readUntil = new Date(now.getTime() + 60_000);
      const [activity, usageDays] = await Promise.all([
        readAdminActivity(ctx.supabase, thirtyDaysAgo, readUntil, rangeStart),
        readUsageDays(ctx.supabase, rangeStart, readUntil, rangeStart),
      ]).catch((error: unknown) => { throw createAdminOperationError('读取性能统计', error); });
      const tokenRowsInRange = usageDaysAsTokenRows(usageDays);

      // The core answers per UTC day, so "today", "this week" and the range start at a day boundary.
      const conversationDays = activity.conversations.days;
      const messageDays = activity.messages.days;
      const conversationsSince = (since: Date) => sumDaysSince(conversationDays, since, row => row.count);
      const messagesSince = (since: Date) => sumDaysSince(messageDays, since, row => row.user + row.assistant);

      const conversationStats = {
        total: activity.conversations.total,
        today: conversationsSince(todayStart),
        thisWeek: conversationsSince(sevenDaysAgo),
        thisMonth: conversationsSince(thirtyDaysAgo),
        inRange: conversationsSince(rangeStart),
      };

      const messageStats = {
        total: activity.messages.user + activity.messages.assistant,
        userMessages: activity.messages.user,
        assistantMessages: activity.messages.assistant,
        today: messagesSince(todayStart),
        thisWeek: messagesSince(sevenDaysAgo),
        thisMonth: messagesSince(thirtyDaysAgo),
        inRange: messagesSince(rangeStart),
      };

      const dailyActivity: Record<string, { conversations: number; messages: number; requests: number }> = {};
      for (let i = 0; i < days; i++) {
        const date = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
        const dateKey = date.toISOString().split('T')[0];
        dailyActivity[dateKey] = { conversations: 0, messages: 0, requests: 0 };
      }

      for (const row of conversationDays) {
        if (dailyActivity[row.date]) dailyActivity[row.date].conversations += row.count;
      }

      for (const row of messageDays) {
        if (dailyActivity[row.date]) {
          dailyActivity[row.date].messages += row.user + row.assistant;
          dailyActivity[row.date].requests += row.assistant;
        }
      }

      const dailyChartData = Object.entries(dailyActivity)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, data]) => ({
          date,
          ...data,
        }));

      const rangeAssistantCount = dailyChartData.reduce(
        (sum, day) => sum + day.requests,
        0,
      );

      const averages = {
        messagesPerConversation: conversationStats.total > 0
          ? Math.round(messageStats.total / conversationStats.total)
          : 0,
        conversationsPerDay: Math.round(conversationStats.inRange / days),
        messagesPerDay: Math.round(messageStats.inRange / days),
        requestsPerDay: Math.round(rangeAssistantCount / days),
      };

      const totalRequests = activity.messages.assistant;
      const rangeRequests = rangeAssistantCount;

      // Finished model calls of the range: failed ones over all finished ones; duration from dispatch to record, over successes.
      const { finished, failed } = activity.calls;
      const errorRate = finished > 0 ? (failed / finished) * 100 : 0;
      const avgResponseTime = activity.calls.avgMs ?? 0;
      const p95ResponseTime = activity.calls.p95Ms ?? 0;

      // Health follows the error rate only. The duration is a whole model call (a streamed answer takes many seconds), so the
      // retired path's 1.5 s and 2 s limits would mark every day critical.
      let healthStatus: 'healthy' | 'warning' | 'critical' = 'healthy';
      if (errorRate > 2) healthStatus = 'critical';
      else if (errorRate > 1) healthStatus = 'warning';

      const aiPerformance = {
        totalRequests,
        rangeRequests,
        avgResponseTime: Math.round(avgResponseTime),
        p95ResponseTime: Math.round(p95ResponseTime),
        errorRate: parseFloat(errorRate.toFixed(2)),
        cacheHitRate: calculateTokenCacheHitRate(tokenRowsInRange),
        healthStatus,
      };

      const result = {
        timeRange: input.timeRange,
        conversations: conversationStats,
        messages: messageStats,
        dailyChart: dailyChartData,
        averages,
        aiPerformance,
      };

      logAdminEndpointMetric('admin.getPerformanceStats', startedAt, {
        queryCount: 2,
        countStrategy: 'database',
        timeRange: input.timeRange,
        conversationTotal: result.conversations.total,
        messageTotal: result.messages.total,
      });

      return result;
    }),
};
