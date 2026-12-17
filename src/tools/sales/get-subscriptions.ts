import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { formatToolError } from '../../utils/errors.js';
import type { ToolContext } from '../types.js';

export const getSubscriptionsInputSchema = z.object({
  search: z.string().trim().max(200).optional().describe('Search customer name, email, phone, or company.'),
  status: z.string().trim().max(100).optional().describe('Filter by subscription status.'),
  product_id: z.coerce.number().int().positive().optional().describe('Filter by product ID.'),
  is_active: z.boolean().optional().describe('Filter by active state.'),
  view_group: z.boolean().optional().default(false).describe('Group by customer instead of individual subscriptions.'),
  page: z.coerce.number().int().positive().optional().default(1),
  per_page: z.coerce.number().int().positive().max(50).optional().default(15),
});

interface PaginatedResponse {
  current_page: number;
  last_page: number;
  per_page: number;
  total: number;
  data: Array<Record<string, unknown>>;
}

export function registerGetSubscriptionsTool(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'get_subscriptions',
    {
      title: 'Get Workorio Subscriptions',
      description:
        'Lists recurring subscriptions owned by the authenticated Workorio account via GET /api/subscriptions.',
      inputSchema: getSubscriptionsInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const res = await ctx.workorioApi.get<PaginatedResponse>('/subscriptions', {
          params: {
            search: args.search,
            status: args.status,
            product_id: args.product_id,
            is_active: args.is_active,
            view_group: args.view_group ? 1 : undefined,
            page: args.page,
            per_page: args.per_page,
          },
        });

        const payload = {
          pagination: {
            currentPage: res.current_page,
            lastPage: res.last_page,
            perPage: res.per_page,
            total: res.total,
          },
          subscriptions: res.data ?? [],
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
