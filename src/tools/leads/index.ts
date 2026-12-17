import type { McpServer } from '@modelcontextprotocol/server';
import type { PendingToolDefinition, ToolContext } from '../types.js';

export const PENDING_LEAD_TOOLS: readonly PendingToolDefinition[] = [
  {
    name: 'search_leads',
    domain: 'leads',
    description: 'Search CRM leads by name, phone number, or verified filter parameters.',
    status: 'pending_endpoint_verification',
    requiredInfo: 'Verified lead search endpoint, query parameter names, pagination, and response schema.',
  },
  {
    name: 'get_lead_details',
    domain: 'leads',
    description: 'Retrieve detailed information and remarks for a specific lead.',
    status: 'pending_endpoint_verification',
    requiredInfo: 'Verified lead detail endpoint, ID format, and response schema.',
  },
  {
    name: 'get_my_assigned_leads',
    domain: 'leads',
    description: 'List leads assigned to the authenticated Workorio account.',
    status: 'pending_endpoint_verification',
    requiredInfo: 'Verified assigned-leads endpoint, filters, and response schema.',
  },
];

export function registerLeadTools(_server: McpServer, _ctx: ToolContext): void {
  // Intentionally pending: real endpoints & response schemas must be verified before registering.
}
