// The /api/admin/social responses the islands read. Client-bundle-safe.

import type { DesignKind, DesignSize } from '@/lib/social/sizes';

export interface DesignSummaryJson {
  id: string;
  slug: string;
  kind: DesignKind;
  title: string;
  description: string;
  sizes: DesignSize[];
  pages: number;
  revision: number;
  templateSlug: string | null;
  updatedAt: string;
  updatedBy: string | null;
  archivedAt: string | null;
  previewPath: string;
}

export interface DesignJson extends DesignSummaryJson {
  files: { html: string; css: string };
  createdAt: string;
  createdBy: string | null;
}

export interface DesignRevisionJson {
  revision: number;
  title: string;
  sizes: DesignSize[];
  pages: number;
  files: { html: string; css: string };
  editedBy: string | null;
  note: string | null;
  createdAt: string;
}

export interface DesignProposalJson {
  title: string;
  kind: DesignKind;
  files: { html: string; css: string };
  pages: number;
  summary: string;
  changeNote: string;
  removed: string[];
}

export interface SaveResponse {
  design: DesignJson;
  previewPath: string;
  removed: string[];
}
