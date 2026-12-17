import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { formatToolError } from '../../utils/errors.js';
import type { ToolContext } from '../types.js';

export const getLeadDetailsInputSchema = z.object({
  lead_id: z.coerce
    .number()
    .int()
    .positive()
    .describe('Numeric ID of the Workorio lead (sales record) to retrieve.'),
});

interface LeadShowResponse {
  success: boolean;
  data: Record<string, unknown>;
}

export function registerGetLeadDetailsTool(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'get_lead_details',
    {
      title: 'Get Workorio Lead Details',
      description:
        'Retrieves full CRM details, product/service, source, status, prospectus, and remark history for a specific lead via GET /api/leads/{id}.',
      inputSchema: getLeadDetailsInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ lead_id }) => {
      try {
        const res = await ctx.workorioApi.get<LeadShowResponse>(`/leads/${lead_id}`);
        return {
          content: [{ type: 'text', text: JSON.stringify(res.data, null, 2) }],
        };
      } catch (error) {
        return formatToolError(error);
      }
    }
  );
}
