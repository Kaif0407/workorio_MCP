import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { formatToolError } from '../../utils/errors.js';
import type { ToolContext } from '../types.js';

export const searchEmployeesInputSchema = z.object({
  search: z
    .string()
    .trim()
    .max(200)
    .optional()
    .describe('Search text matching employee name, email, phone, or employee code.'),
  status: z
    .enum(['active', 'inactive'])
    .optional()
    .describe('Optional employee status filter ("active" or "inactive").'),
  limit: z
    .coerce
    .number()
    .int()
    .positive()
    .max(100)
    .optional()
    .default(25)
    .describe('Maximum number of employee records to return in this response (max 100).'),
});

interface EmployeesResponse {
  success: boolean;
  stats: {
    total: number;
    active: number;
    inactive: number;
  };
  data: Array<Record<string, unknown>>;
}

export function registerSearchEmployeesTool(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'search_employees',
    {
      title: 'Search Workorio Employees',
      description:
        'Searches the Workorio employee directory by name, email, phone, or employee code and returns overall employee counts via GET /api/employees.',
      inputSchema: searchEmployeesInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ search, status, limit }) => {
      try {
        const res = await ctx.workorioApi.get<EmployeesResponse>('/employees', {
          params: { search, status },
        });

        const list = Array.isArray(res.data) ? res.data : [];
        const sanitized = list.slice(0, limit).map((emp) => {
          const { face_embeddings: _ignored, ...rest } = emp;
          return rest;
        });

        const payload = {
          stats: res.stats,
          returnedCount: sanitized.length,
          totalMatched: list.length,
          employees: sanitized,
        };

        return {
          content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        };
      } catch (error) {
        return formatToolError(error);
      }
    }
  );
}
