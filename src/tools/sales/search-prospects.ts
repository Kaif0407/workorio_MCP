import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { formatToolError } from '../../utils/errors.js';
import type { ToolContext } from '../types.js';

export const searchProspectsInputSchema = z.object({
  search: z
    .string()
    .trim()
    .max(200)
    .optional()
    .describe('Search text matching prospect name, contact person, phone, or email.'),
  page: z.coerce.number().int().positive().optional().default(1),
  per_page: z.coerce.number().int().positive().max(50).optional().default(20),
});

interface PaginatedProspects {
  current_page: number;
  last_page: number;
  per_page: number;
  total: number;
  data: Array<Record<string, unknown>>;
}

export function registerSearchProspectsTool(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'search_prospects',
    {
      title: 'Search Workorio Prospects',
      description: 'Searches CRM prospect/company profiles via GET /api/prospects.',
      inputSchema: searchProspectsInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ search, page, per_page }) => {
      try {
        const res = await ctx.workorioApi.get<PaginatedProspects>('/prospects', {
          params: { search, page, per_page },
        });

        const payload = {
          pagination: {
            currentPage: res.current_page,
            lastPage: res.last_page,
            perPage: res.per_page,
            total: res.total,
          },
          prospects: res.data ?? [],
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
