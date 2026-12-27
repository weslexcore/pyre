// Which artifacts the library (./ArtifactLibrary) shows for a filter and a
// search: how each stands (kept, shared, not kept yet, archived), or what it is.

import { hasWords } from '@/lib/client/searchWords';
import { ARTIFACT_KIND_LABELS, type ArtifactSummary } from '@/lib/pyre-agent/artifact-types';

type Filterable = Pick<
  ArtifactSummary,
  'title' | 'kind' | 'role' | 'saved' | 'archived' | 'ownerName'
>;

export const ARTIFACT_FILTERS = [
  { value: 'all', label: 'All', has: () => true },
  { value: 'mine', label: 'Yours', has: (a) => a.role === 'owner' && a.saved && !a.archived },
  { value: 'shared', label: 'Shared with you', has: (a) => a.role === 'viewer' },
  {
    value: 'unsaved',
    label: 'Not kept yet',
    has: (a) => a.role === 'owner' && !a.saved && !a.archived,
  },
  { value: 'archived', label: 'Archived', has: (a) => a.archived },
  { value: 'dashboard', label: 'Dashboards', has: (a) => a.kind === 'dashboard' },
  { value: 'document', label: 'Documents', has: (a) => a.kind === 'document' },
  { value: 'page', label: 'Pages', has: (a) => a.kind === 'page' },
] as const satisfies readonly {
  value: string;
  label: string;
  has: (artifact: Filterable) => boolean;
}[];
export type ArtifactFilter = (typeof ARTIFACT_FILTERS)[number]['value'];

export function matchesArtifact(
  artifact: Filterable,
  filter: ArtifactFilter,
  query: string
): boolean {
  if (!ARTIFACT_FILTERS.find((option) => option.value === filter)?.has(artifact)) return false;
  const by = artifact.role === 'viewer' ? artifact.ownerName : '';
  return hasWords(`${artifact.title} ${ARTIFACT_KIND_LABELS[artifact.kind]} ${by}`, query);
}
