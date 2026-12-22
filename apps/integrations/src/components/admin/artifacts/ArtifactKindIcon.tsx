// An artifact's kind as an icon: a chart for a dashboard, a page of lines for
// a document, a window for anything else. Named for screen readers, since it
// may stand in for the kind's label.

import { ARTIFACT_KIND_LABELS, type ArtifactKind } from '@/lib/pyre-agent/artifact-types';
import { ArtifactIcon, DashboardIcon, WindowIcon } from '../ChatIcons';

const ICONS: Record<ArtifactKind, typeof ArtifactIcon> = {
  dashboard: DashboardIcon,
  document: ArtifactIcon,
  page: WindowIcon,
};

export function ArtifactKindIcon({
  kind,
  className = 'h-4 w-4',
}: {
  kind: string;
  className?: string;
}) {
  const known = kind in ICONS ? (kind as ArtifactKind) : 'page';
  const Icon = ICONS[known];
  return (
    <span
      role="img"
      aria-label={ARTIFACT_KIND_LABELS[known]}
      title={ARTIFACT_KIND_LABELS[known]}
      className="inline-flex shrink-0"
    >
      <Icon className={className} />
    </span>
  );
}
