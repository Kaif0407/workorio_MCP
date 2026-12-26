import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { formatToolError } from '../../utils/errors.js';
import type { ToolContext } from '../types.js';

export const getCallingSummaryInputSchema = z.object({
  recentAttemptsLimit: z.coerce
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .default(10)
    .describe('Number of recent device-verified call attempts to include (max 50).'),
});

interface PaginatorTotals {
  total: number;
  data: Array<Record<string, unknown>>;
}

interface CampaignFiltersResponse {
  campaigns: Array<{ id: number; name: string }>;
  lists: Array<{ id: number; name: string }>;
}

interface CallAttemptsResponse {
  success: boolean;
  data: PaginatorTotals;
}

export function registerGetCallingSummaryTool(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'get_calling_summary',
    {
      title: 'Get Telecalling Activity Summary',
      description:
        'Summarizes your personal telecalling workload and recent verified call attempts using GET /calling/my-calls, /calling/todays-calls, /calling/converted-calls, /calling/campaign-filters, and /calling/attempts. For date-range, monthly, or team/agent-wise telecalling reports, use get_calling_report instead.',
      inputSchema: getCallingSummaryInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ recentAttemptsLimit }) => {
      try {
        const [myCalls, todaysCalls, convertedCalls, campaignFilters, attemptsRes] =
          await Promise.all([
            ctx.workorioApi.get<PaginatorTotals>('/calling/my-calls', { params: { per_page: 1 } }),
            ctx.workorioApi.get<PaginatorTotals>('/calling/todays-calls', { params: { per_page: 1 } }),
            ctx.workorioApi.get<PaginatorTotals>('/calling/converted-calls', { params: { per_page: 1 } }),
            ctx.workorioApi.get<CampaignFiltersResponse>('/calling/campaign-filters'),
            ctx.workorioApi.get<CallAttemptsResponse>('/calling/attempts', {
              params: { limit: recentAttemptsLimit },
            }),
          ]);

        const payload = {
          counts: {
            myLockedCalls: myCalls.total ?? 0,
            todaysFollowupCalls: todaysCalls.total ?? 0,
            convertedCalls: convertedCalls.total ?? 0,
            totalCampaigns: Array.isArray(campaignFilters.campaigns)
              ? campaignFilters.campaigns.length
              : 0,
            totalCallingLists: Array.isArray(campaignFilters.lists)
              ? campaignFilters.lists.length
              : 0,
            totalCallAttemptsVisible: attemptsRes.data?.total ?? 0,
          },
          campaigns: campaignFilters.campaigns ?? [],
          recentCallAttempts: attemptsRes.data?.data ?? [],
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
