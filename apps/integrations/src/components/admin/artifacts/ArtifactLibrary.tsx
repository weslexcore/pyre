// The artifacts a person can come back to (/admin/ask/artifacts): the ones
// they kept and the ones other people shared with them, in sections of their
// own (SectionShelf, by drag and drop); the ones they have not kept yet, each
// with when it expires, to keep, archive or delete; and the ones they
// archived, to restore or delete. The bar above searches and filters them
// all. A title opens the full page; Open puts it in the side panel, over this
// list.

import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { sendJson } from '@/lib/client/api';
import { useCachedJson } from '@/lib/client/cachedJson';
import { timeAgo } from '@/lib/client/relativeTime';
import { ARTIFACT_SHELF, type EmailSection, inSectionOrder } from '@/lib/email/sections';
import {
  ARTIFACT_UNSAVED_DAYS,
  type ArtifactPlace,
  type ArtifactSummary,
  artifactHref,
  expiryLabel,
} from '@/lib/pyre-agent/artifact-types';
import { BackLink } from '../BackLink';
import {
  ArchiveIcon,
  BookmarkIcon,
  ExpandIcon,
  FolderPlusIcon,
  RestoreIcon,
  SidebarIcon,
  TrashIcon,
} from '../ChatIcons';
import { confirmAction } from '../ConfirmDialog';
import { FilterMenu } from '../FilterMenu';
import { IconTip } from '../IconTip';
import { SearchToolbar } from '../SearchToolbar';
import { NewSectionForm, SectionShelf } from '../SectionShelf';
import { iconButtonClass } from '../ui';
import { artifactButtonClass, ChatAboutArtifact, PinArtifact } from './ArtifactControls';
import { ArtifactKindIcon } from './ArtifactKindIcon';
import {
  ARTIFACTS_CHANGED_EVENT,
  announceArtifactsChanged,
  FULL_PAGE_ATTR,
  openArtifactBeside,
} from './artifactEvents';
import { ARTIFACT_FILTERS, type ArtifactFilter, matchesArtifact } from './artifactFilters';
import { ARTIFACTS_API } from './useArtifact';

interface Library {
  mine: ArtifactSummary[];
  /** Not kept yet: each goes with its conversation when it expires. */
  unsaved: ArtifactSummary[];
  archived: ArtifactSummary[];
  shared: ArtifactSummary[];
  // Absent from an answer an older page left in the cache.
  sections?: EmailSection[];
  /** Where they filed each, by its id. */
  places?: Record<string, ArtifactPlace>;
}

const NONE: ArtifactSummary[] = [];
const NO_SECTIONS: EmailSection[] = [];

function sharingLine(artifact: ArtifactSummary): string {
  if (artifact.role === 'viewer') return `Shared by ${artifact.ownerName}`;
  if (artifact.sharedWithStaff) return 'Shared with everyone on Pyre Agent';
  return 'Only you';
}

const dangerClass = `${artifactButtonClass} hover:border-[var(--pyre-red)] hover:text-[var(--pyre-red)]`;

