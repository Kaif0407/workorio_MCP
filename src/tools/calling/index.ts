import type { McpServer } from '@modelcontextprotocol/server';
import type { PendingToolDefinition, ToolContext } from '../types.js';

export const PENDING_CALLING_TOOLS: readonly PendingToolDefinition[] = [
  {
    name: 'get_calling_summary',
    domain: 'calling',
    description: 'Summarize telecalling activity for today or a specified date range.',
    status: 'pending_endpoint_verification',
    requiredInfo: 'Verified calling summary/todays-calls endpoint, filters, and response schema.',
  },
  {
    name: 'get_campaign_details',
    domain: 'calling',
    description: 'Retrieve details for a Workorio calling campaign.',
    status: 'pending_endpoint_verification',
    requiredInfo: 'Verified campaign endpoint, parameters, and response schema.',
  },
  {
    name: 'search_calling_records',
    domain: 'calling',
    description: 'Search telecalling contact records and remarks.',
    status: 'pending_endpoint_verification',
    requiredInfo: 'Verified calling records search endpoint, filters, and response schema.',
  },
  {
    name: 'get_calling_performance',
    domain: 'calling',
    description: 'Retrieve calling performance and attempt metrics.',
    status: 'pending_endpoint_verification',
    requiredInfo: 'Verified calling performance/attempts endpoint and response schema.',
  },
];

export function registerCallingTools(_server: McpServer, _ctx: ToolContext): void {
  // Intentionally pending: real endpoints & response schemas must be verified before registering.
}
