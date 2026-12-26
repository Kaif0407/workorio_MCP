import type { McpServer } from '@modelcontextprotocol/server';
import type { PendingToolDefinition, ToolContext } from '../types.js';
import { registerGetCallingCampaignsTool } from './get-calling-campaigns.js';
import { registerGetCallingRemarksAndAttemptsTool } from './get-calling-remarks-and-attempts.js';
import { registerGetCallingReportTool } from './get-calling-report.js';
import { registerGetCallingSummaryTool } from './get-calling-summary.js';
import { registerSearchCallingRecordsTool } from './search-calling-records.js';

export const PENDING_CALLING_TOOLS: readonly PendingToolDefinition[] = [
  {
    name: 'get_calling_performance',
    domain: 'calling',
    description: 'Retrieve team/agent calling performance analytics.',
    status: 'pending_endpoint_verification',
    requiredInfo: 'No dedicated calling performance/analytics REST endpoint exists in api.php.',
  },
];

export function registerCallingTools(server: McpServer, ctx: ToolContext): void {
  registerSearchCallingRecordsTool(server, ctx);
  registerGetCallingSummaryTool(server, ctx);
  registerGetCallingReportTool(server, ctx);
  registerGetCallingCampaignsTool(server, ctx);
  registerGetCallingRemarksAndAttemptsTool(server, ctx);
}
