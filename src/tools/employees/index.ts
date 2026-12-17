import type { McpServer } from '@modelcontextprotocol/server';
import type { PendingToolDefinition, ToolContext } from '../types.js';

export const PENDING_EMPLOYEE_TOOLS: readonly PendingToolDefinition[] = [
  {
    name: 'search_employees',
    domain: 'employees',
    description: 'Search employees using verified Workorio directory filters.',
    status: 'pending_endpoint_verification',
    requiredInfo: 'Verified employees list/search endpoint, query parameters, and response schema.',
  },
  {
    name: 'get_employee_details',
    domain: 'employees',
    description: 'Retrieve profile details for a specific employee as permitted by user role.',
    status: 'pending_endpoint_verification',
    requiredInfo: 'Verified employee detail endpoint and response schema.',
  },
  {
    name: 'get_attendance_summary',
    domain: 'attendance',
    description: 'Retrieve attendance summary metrics for a date or period.',
    status: 'pending_endpoint_verification',
    requiredInfo: 'Verified attendance summary/report endpoint, parameters, and response schema.',
  },
  {
    name: 'get_attendance_records',
    domain: 'attendance',
    description: 'Retrieve attendance history/log records.',
    status: 'pending_endpoint_verification',
    requiredInfo: 'Verified attendance records endpoint, pagination/date parameters, and response schema.',
  },
];

export function registerEmployeeTools(_server: McpServer, _ctx: ToolContext): void {
  // Intentionally pending: real endpoints & response schemas must be verified before registering.
}
