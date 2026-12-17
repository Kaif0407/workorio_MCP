import type { McpServer } from '@modelcontextprotocol/server';
import type { PendingToolDefinition, ToolContext } from '../types.js';
import { registerGetLeadDetailsTool } from './get-lead-details.js';
import { registerGetMyAssignedLeadsTool } from './get-my-assigned-leads.js';
import { registerSearchLeadsTool } from './search-leads.js';

export const PENDING_LEAD_TOOLS: readonly PendingToolDefinition[] = [];

export function registerLeadTools(server: McpServer, ctx: ToolContext): void {
  registerSearchLeadsTool(server, ctx);
  registerGetLeadDetailsTool(server, ctx);
  registerGetMyAssignedLeadsTool(server, ctx);
}
