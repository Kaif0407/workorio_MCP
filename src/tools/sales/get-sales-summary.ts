import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { formatToolError } from '../../utils/errors.js';
import type { ToolContext } from '../types.js';

export const getSalesSummaryInputSchema = z.object({
  scope: z
    .enum(['my', 'all'])
    .optional()
    .default('my')
    .describe('"my" summarizes your own CRM sales leads (/leads/stats, /leads/status-counts) plus subscriptions (/subscriptions/stats); "all" uses /leads/all-stats and /leads/all-status-counts.'),
});

export function registerGetSalesSummaryTool(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'get_sales_summary',
    {
      title: 'Get Sales & Subscription Summary',
      description:
        'Retrieves CRM sales pipeline statistics, lead status breakdown, and subscription renewal metrics via GET /leads/stats (or /leads/all-stats), /leads/status-counts (or /leads/all-status-counts), and /subscriptions/stats.',
      inputSchema: getSalesSummaryInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ scope }) => {
      try {
        const statsPath = scope === 'all' ? '/leads/all-stats' : '/leads/stats';
        const countsPath = scope === 'all' ? '/leads/all-status-counts' : '/leads/status-counts';

        const [leadStats, leadStatusCounts, subscriptionStats] = await Promise.all([
          ctx.workorioApi.get<{ success: boolean; data: unknown }>(statsPath),
          ctx.workorioApi.get<{ success: boolean; data: unknown }>(countsPath),
          ctx.workorioApi.get<{ success: boolean; stats: unknown }>('/subscriptions/stats'),
        ]);

        const payload = {
          scope,
          salesPipelineStats: leadStats.data,
          salesStatusCounts: leadStatusCounts.data,
          subscriptionStats: subscriptionStats.stats,
        };

        return {
          content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        };
      } catch (error) {
        return formatToolError(error);
      }
    }
  );
}
