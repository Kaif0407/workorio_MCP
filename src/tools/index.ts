import type { McpServer } from '@modelcontextprotocol/server';
import { PENDING_ACCOUNT_TOOLS, registerAccountTools } from './account/index.js';
import { PENDING_CALLING_TOOLS, registerCallingTools } from './calling/index.js';
import { PENDING_EMPLOYEE_TOOLS, registerEmployeeTools } from './employees/index.js';
import { PENDING_LEAD_TOOLS, registerLeadTools } from './leads/index.js';
import { PENDING_SALES_TOOLS, registerSalesTools } from './sales/index.js';
import { registerSystemTools } from './system/get-connector-status.js';
import type { PendingToolDefinition, ToolContext } from './types.js';

export const PENDING_WORKORIO_TOOLS: readonly PendingToolDefinition[] = [
  ...PENDING_ACCOUNT_TOOLS,
  ...PENDING_LEAD_TOOLS,
  ...PENDING_EMPLOYEE_TOOLS,
  ...PENDING_CALLING_TOOLS,
  ...PENDING_SALES_TOOLS,
];

export function registerAllTools(server: McpServer, ctx: ToolContext): void {
  registerSystemTools(server, ctx, PENDING_WORKORIO_TOOLS);
  registerAccountTools(server, ctx);
  registerLeadTools(server, ctx);
  registerEmployeeTools(server, ctx);
  registerCallingTools(server, ctx);
  registerSalesTools(server, ctx);
}
