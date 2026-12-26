import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { formatToolError } from '../../utils/errors.js';
import type { ToolContext } from '../types.js';

export const searchCallingRecordsInputSchema = z.object({
  scope: z
    .enum(['my', 'todays', 'converted', 'assigned', 'team', 'all'])
    .optional()
    .default('my')
    .describe(
      '"my" -> GET /calling/my-calls, "todays" -> GET /calling/todays-calls, "converted" -> GET /calling/converted-calls, "assigned" -> GET /calling/assigned-calls, "team" -> GET /calling/team-calls, "all" -> GET /calling/all.'
    ),
  search: z
    .string()
    .trim()
    .max(200)
    .optional()
    .describe('Search text matching contact name, company, email, or phone number.'),
  campaign_id: z.coerce
    .number()
    .int()
    .positive()
    .optional()
    .describe('Filter by calling campaign ID (supported on my, todays, and converted scopes).'),
  state_name: z.string().trim().max(100).optional().describe('Filter by exact state name.'),
  city_name: z.string().trim().max(100).optional().describe('Filter by exact city name.'),
  calling_type_id: z.coerce.number().int().positive().optional().describe('Filter by calling disposition type ID.'),
  page: z.coerce.number().int().positive().optional().default(1),
  per_page: z.coerce.number().int().positive().max(50).optional().default(10),
});

interface PaginatedCallingResponse {
  current_page: number;
  last_page: number;
  per_page: number;
  total: number;
  data: Array<Record<string, unknown>>;
}

const SCOPE_ENDPOINT: Record<'my' | 'todays' | 'converted' | 'assigned' | 'team' | 'all', string> = {
  my: '/calling/my-calls',
  todays: '/calling/todays-calls',
  converted: '/calling/converted-calls',
  assigned: '/calling/assigned-calls',
  team: '/calling/team-calls',
  all: '/calling/all',
};

export function registerSearchCallingRecordsTool(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'search_calling_records',
    {
      title: 'Search Workorio Telecalling Records',
      description:
        'Searches telecalling contacts across your locked calls (/calling/my-calls), today\'s follow-ups (/calling/todays-calls), converted calls (/calling/converted-calls), assigned calls (/calling/assigned-calls), team calls (/calling/team-calls), or master calling list (/calling/all).',
      inputSchema: searchCallingRecordsInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const endpoint = SCOPE_ENDPOINT[args.scope];
        const res = await ctx.workorioApi.get<PaginatedCallingResponse>(endpoint, {
          params: {
            search: args.search,
            ...(args.scope !== 'all' ? { campaign_id: args.campaign_id } : {}),
            state_name: args.state_name,
            city_name: args.city_name,
            calling_type_id: args.calling_type_id,
            page: args.page,
            per_page: args.per_page,
          },
        });

        const payload = {
          scope: args.scope,
          pagination: {
            currentPage: res.current_page,
            lastPage: res.last_page,
            perPage: res.per_page,
            total: res.total,
          },
          records: res.data ?? [],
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
