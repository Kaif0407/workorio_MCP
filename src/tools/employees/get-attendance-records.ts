import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { formatToolError } from '../../utils/errors.js';
import type { ToolContext } from '../types.js';

export const getAttendanceRecordsInputSchema = z.object({
  month: z.coerce.number().int().min(1).max(12).optional().describe('Month number (1-12). Must be paired with year or both omitted for current month.'),
  year: z.coerce.number().int().min(2020).max(2100).optional().describe('4-digit year (2020+).'),
  per_page: z.coerce.number().int().min(1).max(100).optional().default(31).describe('Records per page (max 100).'),
});

export function registerGetAttendanceRecordsTool(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'get_attendance_records',
    {
      title: 'Get My Attendance Records',
      description:
        'Retrieves day-by-day attendance records and monthly summary for the authenticated Workorio account via GET /api/attendance/history.',
      inputSchema: getAttendanceRecordsInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ month, year, per_page }) => {
      try {
        const res = await ctx.workorioApi.get<Record<string, unknown>>('/attendance/history', {
          params: {
            ...(month !== undefined && year !== undefined ? { month, year } : {}),
            per_page,
          },
        });

        return {
          content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
        };
      } catch (error) {
        return formatToolError(error);
      }
    }
  );
}
