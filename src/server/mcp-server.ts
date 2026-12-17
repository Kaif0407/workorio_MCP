import { McpServer } from '@modelcontextprotocol/server';
import { registerAllTools } from '../tools/index.js';
import type { ToolContext } from '../tools/types.js';

export function createWorkorioMcpServer(ctx: ToolContext): McpServer {
  const server = new McpServer({
    name: 'workorio-mcp',
    version: '1.0.0',
  });

  registerAllTools(server, ctx);

  return server;
}
