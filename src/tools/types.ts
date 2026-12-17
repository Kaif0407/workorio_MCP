import type { McpServer } from '@modelcontextprotocol/server';
import type { Logger } from 'pino';
import type { WorkorioApiClient } from '../services/workorio-api.js';

export interface ToolContext {
  workorioApi: WorkorioApiClient;
  logger: Logger;
}

export type WorkorioDomain = 'account' | 'leads' | 'employees' | 'attendance' | 'calling' | 'sales';

export interface PendingToolDefinition {
  name: string;
  domain: WorkorioDomain;
  description: string;
  status: 'pending_endpoint_verification';
  requiredInfo: string;
}

export type RegisterDomainTools = (server: McpServer, ctx: ToolContext) => void;
