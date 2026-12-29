// The inventory changes one agent run proposed together — counts on items
// the list already has and new items for supplies it doesn't — as one table
// an admin settles in a click. Every row is edited in place (switch the item
// a count is on, change the number, say whether it is a count of what is on
// hand or a plus/minus on the stock, rename a new item or say where it is
// kept), unticked to leave it for later, or dismissed on its own; Approve
// applies every ticked row as it stands. One optional reason field beside
// Approve goes with whatever is decided next, and on touch a row swipes on
// its own: right approves just that row, left dismisses it (SwipeToDecide). Each row is approved on its own, so
// one that fails (an item deleted since, a name someone has just taken)
// stays here with its error while the rest go through.

import { useEffect, useMemo, useRef, useState } from 'react';
import { compactInputClass, goldButtonClass } from '@/components/admin/ui';
import { etStamp } from '@/lib/client/format';
import { formatQuantity } from '@/lib/inventory/rules';
import { inventoryItemHref } from '@/lib/inventory/types';
import { openAgentChat, useAgentChatAvailable } from '@/lib/pyre-agent/open-chat';
import type { PeopleNames } from '@/lib/sops/names';
import { personName } from '@/lib/sops/names';
import { inventoryPhase, orderInventoryChanges } from '@/lib/suggestions/inventory-order';
import {
  countView,
  currentPayload,
  INVENTORY_ITEM_LIMITS,
  type InventoryCountPayload,
  type InventoryCreatePayload,
  type InventoryReceivePayload,
  type InventorySuggestionKind,
  parsePayload,
  type SuggestionResultLink,
  type SuggestionView,
} from '@/lib/suggestions/types';
import { buttonClass } from '../ShiftNoteComposer';
import { CHIP_CLASS, SparkleIcon } from '../Signals';
import * as api from './client';
import {
  CountModeSwitch,
  countNotes,
  InventoryItemPicker,
  liveItem,
  QuantityInput,
  ReceiveFields,
  recountOn,
  StockChangeInput,
  stockDelta,
  useInventoryOptions,
  withChange,
} from './editors';
import { SwipeToDecide } from './SwipeToDecide';

type Draft = InventoryCountPayload | InventoryCreatePayload | InventoryReceivePayload;

const cellLabel = 'font-mono text-[10px] uppercase tracking-wide';

/** A row's stored payload in editor shape, or null when it can't be read as one. */
function editable(s: SuggestionView): Draft | null {
  const parsed = parsePayload(s.kind as InventorySuggestionKind, currentPayload(s));
  return parsed.ok ? parsed.value : null;
}

