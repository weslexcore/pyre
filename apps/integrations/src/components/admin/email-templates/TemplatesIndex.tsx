// /admin/email-templates: every email the app sends and every template someone
// made, as a card under its section, with a search over them. Sections are made
// here and templates dragged between them (SectionShelf), as on Newsletters. A
// card opens its template in a drawer; #<key> in the address opens one at once.

import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { FolderPlusIcon, PlusIcon } from '@/components/admin/ChatIcons';
import { confirmAction } from '@/components/admin/ConfirmDialog';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { FilterMenu } from '@/components/admin/FilterMenu';
import { IconTip } from '@/components/admin/IconTip';
import { cardClass } from '@/components/admin/journeys/journeyUi';
import { SearchToolbar } from '@/components/admin/SearchToolbar';
import { NewSectionForm, SectionShelf } from '@/components/admin/SectionShelf';
import { iconButtonClass } from '@/components/admin/ui';
import { sendJson } from '@/lib/client/api';
import { invalidateJson, useCachedJson } from '@/lib/client/cachedJson';
import { inSectionOrder, TEMPLATE_SHELF } from '@/lib/email/sections';
import type {
  StarterDto,
  TemplateListItem,
  TemplateListResponse,
} from '@/lib/email/templates/api-types';
import { templateHref } from '@/lib/email/templates/catalog';
import { TemplateDrawer } from './TemplateDrawer';
import {
  errorText,
  matchesFilter,
  matchesSearch,
  STARTERS_URL,
  StatusBadge,
  TEMPLATE_FILTERS,
  TEMPLATES_URL,
  TemplateActions,
  type TemplateFilter,
} from './templatesUi';
import { Whitelist } from './Whitelist';

/** What /api/admin/email-gate answers every change with. */
interface GateSnapshot {
  templates: { key: string; live: boolean; source: 'db' | 'env' }[];
  whitelist: TemplateListResponse['whitelist'];
  dbAvailable: boolean;
}

