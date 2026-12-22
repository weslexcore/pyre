// What the /api/admin/email-templates and email-starters routes return and
// take. Client-safe.

import type { BlockContent } from '@/lib/email/journeys/schema';
import type { EmailSection } from '@/lib/email/sections';
import type { TemplateDoc } from './schema';

export const TEMPLATE_DESCRIPTION_MAX = 300;

/** A template someone made, to start a newsletter or journey email from. */
export interface StarterDto {
  id: string;
  name: string;
  content: BlockContent;
  updatedBy: string | null;
  updatedAt: string;
}

export interface StarterDetailResponse {
  starter: StarterDto;
  description: string;
}

export interface StarterListResponse {
  starters: StarterDto[];
}

interface ListedTemplate {
  /** The registry key, or the starter's id. */
  id: string;
  name: string;
  /** What it is for: staff's words, else what it ships with; '' when neither. */
  description: string;
  /** Whether this person may change it. */
  canEdit: boolean;
  sectionId: string | null;
  sortOrder: number;
}

/** An email the app sends. */
export interface BuiltInTemplate extends ListedTemplate {
  kind: 'builtin';
  /** Who gets it. */
  group: string;
  /** Delivers to everyone, not only the whitelist. */
  live: boolean;
  /** 'db' = switched on this page; 'env' = EMAIL_LIVE_TEMPLATES. */
  liveSource: 'db' | 'env';
  /** The page its words are written on, when that isn't this one. */
  writtenOn: { href: string; label: string } | null;
  /** The sample data the preview is drawn with. */
  props: Record<string, unknown>;
}

export interface StarterTemplate extends ListedTemplate {
  kind: 'starter';
  content: BlockContent;
}

export type TemplateListItem = BuiltInTemplate | StarterTemplate;

export interface TemplateListResponse {
  templates: TemplateListItem[];
  sections: EmailSection[];
  /** Addresses that get every email, live or not; 'env' ones can't be removed here. */
  whitelist: { email: string; source: 'env' | 'db' }[];
  /** False when the switches can't be read or changed. */
  gateAvailable: boolean;
  /** Session types the booking confirmation has words for. */
  sessionTypes: string[];
  viewerEmail: string;
}

export interface StarterPreviewResponse {
  subject: string;
  html: string;
}

export interface TemplateRevisionDto {
  revision: number;
  doc: unknown;
  editedBy: string | null;
  note: string | null;
  createdAt: string;
}

export interface TemplateDetailResponse {
  key: string;
  description: string;
  /** The saved words; null when there is no row or it doesn't parse (sends use the code version). */
  doc: TemplateDoc | null;
  /** Why the saved row doesn't parse, when it doesn't. */
  docError: string | null;
  /** 0 when there is no row yet. */
  revision: number;
  updatedAt: string | null;
  updatedBy: string | null;
  revisions: TemplateRevisionDto[];
  /** Whether this person may save it (staff emails are admins only). */
  canEdit: boolean;
  /** Each field's value in the sample the preview uses. */
  sampleValues: Record<string, string>;
  live: boolean;
  viewerEmail: string;
}

export interface TemplatePreviewResponse {
  subject: string;
  html: string;
  /** Problems that stop these words being saved; the preview still shows them. */
  issues: string[];
}
