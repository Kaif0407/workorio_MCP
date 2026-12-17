import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { formatToolError } from '../../utils/errors.js';
import type { ToolContext } from '../types.js';

export const getMyAssignedLeadsInputSchema = z.object({
  direction: z
    .enum(['assigned_to_me', 'assigned_by_me'])
    .optional()
    .default('assigned_to_me')
    .describe('"assigned_to_me" returns leads currently assigned to you (/leads/my-leads); "assigned_by_me" returns leads you assigned to others (/leads/assigned-leads).'),
  status_id: z.coerce.number().int().positive().optional().describe('Optional sales status ID filter.'),
  filter_type: z
    .enum(['today_followups', 'under_process', 'today_completed', 'today_pending', 'today_new'])
    .optional()
    .describe('Optional Workorio followup/date bucket filter.'),
  search: z.string().trim().max(200).optional().describe('Optional text search filter.'),
  page: z.coerce.number().int().positive().optional().default(1),
  per_page: z.coerce.number().int().positive().max(50).optional().default(10),
  includeStats: z
    .boolean()
    .optional()
    .default(true)
    .describe('Whether to also include summary stats and status counts for your leads.'),
});

interface PaginatedLeads {
  current_page: number;
  last_page: number;
  per_page: number;
  total: number;
  data: Record<string, unknown>[];
}

export function registerGetMyAssignedLeadsTool(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'get_my_assigned_leads',
    {
      title: 'Get My Assigned Leads',
      description:
        'Retrieves leads assigned to (or delegated by) the authenticated Workorio account along with lead summary stats and status counts via GET /api/leads/my-leads, /leads/assigned-leads, /leads/stats, and /leads/status-counts.',
      inputSchema: getMyAssignedLeadsInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const endpoint =
          args.direction === 'assigned_by_me' ? '/leads/assigned-leads' : '/leads/my-leads';

        const leadsPromise = ctx.workorioApi.get<PaginatedLeads>(endpoint, {
          params: {
            status_id: args.status_id,
            filter_type: args.filter_type,
            search: args.search,
            page: args.page,
            per_page: args.per_page,
          },
        });

        const statsPath = args.direction === 'assigned_by_me' ? '/leads/assigned-stats' : '/leads/stats';
        const countsPath =
          args.direction === 'assigned_by_me'
            ? '/leads/assigned-status-counts'
            : '/leads/status-counts';

        const [leadsRes, statsRes, countsRes] = await Promise.all([
          leadsPromise,
          args.includeStats
            ? ctx.workorioApi.get<{ success: boolean; data: unknown }>(statsPath)
            : Promise.resolve(undefined),
          args.includeStats
            ? ctx.workorioApi.get<{ success: boolean; data: unknown }>(countsPath)
            : Promise.resolve(undefined),
        ]);

        const payload = {
          direction: args.direction,
          pagination: {
            currentPage: leadsRes.current_page,
            lastPage: leadsRes.last_page,
            perPage: leadsRes.per_page,
            total: leadsRes.total,
          },
          ...(statsRes ? { summaryStats: statsRes.data } : {}),
          ...(countsRes ? { statusCounts: countsRes.data } : {}),
          leads: leadsRes.data ?? [],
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