export function TemplatesIndex() {
  const { data, error, reload, setData } = useCachedJson<TemplateListResponse>(TEMPLATES_URL);
  const [filter, setFilter] = useState<TemplateFilter>('All');
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [addingSection, setAddingSection] = useState(false);
  const [savingSection, setSavingSection] = useState(false);
  const [savingGate, setSavingGate] = useState(false);
  /** A confirm is up over the drawer, so Escape is the confirm's. */
  const asking = useRef(false);

  useEffect(() => {
    const linked = decodeURIComponent(window.location.hash.slice(1));
    if (linked) setOpenId(linked);
  }, []);

  // The same arrays until the list or the filters change: the shelf takes new
  // ones as a new arrangement, which would undo a drag under way. What a search
  // or filter hides keeps its place when the rest is dragged.
  const narrowed = filter !== 'All' || query.trim() !== '';
  const { items, sections } = useMemo(() => {
    if (!data) return { items: [], sections: [] };
    const shown = inSectionOrder(data.templates, data.sections, (a, b) => (a.id < b.id ? -1 : 1))
      .filter((template) => matchesFilter(template, filter) && matchesSearch(template, query))
      .map((template) => ({
        id: template.id,
        name: template.name,
        section_id: template.sectionId,
        sort_order: template.sortOrder,
        template,
      }));
    return {
      items: shown,
      sections: narrowed
        ? data.sections.filter((s) => shown.some((item) => item.section_id === s.id))
        : data.sections,
    };
  }, [data, filter, query, narrowed]);

  const opened = data?.templates.find((template) => template.id === openId) ?? null;

  const open = (id: string) => {
    setActionError(null);
    setOpenId(id);
  };

  const create = async () => {
    setCreating(true);
    setActionError(null);
    try {
      const { starter } = await sendJson<{ starter: StarterDto }>(STARTERS_URL, 'POST', {});
      invalidateJson(TEMPLATES_URL);
      invalidateJson(STARTERS_URL);
      window.location.href = templateHref(starter.id);
    } catch (e) {
      setActionError(errorText(e));
      setCreating(false);
    }
  };

  const remove = async (template: TemplateListItem) => {
    asking.current = true;
    const sure = await confirmAction({
      title: `Delete "${template.name}"?`,
      body: 'Newsletters and journey emails already started from it stay as they are.',
      confirmLabel: 'Delete',
      danger: true,
    });
    asking.current = false;
    if (!sure) return;
    setActionError(null);
    try {
      await sendJson(`${STARTERS_URL}/${template.id}`, 'DELETE');
      setOpenId(null);
      setData((prev) =>
        prev ? { ...prev, templates: prev.templates.filter(({ id }) => id !== template.id) } : prev
      );
      invalidateJson(STARTERS_URL);
    } catch (e) {
      setActionError(errorText(e));
    }
  };

  const addSection = async (name: string) => {
    setSavingSection(true);
    setActionError(null);
    try {
      await sendJson(TEMPLATE_SHELF.sections, 'POST', { name });
      setAddingSection(false);
      await reload();
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setSavingSection(false);
    }
  };

  const changeGate = async (change: Record<string, unknown>): Promise<boolean> => {
    setSavingGate(true);
    setActionError(null);
    try {
      const gate = await sendJson<GateSnapshot>('/api/admin/email-gate', 'POST', change);
      const states = new Map(gate.templates.map((state) => [state.key, state]));
      setData((prev) =>
        prev
          ? {
              ...prev,
              whitelist: gate.whitelist,
              gateAvailable: gate.dbAvailable,
              templates: prev.templates.map((template) => {
                const state = states.get(template.id);
                return template.kind === 'builtin' && state
                  ? { ...template, live: state.live, liveSource: state.source }
                  : template;
              }),
            }
          : prev
      );
      return true;
    } catch (e) {
      setActionError(errorText(e));
      return false;
    } finally {
      setSavingGate(false);
    }
  };

  const gateDisabled = savingGate || !data?.gateAvailable;

  return (
    <div className="flex flex-col gap-4">
      <SearchToolbar
        label="Search templates"
        value={query}
        onChange={setQuery}
        filter={
          <FilterMenu
            options={TEMPLATE_FILTERS.map((value) => ({
              value,
              label: value,
              count: (data?.templates ?? []).filter((template) => matchesFilter(template, value))
                .length,
            }))}
            value={filter}
            usual="All"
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
            onClick={() => setAddingSection((now) => !now)}
          >
            <FolderPlusIcon />
          </button>
        </IconTip>
        <IconTip label="New template">
          <button
            type="button"
            className={`${iconButtonClass} !border-[var(--pyre-gold)]/40 !bg-[var(--pyre-gold)]/10 !text-[var(--pyre-gold)] hover:!border-[var(--pyre-gold)]`}
            aria-label="New template"
            aria-busy={creating}
            disabled={creating}
            onClick={() => void create()}
          >
            <PlusIcon />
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
      {error && <ErrorBanner>{error}</ErrorBanner>}
      {actionError && !opened && <ErrorBanner>{actionError}</ErrorBanner>}
      {!data && !error && <p className="text-sm text-white/40">Loading templates...</p>}
      {data && !data.gateAvailable && (
        <ErrorBanner>
          Which emails are live can't be changed right now. They send as the app is set up.
        </ErrorBanner>
      )}

      {data && narrowed && items.length === 0 && (
        <p className="rounded border border-dashed border-white/15 p-6 text-center text-sm text-white/50">
          No templates match. Try another search or filter.
        </p>
      )}
      {data && (items.length > 0 || sections.length > 0) && (
        <SectionShelf
          sections={sections}
          items={items}
          api={TEMPLATE_SHELF}
          words={{
            loose: sections.length > 0 ? 'Not in a section' : null,
            empty: 'No templates here.',
          }}
          itemsClass="flex flex-col gap-2"
          canManage
          busy={false}
          looseFirst={!narrowed || items.some((item) => item.section_id === null)}
          addButton={false}
          renderItem={({ template }, handle) => (
            <TemplateCard
              template={template}
              handle={handle}
              onOpen={() => open(template.id)}
              onDelete={() => void remove(template)}
            />
          )}
          onChanged={reload}
          onError={setActionError}
        />
      )}

      {data && (
        <Whitelist
          entries={data.whitelist}
          disabled={gateDisabled}
          onChange={(action, email) => changeGate({ action, email })}
        />
      )}

      {data && opened && (
        <TemplateDrawer
          key={opened.id}
          template={opened}
          sessionTypes={data.sessionTypes}
          viewerEmail={data.viewerEmail}
          gateDisabled={gateDisabled}
          error={actionError}
          onDescribed={(description) =>
            setData((prev) =>
              prev
                ? {
                    ...prev,
                    templates: prev.templates.map((template) =>
                      template.id === opened.id ? { ...template, description } : template
                    ),
                  }
                : prev
            )
          }
          onSetLive={(live) =>
            void changeGate({ action: 'set-template', template: opened.id, live })
          }
          onDelete={() => void remove(opened)}
          canClose={() => !asking.current}
          onClose={() => setOpenId(null)}
        />
      )}
    </div>
  );
}

function TemplateCard({
  template,
  handle,
  onOpen,
  onDelete,
}: {
  template: TemplateListItem;
  handle: ReactNode;
  onOpen: () => void;
  onDelete: () => void;
}) {
  return (
    <article
      className={`${cardClass} relative flex flex-col gap-3 focus-within:border-white/30 hover:border-white/30 sm:flex-row sm:items-center`}
    >
      <div className="relative z-10 self-start empty:hidden sm:self-center">{handle}</div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          {/* The name is the button; its ::after covers the card, under the handle and the actions. */}
          <button
            type="button"
            className="min-w-0 max-w-full break-words text-left text-base font-semibold text-[var(--pyre-creme)] after:absolute after:inset-0 hover:underline"
            aria-haspopup="dialog"
            onClick={onOpen}
          >
            {template.name}
          </button>
          <StatusBadge template={template} />
        </div>
        {template.description && (
          <p className="mt-1 line-clamp-2 break-words text-xs text-white/50">
            {template.description}
          </p>
        )}
      </div>
      <div className="relative z-10 flex items-center gap-2 self-start empty:hidden sm:self-center">
        <TemplateActions template={template} onDelete={onDelete} />
      </div>
    </article>
  );
}
