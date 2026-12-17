import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { formatToolError } from '../../utils/errors.js';
import type { ToolContext } from '../types.js';

export const getAttendanceSummaryInputSchema = z.object({
  scope: z
    .enum(['my', 'organization_daily', 'organization_monthly'])
    .optional()
    .default('my')
    .describe(
      '"my" fetches your own today status + monthly summary (/attendance/today-status & /attendance/history); "organization_daily" fetches date-wise team summary (/attendance/report/date-wise); "organization_monthly" fetches monthly matrix summary (/attendance/report/monthly).'
    ),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
    .optional()
    .describe('Target date (YYYY-MM-DD) for organization_daily scope. Defaults to today.'),
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/, 'Expected YYYY-MM')
    .optional()
    .describe('Target month (YYYY-MM) for my or organization_monthly scope. Defaults to current month.'),
  branch_id: z.coerce.number().int().positive().optional().describe('Optional branch ID for organization scopes.'),
  department_id: z.coerce.number().int().positive().optional().describe('Optional department ID for organization scopes.'),
  status: z.string().trim().max(50).optional().describe('Optional employee status filter for organization scopes.'),
});

export function registerGetAttendanceSummaryTool(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'get_attendance_summary',
    {
      title: 'Get Attendance Summary',
      description:
        'Retrieves attendance summary metrics: either your own live today status and monthly summary (GET /api/attendance/today-status, /api/attendance/history) or organization daily/monthly attendance summaries (GET /api/attendance/report/date-wise, /api/attendance/report/monthly).',
      inputSchema: getAttendanceSummaryInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const now = new Date();
        const defaultMonth = now.toISOString().slice(0, 7);
        const defaultDate = now.toISOString().slice(0, 10);

        if (args.scope === 'organization_daily') {
          const targetDate = args.date ?? defaultDate;
          const res = await ctx.workorioApi.get<{ success: boolean; data: Record<string, unknown> }>(
            '/attendance/report/date-wise',
            {
              params: {
                date: targetDate,
                branch_id: args.branch_id,
                department_id: args.department_id,
                status: args.status,
              },
            }
          );
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({ scope: args.scope, ...res.data }, null, 2),
              },
            ],
          };
        }

        if (args.scope === 'organization_monthly') {
          const targetMonth = args.month ?? defaultMonth;
          const res = await ctx.workorioApi.get<{ success: boolean; data: Record<string, unknown> }>(
            '/attendance/report/monthly',
            {
              params: {
                month: targetMonth,
                branch_id: args.branch_id,
                department_id: args.department_id,
                status: args.status,
              },
            }
          );
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({ scope: args.scope, ...res.data }, null, 2),
              },
            ],
          };
        }

        const targetMonth = args.month ?? defaultMonth;
        const [yearStr, monthStr] = targetMonth.split('-');
        const year = Number(yearStr);
        const month = Number(monthStr);

        const [todayRes, historyRes] = await Promise.all([
          ctx.workorioApi.get<Record<string, unknown>>('/attendance/today-status'),
          ctx.workorioApi.get<Record<string, unknown>>('/attendance/history', {
            params: { month, year, per_page: 31 },
          }),
        ]);

        const payload = {
          scope: 'my',
          month: targetMonth,
          todayStatus: todayRes,
          monthlySummary: historyRes.summary ?? null,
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
