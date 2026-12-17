import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { PendingToolDefinition, ToolContext } from '../types.js';

export const connectorStatusInputSchema = z.object({
  includePendingTools: z
    .boolean()
    .optional()
    .default(true)
    .describe('Whether to include the list of Workorio domain tools waiting for API endpoint verification.'),
});

export function registerSystemTools(
  server: McpServer,
  ctx: ToolContext,
  pendingTools: readonly PendingToolDefinition[]
): void {
  server.registerTool(
    'get_connector_status',
    {
      title: 'Workorio Connector Status',
      description:
        'Returns the live configuration and readiness status of the Workorio MCP server, including whether Workorio API credentials are configured and which domain tools are pending endpoint verification.',
      inputSchema: connectorStatusInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ includePendingTools }) => {
      const apiStatus = ctx.workorioApi.getStatus();
      const payload = {
        service: 'workorio-mcp',
        readOnlyMode: true,
        workorioApi: apiStatus,
        pendingToolsCount: pendingTools.length,
        ...(includePendingTools
          ? {
              pendingTools: pendingTools.map((tool) => ({
                name: tool.name,
                domain: tool.domain,
                status: tool.status,
                requiredInfo: tool.requiredInfo,
              })),
            }
          : {}),
      };

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(payload, null, 2),
          },
        ],
      };
    }
  );
}
