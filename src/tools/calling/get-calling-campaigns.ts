import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { formatToolError } from '../../utils/errors.js';
import type { ToolContext } from '../types.js';

export const getCallingCampaignsInputSchema = z.object({
  campaign_id: z.coerce
    .number()
    .int()
    .positive()
    .optional()
    .describe('Optional campaign ID. When provided, also fetches paginated contacts in that campaign via GET /calling/master.'),
  list_id: z.coerce
    .number()
    .int()
    .positive()
    .optional()
    .describe('Optional calling list ID to filter contacts via GET /calling/master.'),
  page: z.coerce.number().int().positive().optional().default(1),
  per_page: z.coerce.number().int().positive().max(50).optional().default(10),
});

interface CampaignFiltersResponse {
  campaigns: Array<{ id: number; name: string }>;
  lists: Array<{ id: number; name: string }>;
  states: string[];
  cities: string[];
}

interface MasterPoolResponse {
  current_page: number;
  last_page: number;
  per_page: number;
  total: number;
  data: Array<Record<string, unknown>>;
}

export function registerGetCallingCampaignsTool(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'get_calling_campaigns',
    {
      title: 'Get Telecalling Campaigns & Lists',
      description:
        'Lists available telecalling campaigns and uploaded calling lists via GET /calling/campaign-filters, and optionally fetches contacts in a campaign/list via GET /calling/master.',
      inputSchema: getCallingCampaignsInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ campaign_id, list_id, page, per_page }) => {
      try {
        const filters = await ctx.workorioApi.get<CampaignFiltersResponse>('/calling/campaign-filters');

        let contactsPage: MasterPoolResponse | undefined;
        if (campaign_id !== undefined || list_id !== undefined) {
          contactsPage = await ctx.workorioApi.get<MasterPoolResponse>('/calling/master', {
            params: { campaign_id, list_id, page, per_page },
          });
        }

        const payload = {
          campaigns: filters.campaigns ?? [],
          lists: filters.lists ?? [],
          ...(contactsPage
            ? {
                campaignContacts: {
                  pagination: {
                    currentPage: contactsPage.current_page,
                    lastPage: contactsPage.last_page,
                    perPage: contactsPage.per_page,
                    total: contactsPage.total,
                  },
                  data: contactsPage.data ?? [],
                },
              }
            : {}),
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
