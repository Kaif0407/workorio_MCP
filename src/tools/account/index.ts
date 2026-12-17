import type { McpServer } from '@modelcontextprotocol/server';
import type { PendingToolDefinition, ToolContext } from '../types.js';
import { registerAccountTools as registerMyAccountTool } from './get-my-account.js';

export const PENDING_ACCOUNT_TOOLS: readonly PendingToolDefinition[] = [];

export function registerAccountTools(server: McpServer, ctx: ToolContext): void {
  registerMyAccountTool(server, ctx);
}