function isCount(s: SuggestionView): boolean {
  return s.kind === 'inventory.count';
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function InventoryBatch({
  suggestions,
  names,
  onChange,
  onDecided,
  inChat = false,
}: {
  /** The run's open inventory suggestions, in the order the agent sent them. */
  suggestions: SuggestionView[];
  names: PeopleNames;
  onChange: (next: SuggestionView, result?: SuggestionResultLink) => void;
  onDecided?: (next: SuggestionView) => void;
  /** Drawn inside the Pyre Agent chat itself, where "Chat about this" would point at itself. */
  inChat?: boolean;
}) {
  const { items, error: loadError } = useInventoryOptions();
  // Keyed on the rows and their saved copies, not the array's identity.
  const savedKey = suggestions.map((s) => `${s.id}@${s.edited_at ?? ''}`).join(',');
  // biome-ignore lint/correctness/useExhaustiveDependencies: savedKey stands for the rows
  const baselines = useMemo(
    () => Object.fromEntries(suggestions.map((s) => [s.id, editable(s)])),
    [savedKey]
  );
  const seen = useRef(baselines);
  const [drafts, setDrafts] = useState<Record<string, Draft | null>>(baselines);
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(suggestions.map((s) => s.id))
  );
  const [badText, setBadText] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const chatAvailable = useAgentChatAvailable();
  const canChat = chatAvailable && !inChat;
  // The same batch can be on the page under the chat; its field ids must not collide.
  const domId = (id: string) => (inChat ? `chat-${id}` : id);
  /** The optional reason, recorded on whatever is decided next. */
  const [note, setNote] = useState('');

  // A row whose saved copy changed (saved here or elsewhere) takes it as its
  // draft; the rest keep what the admin typed. Rows that left (decided) drop
  // out, and new ones come in ticked.
  useEffect(() => {
    const before = seen.current;
    seen.current = baselines;
    setDrafts((prev) => {
      const next: Record<string, Draft | null> = {};
      for (const [id, saved] of Object.entries(baselines)) {
        next[id] = id in prev && same(before[id], saved) ? prev[id] : saved;
      }
      return next;
    });
    setSelected((prev) => {
      const next = new Set<string>();
      for (const id of Object.keys(baselines)) if (prev.has(id) || !(id in before)) next.add(id);
      return next;
    });
  }, [baselines]);

  const setDraft = (id: string, next: Draft) => setDrafts((prev) => ({ ...prev, [id]: next }));
  const setValid = (id: string, valid: boolean) =>
    setBadText((prev) => {
      const next = new Set(prev);
      if (valid) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // A change read from a note written before the item's last hard count may
  // already be in that count: it starts unticked, once, when the list (and
  // so the item as it stands) is in. The admin can tick it back.
  const unticked = useRef(new Set<string>());
  useEffect(() => {
    if (!items) return;
    const stale = suggestions.filter((s) => {
      if (!isCount(s) || unticked.current.has(s.id)) return false;
      const saved = baselines[s.id] as InventoryCountPayload | null;
      if (!saved || saved.change === null) return false;
      return countView(saved, liveItem(items, saved.itemId)).countedSince;
    });
    if (stale.length === 0) return;
    for (const s of stale) unticked.current.add(s.id);
    setSelected((prev) => {
      const next = new Set(prev);
      for (const s of stale) next.delete(s.id);
      return next;
    });
  }, [items, suggestions, baselines]);

  const rowCheck = (s: SuggestionView) => {
    if (badText.has(s.id)) return { ok: false as const, error: 'Fix the number first' };
    const parsed = parsePayload(s.kind as InventorySuggestionKind, drafts[s.id]);
    if (!parsed.ok) return parsed;
    // A minus the stock on record cannot cover would be refused on approval.
    if (isCount(s)) {
      const count = parsed.value as InventoryCountPayload;
      const view = countView(count, liveFor(s, count));
      const blocked = countNotes(count, view).blocked;
      if (blocked) return { ok: false as const, error: blocked };
    }
    return { ok: true as const, value: parsed.value };
  };

  const chosen = suggestions.filter((s) => selected.has(s.id) && s.status === 'pending');

  // The ticked rows are approved together, deliveries and counts first, then
  // what came in, then what went out (lib/suggestions/inventory-order). So a
  // row on an item an earlier row here also moves lands on what that row
  // leaves, not on the record: "250 accepted, 60 used" in one note is 10 →
  // 260 → 200, and the 60 never dips below zero.
  const landsOn: Record<string, number> = {};
  {
    const left = new Map<string, number>();
    const ordered = orderInventoryChanges(chosen, (s) => inventoryPhase(s.kind, drafts[s.id]));
    for (const s of ordered) {
      const draft = drafts[s.id];
      if (!draft) continue;
      if (s.kind === 'inventory_order.receive') {
        const delivery = draft as InventoryReceivePayload;
        if (!delivery.itemId) continue;
        const base = left.get(delivery.itemId) ?? liveItem(items, delivery.itemId)?.in_stock;
        if (base !== undefined) {
          left.set(delivery.itemId, Math.round((base + delivery.quantity) * 100) / 100);
        }
      } else if (isCount(s)) {
        const count = draft as InventoryCountPayload;
        const base =
          left.get(count.itemId) ??
          liveItem(items, count.itemId)?.in_stock ??
          count.previousInStock;
        if (base === null || base === undefined) continue;
        if (left.has(count.itemId)) landsOn[s.id] = base;
        left.set(
          count.itemId,
          count.change === null ? count.inStock : Math.round((base + count.change) * 100) / 100
        );
      }
    }
  }
  /** The item a count row lands on: as it stands, or as the rows before it here leave it. */
  function liveFor(s: SuggestionView, count: InventoryCountPayload) {
    const live = liveItem(items, count.itemId);
    const base = landsOn[s.id];
    if (base === undefined) return live;
    return {
      in_stock: base,
      last_counted_at: live ? live.last_counted_at : count.lastCountedAt,
      running: live ? live.running : count.running,
    };
  }
  const invalid = chosen.filter((s) => !rowCheck(s).ok);
  const dirty = suggestions.filter((s) => drafts[s.id] && !same(drafts[s.id], baselines[s.id]));
  const all = chosen.length === suggestions.length;

  const settle = (decided: SuggestionView, result?: SuggestionResultLink) => {
    const view = {
      ...decided,
      sourceChanged: suggestions.find((s) => s.id === decided.id)?.sourceChanged ?? false,
    };
    onChange(view, result);
    if (view.status === 'approved' || view.status === 'dismissed') onDecided?.(view);
  };

  const approve = async () => {
    // In the order they apply, since a long batch is sent in parts.
    const batch = orderInventoryChanges(
      chosen.flatMap((s) => {
        const check = rowCheck(s);
        return check.ok ? [{ id: s.id, kind: s.kind, payload: check.value }] : [];
      }),
      (row) => inventoryPhase(row.kind, row.payload)
    ).map(({ id, payload }) => ({ id, payload }));
    if (batch.length === 0) return;
    setBusy(true);
    setErrors({});
    try {
      const decisions = await api.approveMany(batch, note.trim());
      if (decisions.some((d) => d.ok)) setNote('');
      const failed: Record<string, string> = {};
      for (const d of decisions) {
        if (d.ok) settle(d.suggestion, d.result);
        else {
          failed[d.id] = d.error;
          if (d.suggestion) settle(d.suggestion);
        }
      }
      setErrors(failed);
      // New items are on the list now; the pickers read it afresh.
      api.forgetInventoryOptions();
    } catch (e) {
      setErrors(
        Object.fromEntries(
          batch.map((b) => [b.id, e instanceof Error ? e.message : 'Something went wrong'])
        )
      );
    } finally {
      setBusy(false);
    }
  };

  /** One row approved on its own (a swipe), as it stands in its editor. */
  const approveOne = async (s: SuggestionView) => {
    const check = rowCheck(s);
    if (!check.ok) return;
    setBusy(true);
    setErrors((prev) => {
      const { [s.id]: _cleared, ...rest } = prev;
      return rest;
    });
    try {
      const { suggestion, result } = await api.approve(s.id, check.value, note.trim());
      settle(suggestion, result);
      setNote('');
      api.forgetInventoryOptions();
    } catch (e) {
      if (e instanceof api.SuggestionError && e.suggestion) settle(e.suggestion);
      setErrors((prev) => ({
        ...prev,
        [s.id]: e instanceof Error ? e.message : 'Could not approve it',
      }));
    } finally {
      setBusy(false);
    }
  };

  const dismiss = async (id: string) => {
    setBusy(true);
    try {
      const { suggestion } = await api.dismiss(id, note.trim());
      settle(suggestion);
      setNote('');
    } catch (e) {
      setErrors((prev) => ({
        ...prev,
        [id]: e instanceof Error ? e.message : 'Could not dismiss it',
      }));
    } finally {
      setBusy(false);
    }
  };

  const saveEdits = async () => {
    setBusy(true);
    try {
      for (const s of dirty) {
        const check = rowCheck(s);
        if (!check.ok) continue;
        const { suggestion } = await api.saveEdit(s.id, check.value);
        settle(suggestion);
      }
    } catch (e) {
      setErrors({ batch: e instanceof Error ? e.message : 'Could not save the edits' });
    } finally {
      setBusy(false);
    }
  };

  // The agent reads the saved copies, so edits made here are saved first.
  const chat = async () => {
    if (dirty.length > 0) await saveEdits();
    const open = suggestions.filter((s) => s.status === 'pending');
    openAgentChat({
      suggestionIds: open.map((s) => s.id),
      label: `Inventory update: ${parts.join(', ')}`,
    });
  };

  // Every row of one run reads from the same note, so one credit line covers them.
  const credit = suggestions
    .map((s) => drafts[s.id])
    .find(
      (d): d is InventoryCountPayload | InventoryCreatePayload =>
        !!d && 'countedBy' in d && !!d.countedBy && d.inStock !== null
    );
  // A row is a change or a count as it stands in the editor, not as it was sent.
  const changes = suggestions.filter(
    (s) => isCount(s) && (drafts[s.id] as InventoryCountPayload | null)?.change != null
  ).length;
  const counts = suggestions.filter(isCount).length - changes;
  const deliveries = suggestions.filter((s) => s.kind === 'inventory_order.receive').length;
  const additions = suggestions.length - counts - changes - deliveries;
  const parts = [
    deliveries > 0 && `${deliveries} deliver${deliveries === 1 ? 'y' : 'ies'}`,
    counts > 0 && `${counts} count${counts === 1 ? '' : 's'}`,
    changes > 0 && `${changes} change${changes === 1 ? '' : 's'}`,
    additions > 0 && `${additions} new item${additions === 1 ? '' : 's'}`,
  ].filter((part): part is string => !!part);

  return (
    <div className="space-y-3 rounded border border-[var(--pyre-gold)]/25 bg-black/20 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <SparkleIcon className="text-[var(--pyre-gold)]" />
        <span className={`${CHIP_CLASS} border-emerald-400/40 bg-emerald-400/10 text-emerald-300`}>
          Inventory update
        </span>
        <span className="text-xs text-white/70">
          {parts.length > 2
            ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
            : parts.join(' and ')}
        </span>
      </div>

      <ul className="divide-y divide-white/10 rounded border border-white/10">
        {suggestions.map((s) => {
          const draft = drafts[s.id];
          const applying = s.status === 'applying';
          const error = errors[s.id] ?? s.error;
          const check = rowCheck(s);
          return (
            <li key={s.id}>
              <SwipeToDecide
                canApprove={!busy && !applying && check.ok}
                canDismiss={!busy && !applying}
                onApprove={() => void approveOne(s)}
                onDismiss={() => void dismiss(s.id)}
                className="space-y-1.5 px-2 py-2"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="checkbox"
                    aria-label="Include in the approval"
                    checked={selected.has(s.id)}
                    disabled={busy || applying}
                    onChange={() => toggle(s.id)}
                  />
                  {draft === null ? (
                    <span className="font-mono text-[10px] text-[var(--pyre-red)]">
                      This suggestion’s saved form can’t be read; dismiss it.
                    </span>
                  ) : s.kind === 'inventory_order.receive' ? (
                    <ReceiveFields
                      id={`batch-${domId(s.id)}-received`}
                      value={draft as InventoryReceivePayload}
                      disabled={busy || applying}
                      onChange={(next) => setDraft(s.id, next)}
                      onValidity={(valid) => setValid(s.id, valid)}
                    />
                  ) : isCount(s) ? (
                    <CountRow
                      id={domId(s.id)}
                      value={draft as InventoryCountPayload}
                      live={liveFor(s, draft as InventoryCountPayload)}
                      afterOthers={landsOn[s.id] !== undefined}
                      items={items}
                      disabled={busy || applying}
                      onChange={(next) => setDraft(s.id, next)}
                      onValidity={(valid) => setValid(s.id, valid)}
                    />
                  ) : (
                    <CreateRow
                      id={domId(s.id)}
                      value={draft as InventoryCreatePayload}
                      disabled={busy || applying}
                      onChange={(next) => setDraft(s.id, next)}
                      onValidity={(valid) => setValid(s.id, valid)}
                    />
                  )}
                  <button
                    type="button"
                    className="ml-auto font-mono text-[10px] uppercase tracking-wide text-white/40 hover:text-white"
                    disabled={busy || applying}
                    onClick={() => void dismiss(s.id)}
                  >
                    Dismiss
                  </button>
                </div>
                {s.rationale && (
                  <p className="pl-6 text-[11px] italic text-white/50">{s.rationale}</p>
                )}
                {!check.ok && selected.has(s.id) && draft && (
                  <p className="pl-6 font-mono text-[10px] text-[var(--pyre-red)]">{check.error}</p>
                )}
                {error && (
                  <p className="ml-6 rounded border border-[var(--pyre-red)]/40 bg-[var(--pyre-red)]/10 px-2 py-1 font-mono text-[10px] text-[var(--pyre-red)]">
                    {error}
                  </p>
                )}
              </SwipeToDecide>
            </li>
          );
        })}
      </ul>

      {loadError && (
        <p className="font-mono text-[10px] text-[var(--pyre-red)]">
          Couldn’t load the inventory to switch items ({loadError}).
        </p>
      )}
      {errors.batch && (
        <p className="font-mono text-[10px] text-[var(--pyre-red)]">{errors.batch}</p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label="Reason"
          className={`${compactInputClass} w-full sm:w-auto sm:min-w-48 sm:flex-1`}
          placeholder="Reason (optional, the agent reads this next time)"
          value={note}
          maxLength={1000}
          disabled={busy}
          onChange={(e) => setNote(e.target.value)}
        />
        <button
          type="button"
          className={goldButtonClass}
          disabled={busy || chosen.length === 0 || invalid.length > 0}
          onClick={() => void approve()}
        >
          {busy
            ? 'Approving…'
            : all
              ? `Approve all ${chosen.length}`
              : `Approve ${chosen.length} selected`}
        </button>
        {dirty.length > 0 && (
          <button
            type="button"
            className={buttonClass}
            disabled={busy}
            onClick={() => void saveEdits()}
          >
            Save edits for later
          </button>
        )}
        {canChat && (
          <button
            type="button"
            className={buttonClass}
            disabled={busy}
            title="Tell Pyre Agent what should change; it revises these rows"
            onClick={() => void chat()}
          >
            Chat about this
          </button>
        )}
        {invalid.length > 0 && (
          <span className="font-mono text-[10px] text-[var(--pyre-red)]">
            {invalid.length === 1 ? 'One row needs' : `${invalid.length} rows need`} fixing or
            unticking first.
          </span>
        )}
      </div>
      <p className="font-mono text-[10px] text-white/40">
        {credit?.countedBy
          ? `${changes > 0 ? (counts > 0 ? 'Counts and changes' : 'Changes') : 'Counts'} are recorded as ${personName(credit.countedBy, names)}'s${
              credit.countedAt ? `, on ${etStamp(credit.countedAt)}` : ''
            }.`
          : ''}
        {changes > 0 &&
          ' A change is applied to the stock as it stands when you approve, and leaves last counted as it is.'}
        {additions > 0 && ' New items are added as yours.'}
        {deliveries > 0 && ' Deliveries are added to stock and marked in on their orders.'} Unticked
        rows stay here for later.
      </p>
    </div>
  );
}

function CountRow({
  id,
  value,
  live,
  afterOthers,
  items,
  disabled,
  onChange,
  onValidity,
}: {
  id: string;
  value: InventoryCountPayload;
  /** The item as this row finds it. */
  live: Parameters<typeof countView>[1];
  /** Another ticked row here moves the item first, so this one lands on what it leaves. */
  afterOthers: boolean;
  items: ReturnType<typeof useInventoryOptions>['items'];
  disabled: boolean;
  onChange: (next: InventoryCountPayload) => void;
  onValidity: (valid: boolean) => void;
}) {
  // Against the item as it stands now, not as it stood when this was sent.
  const view = countView(value, live);
  const notes = countNotes(value, view);
  const delta = value.change === null ? stockDelta(view.base, value.inStock) : null;
  const warnings = [notes.short, notes.replaces, notes.countedSince].filter(
    (note): note is string => !!note
  );
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
      <CountModeSwitch
        value={value}
        base={view.base}
        disabled={disabled}
        onChange={(next) => {
          onValidity(true);
          onChange(next);
        }}
      />
      <InventoryItemPicker
        id={`batch-${id}-item`}
        className="min-w-0 max-w-full flex-1 sm:max-w-64"
        value={value}
        items={items}
        disabled={disabled}
        onPick={(item) => onChange(recountOn(value, item))}
      />
      <span className="font-mono text-[10px] text-white/40">
        <a
          href={inventoryItemHref(value.itemId)}
          className="underline decoration-white/20 hover:text-white"
        >
          {view.base === null
            ? 'on record'
            : `${formatQuantity(view.base)} ${afterOthers ? 'after the rows before it' : 'on record'}`}
        </a>
        {value.change === null && ' →'}
      </span>
      {value.change !== null ? (
        <>
          <StockChangeInput
            id={`batch-${id}-count`}
            label="Change"
            className="w-20"
            value={value.change}
            disabled={disabled}
            onValidity={onValidity}
            onChange={(next) => onChange(withChange(value, next, view.base))}
          />
          {view.total !== null && (
            <span
              className={`font-mono text-xs ${view.belowZero ? 'text-[var(--pyre-gold)]' : 'text-white/60'}`}
            >
              → {formatQuantity(view.total)}
            </span>
          )}
        </>
      ) : (
        <>
          <QuantityInput
            id={`batch-${id}-count`}
            label="In stock"
            className="w-20"
            value={value.inStock}
            disabled={disabled}
            onValidity={onValidity}
            onChange={(next) => {
              if (next !== null) onChange({ ...value, inStock: next, change: null });
              else onValidity(false);
            }}
          />
          {delta && <span className="font-mono text-xs text-white/60">{delta}</span>}
          {!delta && view.base !== null && value.inStock === view.base && (
            <span className="font-mono text-xs text-white/40">same, recounted</span>
          )}
        </>
      )}
      {warnings.map((note) => (
        <span key={note} className="basis-full font-mono text-[10px] text-[var(--pyre-gold)]">
          {note}
        </span>
      ))}
    </div>
  );
}

function CreateRow({
  id,
  value,
  disabled,
  onChange,
  onValidity,
}: {
  id: string;
  value: InventoryCreatePayload;
  disabled: boolean;
  onChange: (next: InventoryCreatePayload) => void;
  onValidity: (valid: boolean) => void;
}) {
  const set = (patch: Partial<InventoryCreatePayload>) => onChange({ ...value, ...patch });
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
      <span className={`${cellLabel} text-emerald-300/80`}>New item</span>
      <input
        aria-label="Name"
        className={`${compactInputClass} min-w-0 flex-1 sm:max-w-64`}
        value={value.name}
        maxLength={INVENTORY_ITEM_LIMITS.name}
        disabled={disabled}
        onChange={(e) => set({ name: e.target.value })}
      />
      <input
        aria-label="Category"
        placeholder="category"
        className={`${compactInputClass} w-28`}
        value={value.category ?? ''}
        maxLength={INVENTORY_ITEM_LIMITS.category}
        disabled={disabled}
        onChange={(e) => set({ category: e.target.value })}
      />
      <input
        aria-label="Kept at"
        placeholder="kept at"
        className={`${compactInputClass} w-28`}
        value={value.location ?? ''}
        maxLength={INVENTORY_ITEM_LIMITS.location}
        disabled={disabled}
        onChange={(e) => set({ location: e.target.value })}
      />
      <QuantityInput
        id={`batch-${id}-count`}
        label="In stock"
        placeholder="count"
        className="w-20"
        value={value.inStock}
        disabled={disabled}
        onValidity={onValidity}
        onChange={(inStock) => set({ inStock })}
      />
    </div>
  );
}
