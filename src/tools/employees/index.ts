import type { McpServer } from '@modelcontextprotocol/server';
import type { PendingToolDefinition, ToolContext } from '../types.js';
import { registerGetAttendanceRecordsTool } from './get-attendance-records.js';
import { registerGetAttendanceSummaryTool } from './get-attendance-summary.js';
import { registerSearchEmployeesTool } from './search-employees.js';

export const PENDING_EMPLOYEE_TOOLS: readonly PendingToolDefinition[] = [
  {
    name: 'get_employee_details',
    domain: 'employees',
    description: 'Retrieve profile details for a single employee by ID.',
    status: 'pending_endpoint_verification',
    requiredInfo: 'No GET /api/employees/{id} endpoint exists in api.php; use search_employees instead or add a read endpoint in Laravel.',
  },
];

export function registerEmployeeTools(server: McpServer, ctx: ToolContext): void {
  registerSearchEmployeesTool(server, ctx);
  registerGetAttendanceSummaryTool(server, ctx);
  registerGetAttendanceRecordsTool(server, ctx);
}
