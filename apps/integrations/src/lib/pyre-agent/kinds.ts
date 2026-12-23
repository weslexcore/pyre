// The kinds of change a person's pages let Pyre Agent propose for them, in
// order: what the approvals on /admin/ask/settings and on a routine list.
// /api/agent/pyre checks each proposal against the same grants. Server-only.

import { canViewPage, hasScheduleManage } from '@/components/admin/adminTools';
import type { DashboardAccess } from '@/lib/auth/access';
import { canViewBoardsTool } from '@/lib/boards/access';
import { INVENTORY_HREF } from '@/lib/inventory/types';
import {
  type ActionKind,
  BOARD_ACTION_KINDS,
  INVENTORY_ACTION_KINDS,
  JOURNEY_ACTION_KINDS,
  MEMORY_ACTION_KINDS,
  NEWSLETTER_ACTION_KINDS,
  SCHEDULE_ACTION_KINDS,
  SCHEDULE_SELF_ACTION_KINDS,
  SUBSCRIBER_ACTION_KINDS,
  TEMPLATE_ACTION_KINDS,
} from './types';

export function proposableKinds(access: DashboardAccess): ActionKind[] {
  return [
    ...(canViewBoardsTool(access) ? BOARD_ACTION_KINDS : []),
    ...(canViewPage(access, INVENTORY_HREF) ? INVENTORY_ACTION_KINDS : []),
    ...(canViewPage(access, '/admin/schedule') ? SCHEDULE_SELF_ACTION_KINDS : []),
    ...(hasScheduleManage(access) ? SCHEDULE_ACTION_KINDS : []),
    ...(canViewPage(access, '/admin/newsletters') ? NEWSLETTER_ACTION_KINDS : []),
    ...(canViewPage(access, '/admin/journeys') ? JOURNEY_ACTION_KINDS : []),
    ...(canViewPage(access, '/admin/email-templates') ? TEMPLATE_ACTION_KINDS : []),
    ...(canViewPage(access, '/admin/subscribers') ? SUBSCRIBER_ACTION_KINDS : []),
    ...MEMORY_ACTION_KINDS,
  ];
}
