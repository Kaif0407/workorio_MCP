import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { formatToolError } from '../../utils/errors.js';
import type { ToolContext } from '../types.js';

const isoDateString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected date in YYYY-MM-DD format');

export const searchLeadsInputSchema = z.object({
  scope: z
    .enum(['my', 'all', 'team', 'followup'])
    .optional()
    .default('my')
    .describe('Search your own leads ("my" -> GET /leads/my-leads), all CRM leads ("all" -> GET /leads/all-leads), team leads ("team" -> GET /leads/team-leads), or followup leads ("followup" -> GET /leads/followup-leads).'),
  search: z
    .string()
    .trim()
    .max(200)
    .optional()
    .describe('Search text matching lead name, contact person, phone number, email, address, or prospectus name.'),
  status_id: z.coerce.number().int().positive().optional().describe('Filter by sales status ID.'),
  filter_type: z
    .enum(['today_followups', 'under_process', 'today_completed', 'today_pending', 'today_new'])
    .optional()
    .describe('Predefined Workorio CRM date/followup filter.'),
  state_id: z.coerce.number().int().positive().optional().describe('Filter by state ID.'),
  city_id: z.coerce.number().int().positive().optional().describe('Filter by city ID.'),
  business_type_id: z.coerce.number().int().positive().optional().describe('Filter by business type ID.'),
  lead_source_id: z.coerce.number().int().positive().optional().describe('Filter by lead source ID.'),
  products_id: z.coerce.number().int().positive().optional().describe('Filter by product/service ID.'),
  date_from: isoDateString.optional().describe('Start date filter (YYYY-MM-DD).'),
  date_to: isoDateString.optional().describe('End date filter (YYYY-MM-DD).'),
  page: z.coerce.number().int().positive().optional().default(1).describe('Page number (1-indexed).'),
  per_page: z.coerce.number().int().positive().max(50).optional().default(10).describe('Results per page (max 50).'),
});

interface LaravelPaginatedResponse<T> {
  current_page: number;
  last_page: number;
  per_page: number;
  total: number;
  data: T[];
}

const LEAD_SCOPE_ENDPOINT: Record<'my' | 'all' | 'team' | 'followup', string> = {
  my: '/leads/my-leads',
  all: '/leads/all-leads',
  team: '/leads/team-leads',
  followup: '/leads/followup-leads',
};

export function registerSearchLeadsTool(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'search_leads',
    {
      title: 'Search Workorio Leads',
      description:
        'Searches CRM leads in Workorio by name, phone number, email, status, product, source, or date filters via GET /api/leads/my-leads, /leads/all-leads, /leads/team-leads, or /leads/followup-leads.',
      inputSchema: searchLeadsInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const endpoint = LEAD_SCOPE_ENDPOINT[args.scope];
        const res = await ctx.workorioApi.get<LaravelPaginatedResponse<Record<string, unknown>>>(
          endpoint,
          {
            params: {
              search: args.search,
              status_id: args.status_id,
              filter_type: args.filter_type,
              state_id: args.state_id,
              city_id: args.city_id,
              business_type_id: args.business_type_id,
              lead_source_id: args.lead_source_id,
              products_id: args.products_id,
              date_from: args.date_from,
              date_to: args.date_to,
              page: args.page,
              per_page: args.per_page,
            },
          }
        );

        const payload = {
          scope: args.scope,
          pagination: {
            currentPage: res.current_page,
            lastPage: res.last_page,
            perPage: res.per_page,
            total: res.total,
          },
          leads: res.data ?? [],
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