function Row({
  artifact,
  handle,
  onError,
}: {
  artifact: ArtifactSummary;
  /** The grip to drag it by, where it can be filed. */
  handle?: ReactNode;
  onError: (message: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const owner = artifact.role === 'owner';

  const run = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    onError(null);
    try {
      await sendJson(ARTIFACTS_API, 'POST', { id: artifact.id, action, ...extra });
      announceArtifactsChanged();
    } catch (e) {
      onError(e instanceof Error ? e.message : 'That did not go through');
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    const sure = await confirmAction({
      title: `Delete "${artifact.title}"?`,
      body: 'Everyone it is shared with loses it too.',
      confirmLabel: 'Delete artifact',
      danger: true,
    });
    if (sure) await run('delete');
  };

  return (
    <article
      aria-label={artifact.title}
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5"
    >
      <div className="flex min-w-0 flex-1 basis-48 items-start gap-2.5">
        {handle && <span className="-my-1 -ml-1.5">{handle}</span>}
        <span className="mt-0.5 text-[var(--pyre-gold)]">
          <ArtifactKindIcon kind={artifact.kind} />
        </span>
        <div className="min-w-0 flex-1">
          <a
            href={artifactHref(artifact.id)}
            {...{ [FULL_PAGE_ATTR]: '' }}
            className="block truncate text-sm text-[var(--pyre-creme)] hover:underline"
          >
            {artifact.title}
          </a>
          <p className="text-xs text-white/45">
            {sharingLine(artifact)} · updated {timeAgo(artifact.updatedAt)}
            {artifact.expiresAt && (
              <span className="text-[var(--pyre-gold)]/80" data-testid="artifact-expiry">
                {' '}
                · {expiryLabel(artifact.expiresAt)}
              </span>
            )}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-1.5">
        {owner && !artifact.saved && !artifact.archived && (
          <IconTip label="Keep it, so it does not expire">
            <button
              type="button"
              className={`${artifactButtonClass} border-[var(--pyre-gold)]/50 bg-[var(--pyre-gold)]/10 text-[var(--pyre-gold)] hover:border-[var(--pyre-gold)]`}
              aria-label="Keep"
              disabled={busy}
              onClick={() => void run('save')}
            >
              <BookmarkIcon className="h-4 w-4" />
            </button>
          </IconTip>
        )}
        {owner &&
          (artifact.archived ? (
            <IconTip label="Bring it back out of the archive">
              <button
                type="button"
                className={artifactButtonClass}
                aria-label="Restore"
                disabled={busy}
                onClick={() => void run('archive', { on: false })}
              >
                <RestoreIcon className="h-4 w-4" />
              </button>
            </IconTip>
          ) : (
            <IconTip label="Put it away without deleting it">
              <button
                type="button"
                className={artifactButtonClass}
                aria-label="Archive"
                disabled={busy}
                onClick={() => void run('archive', { on: true })}
              >
                <ArchiveIcon className="h-4 w-4" />
              </button>
            </IconTip>
          ))}
        {owner && (
          <IconTip label="Delete it for good">
            <button
              type="button"
              className={dangerClass}
              aria-label="Delete"
              disabled={busy}
              onClick={() => void remove()}
            >
              <TrashIcon className="h-4 w-4" />
            </button>
          </IconTip>
        )}
        <ChatAboutArtifact artifact={artifact} />
        <PinArtifact artifact={artifact} />
        <IconTip label="Open it in the side panel">
          <button
            type="button"
            className={artifactButtonClass}
            aria-label="Open"
            onClick={() => openArtifactBeside(artifact.id)}
          >
            <SidebarIcon className="h-4 w-4" />
          </button>
        </IconTip>
        <IconTip label="Open it as a full page">
          <a
            href={artifactHref(artifact.id)}
            {...{ [FULL_PAGE_ATTR]: '' }}
            className={artifactButtonClass}
            aria-label="Full page"
          >
            <ExpandIcon className="h-4 w-4" />
          </a>
        </IconTip>
      </div>
    </article>
  );
}

const groupClass = 'divide-y divide-white/10 rounded-lg border border-white/10 empty:hidden';

function Section({
  id,
  title,
  note,
  artifacts,
  onError,
}: {
  id: string;
  title: string;
  note?: string;
  artifacts: ArtifactSummary[];
  onError: (message: string | null) => void;
}) {
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="mb-1 font-mono text-[11px] uppercase tracking-wide text-white/50">
        {title}
      </h2>
      {note && <p className="mb-2 text-xs text-white/45">{note}</p>}
      <div className={groupClass}>
        {artifacts.map((artifact) => (
          <Row key={artifact.id} artifact={artifact} onError={onError} />
        ))}
      </div>
    </section>
  );
}

export function ArtifactLibrary() {
  const { data, error, reload } = useCachedJson<Library>(ARTIFACTS_API);
  const [failed, setFailed] = useState<string | null>(null);
  const [filter, setFilter] = useState<ArtifactFilter>('all');
  const [query, setQuery] = useState('');
  const [addingSection, setAddingSection] = useState(false);
  const [savingSection, setSavingSection] = useState(false);
  useEffect(() => {
    const onChanged = () => void reload();
    window.addEventListener(ARTIFACTS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(ARTIFACTS_CHANGED_EVENT, onChanged);
  }, [reload]);

  const all = useMemo(
    () =>
      data
        ? [...data.mine, ...data.shared, ...(data.unsaved ?? []), ...(data.archived ?? [])]
        : NONE,
    [data]
  );
  // The same arrays until the library or the filters change: the shelf takes
  // new ones as a new arrangement, which would undo a drag under way. A search
  // or filter shows only the sections with something in them; what it hides
  // keeps its place when the rest is dragged (lib/email/section-routes).
  const narrowed = filter !== 'all' || query.trim() !== '';
  const { items, sections, unsaved, archived } = useMemo(() => {
    const shown = (list: ArtifactSummary[] | undefined) =>
      (list ?? NONE).filter((artifact) => matchesArtifact(artifact, filter, query));
    const allSections = data?.sections ?? NO_SECTIONS;
    const known = new Set(allSections.map((section) => section.id));
    const placed = shown(data ? [...data.mine, ...data.shared] : NONE).map((artifact) => {
      const place = data?.places?.[artifact.id];
      const sectionId = place?.sectionId && known.has(place.sectionId) ? place.sectionId : null;
      return { artifact, sectionId, sortOrder: place?.sortOrder ?? 0 };
    });
    const filed = inSectionOrder(placed, allSections, (a, b) =>
      b.artifact.updatedAt.localeCompare(a.artifact.updatedAt)
    ).map(({ artifact, sectionId, sortOrder }) => ({
      id: artifact.id,
      name: artifact.title,
      section_id: sectionId,
      sort_order: sortOrder,
      artifact,
    }));
    return {
      items: filed,
      sections: narrowed
        ? allSections.filter((section) => filed.some((item) => item.section_id === section.id))
        : allSections,
      unsaved: shown(data?.unsaved),
      archived: shown(data?.archived),
    };
  }, [data, filter, query, narrowed]);

  const addSection = async (name: string) => {
    setSavingSection(true);
    setFailed(null);
    try {
      await sendJson(ARTIFACT_SHELF.sections, 'POST', { name });
      setAddingSection(false);
      await reload();
    } catch (e) {
      setFailed(e instanceof Error ? e.message : 'Could not add the section');
    } finally {
      setSavingSection(false);
    }
  };

  return (
    <div className="space-y-6">
      <SearchToolbar
        back={<BackLink href="/admin/ask">Pyre Agent</BackLink>}
        label="Search artifacts"
        value={query}
        onChange={setQuery}
        filter={
          <FilterMenu
            options={ARTIFACT_FILTERS.map(({ value, label }) => ({
              value,
              label,
              count: all.filter((artifact) => matchesArtifact(artifact, value, '')).length,
            }))}
            value={filter}
            usual="all"
            onChange={setFilter}
          />
        }
      >
        <IconTip label="New section">
          <button
            type="button"
            className={iconButtonClass}
            aria-label="New section"
            aria-expanded={addingSection}
            onClick={() => setAddingSection((open) => !open)}
          >
            <FolderPlusIcon />
          </button>
        </IconTip>
      </SearchToolbar>
      {addingSection && (
        <NewSectionForm
          busy={savingSection}
          onAdd={addSection}
          onCancel={() => setAddingSection(false)}
        />
      )}
      {failed && (
        <p role="alert" className="text-sm text-[var(--pyre-red)]">
          {failed}
        </p>
      )}
      {!data && (
        <p className="text-sm text-white/50">{error ? String(error) : 'Loading artifacts'}</p>
      )}
      {data && !narrowed && data.mine.length + data.shared.length === 0 && (
        <p className="rounded-lg border border-dashed border-white/15 px-4 py-6 text-sm text-white/55">
          Nothing kept yet. Ask Pyre Agent for a dashboard or a document ("build me a dashboard of
          revenue and labor by week", "write up a marketing plan for January"), then press Keep on
          it.
        </p>
      )}
      {narrowed && data && items.length + unsaved.length + archived.length === 0 && (
        <p className="rounded border border-dashed border-white/15 p-6 text-center text-sm text-white/50">
          No artifacts match. Try another search or filter.
        </p>
      )}
      {(items.length > 0 || sections.length > 0) && (
        <SectionShelf
          sections={sections}
          items={items}
          api={ARTIFACT_SHELF}
          words={{
            loose: sections.length > 0 ? 'Not in a section' : null,
            empty: 'No artifacts here.',
          }}
          itemsClass={groupClass}
          canManage
          busy={false}
          looseFirst={!narrowed || items.some((item) => item.section_id === null)}
          addButton={false}
          renderItem={({ artifact }, handle) => (
            <Row artifact={artifact} handle={handle} onError={setFailed} />
          )}
          onChanged={reload}
          onError={setFailed}
        />
      )}
      {unsaved.length > 0 && (
        <Section
          id="artifacts-unsaved"
          title="Not kept yet"
          note={`These live in the conversation that made them and expire ${ARTIFACT_UNSAVED_DAYS} days after their last change. Keep the ones you want.`}
          artifacts={unsaved}
          onError={setFailed}
        />
      )}
      {archived.length > 0 && (
        <Section
          id="artifacts-archived"
          title="Archived"
          note="Put away, not deleted: they do not expire, and their addresses still open them."
          artifacts={archived}
          onError={setFailed}
        />
      )}
    </div>
  );
}
