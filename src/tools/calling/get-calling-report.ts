import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { formatToolError } from '../../utils/errors.js';
import type { ToolContext } from '../types.js';

const isoDateString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected date in YYYY-MM-DD format');

export const getCallingReportInputSchema = z.object({
  summary_only: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      'When true, calls GET /calling/report/summary (summary, agent matrix, daily trend without paginated attempt logs). When false (default), calls GET /calling/report with paginated attempt logs.'
    ),
  date_from: isoDateString.optional().describe('Start date filter (YYYY-MM-DD).'),
  date_to: isoDateString.optional().describe('End date filter (YYYY-MM-DD).'),
  user_id: z.coerce.number().int().positive().optional().describe('Filter by agent/user ID.'),
  calling_campaign_id: z.coerce
    .number()
    .int()
    .positive()
    .optional()
    .describe('Filter by calling campaign ID.'),
  connection: z
    .enum(['all', 'connected', 'not_connected'])
    .optional()
    .describe('Filter by call connection outcome (used when summary_only is false).'),
  status: z
    .string()
    .trim()
    .max(30)
    .optional()
    .describe('Filter by call attempt status (used when summary_only is false).'),
  search: z
    .string()
    .trim()
    .max(100)
    .optional()
    .describe('Search text for attempt logs (used when summary_only is false).'),
  page: z.coerce
    .number()
    .int()
    .positive()
    .optional()
    .default(1)
    .describe('Page number for attempt logs (used when summary_only is false).'),
  per_page: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .default(25)
    .describe('Attempt log rows per page, max 100 (used when summary_only is false).'),
});

interface CallingReportResponse {
  success: boolean;
  data: Record<string, unknown>;
}

export function registerGetCallingReportTool(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'get_calling_report',
    {
      title: 'Get Telecalling Report & Analytics',
      description:
        'Retrieves the Tele Calling Report (summary metrics, agent-wise matrix, daily trend, and optionally paginated call attempt logs) via GET /calling/report or GET /calling/report/summary.',
      inputSchema: getCallingReportInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const endpoint = args.summary_only ? '/calling/report/summary' : '/calling/report';
        const params = args.summary_only
          ? {
              date_from: args.date_from,
              date_to: args.date_to,
              user_id: args.user_id,
              calling_campaign_id: args.calling_campaign_id,
            }
          : {
              date_from: args.date_from,
              date_to: args.date_to,
              user_id: args.user_id,
              calling_campaign_id: args.calling_campaign_id,
              connection: args.connection,
              status: args.status,
              search: args.search,
              page: args.page,
              per_page: args.per_page,
            };

        const res = await ctx.workorioApi.get<CallingReportResponse>(endpoint, { params });

        const payload = {
          mode: args.summary_only ? 'summary' : 'full',
          ...(res.data ?? {}),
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
