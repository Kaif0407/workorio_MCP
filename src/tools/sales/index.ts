import type { McpServer } from '@modelcontextprotocol/server';
import type { PendingToolDefinition, ToolContext } from '../types.js';
import { registerGetSalesSummaryTool } from './get-sales-summary.js';
import { registerGetSubscriptionsTool } from './get-subscriptions.js';
import { registerSearchProspectsTool } from './search-prospects.js';

export const PENDING_SALES_TOOLS: readonly PendingToolDefinition[] = [];

export function registerSalesTools(server: McpServer, ctx: ToolContext): void {
  registerGetSalesSummaryTool(server, ctx);
  registerGetSubscriptionsTool(server, ctx);
  registerSearchProspectsTool(server, ctx);
}
