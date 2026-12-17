import type { McpServer } from '@modelcontextprotocol/server';
import type { PendingToolDefinition, ToolContext } from '../types.js';

export const PENDING_SALES_TOOLS: readonly PendingToolDefinition[] = [
  {
    name: 'get_sales_summary',
    domain: 'sales',
    description: 'Retrieve sales summary metrics from Workorio.',
    status: 'pending_endpoint_verification',
    requiredInfo: 'Verified sales summary endpoint, filters, and response schema.',
  },
  {
    name: 'search_sales_records',
    domain: 'sales',
    description: 'Search sales records in Workorio.',
    status: 'pending_endpoint_verification',
    requiredInfo: 'Verified sales search endpoint, filters, and response schema.',
  },
];

export function registerSalesTools(_server: McpServer, _ctx: ToolContext): void {
  // Intentionally pending: real endpoints & response schemas must be verified before registering.
}
