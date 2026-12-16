// What /api/admin/email-templates/[key] returns and takes. Client-safe.

import type { TemplateDoc } from './schema';

export interface TemplateRevisionDto {
  revision: number;
  doc: unknown;
  editedBy: string | null;
  note: string | null;
  createdAt: string;
}

export interface TemplateDetailResponse {
  key: string;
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
