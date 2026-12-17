import type { McpServer } from '@modelcontextprotocol/server';
import type { PendingToolDefinition, ToolContext } from '../types.js';

export const PENDING_ACCOUNT_TOOLS: readonly PendingToolDefinition[] = [
  {
    name: 'get_my_account',
    domain: 'account',
    description: 'Retrieve authenticated Workorio user account details and permissions.',
    status: 'pending_endpoint_verification',
    requiredInfo: 'Verified account/profile endpoint path, auth headers, and response schema.',
  },
];

export function registerAccountTools(_server: McpServer, _ctx: ToolContext): void {
  // Intentionally pending: real endpoint & response schema must be verified before registering.
}
