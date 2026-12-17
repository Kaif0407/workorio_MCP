import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { formatToolError } from '../../utils/errors.js';
import type { ToolContext } from '../types.js';

export const getCallingRemarksAndAttemptsInputSchema = z.object({
  calling_id: z.coerce
    .number()
    .int()
    .positive()
    .describe('ID of the Workorio calling contact record.'),
  campaign_id: z.coerce
    .number()
    .int()
    .positive()
    .optional()
    .describe('Optional campaign ID to scope remarks and call attempts.'),
  attempts_limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .default(20)
    .describe('Maximum call attempt audit records to fetch (max 50).'),
});

interface CallingRemarksResponse {
  lead: Record<string, unknown> | null;
  remarks: Array<Record<string, unknown>>;
}

interface CallingAttemptsResponse {
  success: boolean;
  data: {
    current_page: number;
    last_page: number;
    total: number;
    data: Array<Record<string, unknown>>;
  };
}

export function registerGetCallingRemarksAndAttemptsTool(
  server: McpServer,
  ctx: ToolContext
): void {
  server.registerTool(
    'get_calling_remarks_and_attempts',
    {
      title: 'Get Calling Contact Remarks & Call Attempts',
      description:
        'Retrieves a calling contact\'s profile, remark chronicle (GET /calling/{id}/remarks), and device-verified call attempt logs (GET /calling/attempts).',
      inputSchema: getCallingRemarksAndAttemptsInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ calling_id, campaign_id, attempts_limit }) => {
      try {
        const [remarksRes, attemptsRes] = await Promise.all([
          ctx.workorioApi.get<CallingRemarksResponse>(`/calling/${calling_id}/remarks`, {
            params: { campaign_id },
          }),
          ctx.workorioApi.get<CallingAttemptsResponse>('/calling/attempts', {
            params: {
              calling_id,
              calling_campaign_id: campaign_id,
              limit: attempts_limit,
            },
          }),
        ]);

        const payload = {
          contact: remarksRes.lead ?? null,
          remarks: remarksRes.remarks ?? [],
          callAttempts: {
            total: attemptsRes.data?.total ?? 0,
            items: attemptsRes.data?.data ?? [],
          },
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
