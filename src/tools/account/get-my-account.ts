import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { formatToolError } from '../../utils/errors.js';
import type { ToolContext } from '../types.js';

export const getMyAccountInputSchema = z.object({
  includeMenus: z
    .boolean()
    .optional()
    .default(false)
    .describe('Whether to also include the Workorio navigation menu tree authorized for your account.'),
});

interface WorkorioUserResponse {
  id: number;
  employee_id: number | null;
  role_id: number;
  name: string;
  email: string;
  username?: string | null;
  is_worklog?: number | boolean;
  is_manager?: number | boolean | null;
  is_sales?: number | boolean;
  is_task?: number | boolean;
  is_attendance?: number | boolean;
  is_indiaMart?: number | boolean;
  is_calander?: number | boolean;
  created_at?: string;
  updated_at?: string;
}

interface WorkorioMenusResponse {
  success: boolean;
  data: unknown[];
}

export function registerAccountTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'get_my_account',
    {
      title: 'Get My Workorio Account',
      description:
        'Retrieves the authenticated Workorio account profile, module access flags, and optionally authorized menu sections from GET /api/user and GET /api/menus.',
      inputSchema: getMyAccountInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ includeMenus }) => {
      try {
        const user = await ctx.workorioApi.get<WorkorioUserResponse>('/user');
        let menus: unknown[] | undefined;

        if (includeMenus) {
          const menusRes = await ctx.workorioApi.get<WorkorioMenusResponse>('/menus');
          menus = Array.isArray(menusRes.data) ? menusRes.data : [];
        }

        const payload = {
          account: {
            id: user.id,
            employeeId: user.employee_id,
            roleId: user.role_id,
            name: user.name,
            email: user.email,
            username: user.username ?? null,
            isManager: Boolean(user.is_manager),
            modules: {
              sales: Boolean(user.is_sales),
              tasks: Boolean(user.is_task),
              attendance: Boolean(user.is_attendance),
              worklog: Boolean(user.is_worklog),
              indiaMart: Boolean(user.is_indiaMart),
              calendar: Boolean(user.is_calander),
            },
          },
          ...(menus !== undefined ? { menus } : {}),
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
