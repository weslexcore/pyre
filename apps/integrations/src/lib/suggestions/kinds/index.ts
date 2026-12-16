// Every suggestion kind's handler, by kind. The Record type makes a new kind
// in ../types a type error here until it has one.

import type { SuggestionKind } from '../types';
import { boardCardComment } from './board-card-comment';
import { boardCardCreate } from './board-card-create';
import { campaignCreate } from './campaign-create';
import { campaignEdit } from './campaign-edit';
import { emailTemplateEdit } from './email-template-edit';
import type { KindHandler } from './handler';
import { inventoryCount } from './inventory-count';
import { inventoryCreate } from './inventory-create';
import { inventoryOrderReceive } from './inventory-order-receive';
import { journeyCreate } from './journey-create';
import { journeyEdit } from './journey-edit';
import { messageCreate } from './message-create';
import { messageEdit } from './message-edit';
import { newsletterCreate } from './newsletter-create';
import { newsletterEdit } from './newsletter-edit';
import { shiftAssignmentUpdate } from './shift-assignment-update';
import { sopCreate } from './sop-create';
import { sopEdit } from './sop-edit';

export const SUGGESTION_KIND_HANDLERS: { [K in SuggestionKind]: KindHandler<K> } = {
  'board_card.create': boardCardCreate,
  'board_card.comment': boardCardComment,
  'sop.edit': sopEdit,
  'sop.create': sopCreate,
  'shift_assignment.update': shiftAssignmentUpdate,
  'inventory.count': inventoryCount,
  'inventory.create': inventoryCreate,
  'inventory_order.receive': inventoryOrderReceive,
  'message.create': messageCreate,
  'message.edit': messageEdit,
  'journey.create': journeyCreate,
  'journey.edit': journeyEdit,
  'newsletter.create': newsletterCreate,
  'newsletter.edit': newsletterEdit,
  'campaign.create': campaignCreate,
  'campaign.edit': campaignEdit,
  'email_template.edit': emailTemplateEdit,
};

export type { Applied, ApplyContext, KindHandler, Validation } from './handler';
