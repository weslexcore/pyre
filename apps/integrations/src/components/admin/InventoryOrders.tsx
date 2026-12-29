// Inventory orders (/admin/inventory/orders): what has been ordered from
// vendors and what of it has come in. Each order is a card with its lines;
// a delivery is marked in line by line ("Received", with how many came), or
// all at once ("Everything arrived"), and every one adds to the item's
// stock with a row in its history. A delivery entered by mistake can be
// taken back. Anyone with the inventory page receives; inventory:manage
// places, edits, cancels and deletes orders. /api/admin/inventory-orders and
// /api/admin/inventory-order-receipts are the security boundary.
//
// Links: ?order=<id> opens on an order; ?new=1&item=<id> starts a new order
// with that item on it (the inventory list's Order button).

import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { buttonClass, goldButtonClass, iconButtonClass } from '@/components/admin/ui';
import { sendJson } from '@/lib/client/api';
import { useCachedJson } from '@/lib/client/cachedJson';
import { etStamp } from '@/lib/client/format';
import {
  inView,
  listOrders,
  ORDER_VIEW_LABELS,
  ORDER_VIEWS,
  type OrderView,
  orderDate,
  ordersPrintHref,
} from '@/lib/inventory/order-list';
import {
  INVENTORY_ORDERS_API,
  INVENTORY_RECEIPTS_API,
  isOpenStatus,
  lineProgress,
  lineRemaining,
  lineState,
  ORDER_LIMITS,
  ORDER_STATUS_LABELS,
  type Order,
  type OrderLine,
  type OrderPatchInput,
  type OrderStatus,
  type OrdersResponse,
  orderLabel,
  orderTotalCents,
} from '@/lib/inventory/orders';
import {
  formatCents,
  formatQuantity,
  isLow,
  parseDollars,
  parseQuantity,
} from '@/lib/inventory/rules';
import {
  INVENTORY_API,
  type InventoryResponse,
  type InventoryRow,
  inventoryItemHref,
} from '@/lib/inventory/types';
import { personName } from '@/lib/sops/names';
import {
  BanIcon,
  CheckAllIcon,
  CheckIcon,
  EditIcon,
  PlusIcon,
  PrintIcon,
  RefreshIcon,
  TrashIcon,
} from './ChatIcons';
import { CloseButton } from './CloseButton';
import { ErrorBanner } from './ErrorBanner';
import { FilterMenu, type FilterOption } from './FilterMenu';
import { IconTip } from './IconTip';
import { Modal, modalPanelClass } from './Modal';
import { SearchToolbar } from './SearchToolbar';

const STATUS_CLASS: Record<OrderStatus, string> = {
  ordered: 'border-sky-400/40 bg-sky-400/10 text-sky-300',
  partial: 'border-amber-400/40 bg-amber-400/10 text-amber-300',
  received: 'border-emerald-400/40 bg-emerald-400/10 text-emerald-300',
  cancelled: 'border-white/20 bg-white/5 text-white/50',
};

const pillClass = 'rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide';
// Fields a phone can use: 16px text (iOS zooms the page into anything
// smaller) and a taller tap target, back to the compact size from sm up.
const fieldClass =
  'rounded border border-white/10 bg-white/5 px-3 py-2.5 text-base text-[var(--pyre-creme)] placeholder-white/30 focus:border-white/30 focus:outline-none sm:py-1.5 sm:text-sm';
const selectFieldClass =
  'rounded border border-white/10 bg-white/5 px-2 py-2.5 text-base text-[var(--pyre-creme)] focus:border-white/30 focus:outline-none sm:py-1.5 sm:text-sm [&>option]:bg-[var(--pyre-black)]';
const microLabel = 'font-mono text-[10px] uppercase tracking-wide text-white/50';

/** Every vendor the list or a past order names, once each, A to Z. */
function knownVendors(items: InventoryRow[], orders: Order[]): string[] {
  const seen = new Map<string, string>();
  for (const v of [...items.map((i) => i.vendor), ...orders.map((o) => o.vendor)]) {
    const name = v?.trim();
    if (name && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

/** ?order= / ?new= / ?item= from a link, read once and dropped. */
function takeLinkParams(): { order: string | null; newWith: string | null; isNew: boolean } {
  if (typeof window === 'undefined') return { order: null, newWith: null, isNew: false };
  const url = new URL(window.location.href);
  const order = url.searchParams.get('order');
  const isNew = url.searchParams.get('new') === '1';
  const newWith = url.searchParams.get('item');
  if (order || isNew || newWith) {
    for (const key of ['order', 'new', 'item']) url.searchParams.delete(key);
    window.history.replaceState(null, '', url.toString());
  }
  return { order, newWith, isNew };
}

export function InventoryOrders() {
  const { data, error, loading, setData } = useCachedJson<OrdersResponse>(
    `${INVENTORY_ORDERS_API}?status=all`,
    { freshMs: 0 }
  );
  const inventory = useCachedJson<InventoryResponse>(INVENTORY_API);
  const [view, setView] = useState<OrderView>('open');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<{ order: Order | null; seedItem: string | null } | null>(
    null
  );
  const [highlight, setHighlight] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  useEffect(() => {
    const link = takeLinkParams();
    if (link.order) {
      setHighlight(link.order);
      setView('all');
    }
    if (link.isNew || link.newWith) setEditing({ order: null, seedItem: link.newWith });
  }, []);

  useEffect(() => {
    if (!highlight || !data) return;
    document.getElementById(`order-${highlight}`)?.scrollIntoView({ block: 'center' });
  }, [highlight, data]);

  const orders = data?.orders ?? [];
  const shown = useMemo(() => listOrders(orders, { view, search }), [orders, view, search]);
  const views: FilterOption<OrderView>[] = ORDER_VIEWS.map((value) => ({
    value,
    label: ORDER_VIEW_LABELS[value],
    count: orders.filter((o) => inView(o, value)).length,
  }));

  if (loading) return <p className="text-sm text-white/50">Loading orders…</p>;
  if (error || !data) return <ErrorBanner>{error ?? 'Could not load orders'}</ErrorBanner>;
  const { canManage, people } = data;

  /** Put an order the server sent back in place (or at the top, when new). */
  const accept = (order: Order, more?: Record<string, string>) => {
    setData((prev) => {
      if (!prev) return prev;
      const exists = prev.orders.some((o) => o.id === order.id);
      return {
        ...prev,
        people: { ...prev.people, ...(more ?? {}) },
        orders: exists
          ? prev.orders.map((o) => (o.id === order.id ? order : o))
          : [order, ...prev.orders],
      };
    });
    // Stock moved: the inventory list re-reads it.
    void inventory.reload();
  };

  const remove = (id: string) =>
    setData((prev) => (prev ? { ...prev, orders: prev.orders.filter((o) => o.id !== id) } : prev));

  return (
    <div className="space-y-3">
      <SearchToolbar
        label="Search orders"
        value={search}
        onChange={setSearch}
        summary={
          <p role="status">
            {ORDER_VIEW_LABELS[view]}: {shown.length === 1 ? '1 order' : `${shown.length} orders`}
          </p>
        }
        filter={<FilterMenu options={views} value={view} usual="open" onChange={setView} />}
      >
        {shown.length > 0 && (
          <IconTip label="Print orders">
            <a
              href={ordersPrintHref({ view, search })}
              target="_blank"
              rel="noopener"
              className={iconButtonClass}
              aria-label="Print orders"
            >
              <PrintIcon />
            </a>
          </IconTip>
        )}
        {canManage && (
          <IconTip label="New order">
            <button
              type="button"
              className={`${iconButtonClass} !border-[var(--pyre-gold)]/40 !bg-[var(--pyre-gold)]/10 !text-[var(--pyre-gold)] hover:!border-[var(--pyre-gold)]`}
              aria-label="New order"
              onClick={() => setEditing({ order: null, seedItem: null })}
            >
              <PlusIcon />
            </button>
          </IconTip>
        )}
      </SearchToolbar>

      {banner && <ErrorBanner>{banner}</ErrorBanner>}

      {shown.length === 0 ? (
        <p className="rounded border border-white/10 bg-white/[0.03] p-4 text-sm text-white/60">
          {orders.length === 0
            ? canManage
              ? 'No orders yet. Press the plus button when you place one, and mark it received when it arrives — what comes in is added to stock.'
              : 'No orders yet. Someone who manages inventory enters them; you can mark deliveries in when they arrive.'
            : 'No orders here.'}
        </p>
      ) : (
        <ul className="space-y-3">
          {shown.map((order) => (
            <OrderCard
              key={order.id}
              order={order}
              people={people}
              canManage={canManage}
              highlighted={highlight === order.id}
              onChanged={accept}
              onDeleted={() => remove(order.id)}
              onEdit={() => setEditing({ order, seedItem: null })}
              onError={setBanner}
            />
          ))}
        </ul>
      )}

      {editing && (
        <OrderEditor
          order={editing.order}
          seedItem={editing.seedItem}
          items={inventory.data?.items ?? null}
          vendors={knownVendors(inventory.data?.items ?? [], data?.orders ?? [])}
          onClose={() => setEditing(null)}
          onSaved={(order, more) => {
            accept(order, more);
            setEditing(null);
            setHighlight(order.id);
            if (!inView(order, view)) setView('all');
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// One order
// ---------------------------------------------------------------------------

function OrderCard({
  order,
  people,
  canManage,
  highlighted,
  onChanged,
  onDeleted,
  onEdit,
  onError,
}: {
  order: Order;
  people: Record<string, string>;
  canManage: boolean;
  highlighted: boolean;
  onChanged: (order: Order, people?: Record<string, string>) => void;
  onDeleted: () => void;
  onEdit: () => void;
  onError: (message: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const total = orderTotalCents(order);
  const open = isOpenStatus(order.status);
  const delivered = order.lines.some((l) => l.receipts.length > 0);
  const waiting = order.lines.filter((l) => lineRemaining(l) > 0);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    onError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  const receive = (receipts: { lineId: string; quantity: number | null }[] | null) =>
    run(async () => {
      const body = receipts ? { receipts } : { orderId: order.id };
      const res = await sendJson<{ order: Order; people: Record<string, string> }>(
        INVENTORY_RECEIPTS_API,
        'POST',
        body
      );
      onChanged(res.order, res.people);
    });

  const patch = (body: OrderPatchInput) =>
    run(async () => {
      const res = await sendJson<{ order: Order; people: Record<string, string> }>(
        `${INVENTORY_ORDERS_API}?id=${order.id}`,
        'PATCH',
        body
      );
      onChanged(res.order, res.people);
    });

  const undo = (receiptId: string) =>
    run(async () => {
      const res = await sendJson<{ order: Order; people: Record<string, string> }>(
        `${INVENTORY_RECEIPTS_API}?id=${receiptId}`,
        'DELETE'
      );
      onChanged(res.order, res.people);
    });

  const destroy = () =>
    run(async () => {
      if (!window.confirm(`Delete the order ${orderLabel(order)}? This can't be undone.`)) return;
      await sendJson(`${INVENTORY_ORDERS_API}?id=${order.id}`, 'DELETE');
      onDeleted();
    });

  return (
    <li
      id={`order-${order.id}`}
      className={`rounded border bg-white/[0.03] p-3 sm:p-4 ${
        highlighted ? 'border-[var(--pyre-gold)]/60' : 'border-white/10'
      }`}
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="break-words text-base font-semibold text-[var(--pyre-creme)]">
              {orderLabel(order)}
            </h2>
            <span className={`${pillClass} ${STATUS_CLASS[order.status]}`}>
              {ORDER_STATUS_LABELS[order.status]}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-white/50">
            Ordered {orderDate(order.ordered_on)} by {personName(order.created_by, people)}
            {order.expected_on && open && ` · expected ${orderDate(order.expected_on)}`}
            {total != null && ` · ${formatCents(total)}`}
            {order.reference && /^https?:\/\//i.test(order.reference) && (
              <>
                {' · '}
                <a
                  href={order.reference}
                  target="_blank"
                  rel="noreferrer"
                  className="underline decoration-white/20 hover:text-white"
                >
                  tracking ↗
                </a>
              </>
            )}
          </p>
          {order.note && (
            <p className="mt-1 whitespace-pre-wrap break-words text-sm text-white/70">
              {order.note}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2 sm:shrink-0 sm:justify-end">
          {open && waiting.length > 0 && (
            <ActionButton
              label="Everything arrived"
              tip="Everything arrived: add all that's still to come to stock"
              tone="gold"
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm("Mark everything still to come as arrived? It's added to stock.")
                ) {
                  void receive(null);
                }
              }}
            >
              <CheckAllIcon />
            </ActionButton>
          )}
          {canManage && (
            <ActionButton label="Edit order" disabled={busy} onClick={onEdit}>
              <EditIcon />
            </ActionButton>
          )}
          {canManage && open && (
            <ActionButton
              label="Cancel order"
              disabled={busy}
              onClick={() => {
                if (window.confirm('Cancel everything on this order that has not arrived?')) {
                  void patch({ cancel: true });
                }
              }}
            >
              <BanIcon />
            </ActionButton>
          )}
          {canManage && !delivered && (
            <ActionButton label="Delete order" tone="danger" disabled={busy} onClick={destroy}>
              <TrashIcon />
            </ActionButton>
          )}
        </div>
      </div>

      <ul className="mt-3 divide-y divide-white/5 rounded border border-white/10">
        {order.lines.map((line) => (
          <LineRow
            key={line.id}
            line={line}
            people={people}
            canManage={canManage}
            busy={busy}
            onReceive={(quantity) => void receive([{ lineId: line.id, quantity }])}
            onCancel={(cancelled) => void patch({ updateLines: [{ id: line.id, cancelled }] })}
            onUndo={(receiptId) => {
              if (window.confirm('Take this delivery back? It comes off the stock again.')) {
                void undo(receiptId);
              }
            }}
          />
        ))}
      </ul>
      {error && <ErrorBanner className="mt-2">{error}</ErrorBanner>}
    </li>
  );
}

const ACTION_TONES = {
  plain: '',
  gold: '!border-[var(--pyre-gold)]/40 !bg-[var(--pyre-gold)]/10 !text-[var(--pyre-gold)] hover:!border-[var(--pyre-gold)]',
  danger: 'hover:!border-[var(--pyre-red)]/60 hover:!text-[var(--pyre-red)]',
};

/** An icon button on an order or one of its lines, named on hover. */
function ActionButton({
  label,
  tip = label,
  tone = 'plain',
  disabled,
  onClick,
  children,
}: {
  label: string;
  /** What the hover says, when it's more than the name. */
  tip?: string;
  tone?: keyof typeof ACTION_TONES;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <IconTip label={tip}>
      <button
        type="button"
        className={`${iconButtonClass} ${ACTION_TONES[tone]}`}
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
      >
        {children}
      </button>
    </IconTip>
  );
}

function LineRow({
  line,
  people,
  canManage,
  busy,
  onReceive,
  onCancel,
  onUndo,
}: {
  line: OrderLine;
  people: Record<string, string>;
  canManage: boolean;
  busy: boolean;
  onReceive: (quantity: number) => void;
  onCancel: (cancelled: boolean) => void;
  onUndo: (receiptId: string) => void;
}) {
  const remaining = lineRemaining(line);
  const state = lineState(line);
  const [receiving, setReceiving] = useState(false);
  const [amount, setAmount] = useState(formatQuantity(remaining));
  const [bad, setBad] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (receiving) inputRef.current?.select();
  }, [receiving]);

  const submit = () => {
    const n = parseQuantity(amount);
    if (n == null || n <= 0) return setBad(true);
    setReceiving(false);
    onReceive(n);
  };

  return (
    <li className="space-y-2 px-3 py-2.5">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            {line.item_id ? (
              <a
                href={inventoryItemHref(line.item_id)}
                className={`break-words text-sm underline decoration-white/20 hover:text-white ${
                  state === 'cancelled' ? 'text-white/40 line-through' : 'text-[var(--pyre-creme)]'
                }`}
              >
                {line.item_name}
              </a>
            ) : (
              <span
                className={`break-words text-sm ${state === 'cancelled' ? 'text-white/40 line-through' : 'text-[var(--pyre-creme)]'}`}
                title="Not on the inventory list: its delivery is tracked here, without stock"
              >
                {line.item_name}
              </span>
            )}
            {!line.item_id && (
              <span className="font-mono text-[10px] uppercase tracking-wide text-white/40">
                not stocked
              </span>
            )}
          </div>
          <p className="mt-0.5 font-mono text-xs text-white/50">
            {formatQuantity(line.quantity)} ordered
            {line.unit_cost_cents != null && ` · ${formatCents(line.unit_cost_cents)} each`}
            {' · '}
            <span
              className={
                state === 'received'
                  ? 'text-emerald-300'
                  : state === 'partial'
                    ? 'text-amber-300'
                    : 'text-white/50'
              }
            >
              {lineProgress(line)}
            </span>
          </p>
        </div>
        {((remaining > 0 && !receiving) || (canManage && state !== 'received')) && (
          <div className="flex shrink-0 items-center gap-2">
            {remaining > 0 && !receiving && (
              <ActionButton
                label="Received"
                tip="Received: say how many arrived"
                disabled={busy}
                onClick={() => {
                  setAmount(formatQuantity(remaining));
                  setBad(false);
                  setReceiving(true);
                }}
              >
                <CheckIcon />
              </ActionButton>
            )}
            {canManage && state !== 'received' && (
              <ActionButton
                label={line.cancelled ? 'Un-cancel line' : 'Cancel line'}
                tip={
                  line.cancelled
                    ? 'Un-cancel line: expect the rest again'
                    : 'Cancel line: the rest will not come'
                }
                disabled={busy}
                onClick={() => onCancel(!line.cancelled)}
              >
                {line.cancelled ? <RefreshIcon /> : <BanIcon />}
              </ActionButton>
            )}
          </div>
        )}
      </div>
      {receiving && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <label className={microLabel} htmlFor={`receive-${line.id}`}>
            How many arrived
          </label>
          <input
            id={`receive-${line.id}`}
            ref={inputRef}
            inputMode="decimal"
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value);
              setBad(false);
            }}
            className={`${fieldClass} w-24`}
          />
          <button type="submit" className={goldButtonClass} disabled={busy}>
            {line.item_id ? 'Add to stock' : 'Mark received'}
          </button>
          <button type="button" className={buttonClass} onClick={() => setReceiving(false)}>
            Never mind
          </button>
          {bad && (
            <span className="font-mono text-[10px] text-[var(--pyre-red)]">
              Enter a number more than 0
            </span>
          )}
        </form>
      )}
      {line.receipts.length > 0 && (
        <ul className="space-y-0.5 pl-1">
          {line.receipts.map((r) => (
            <li
              key={r.id}
              className="flex flex-wrap items-center gap-x-2 font-mono text-[10px] text-white/50"
            >
              <span>
                +{formatQuantity(r.quantity)} received by {personName(r.received_by, people)},{' '}
                {etStamp(r.received_at)}
                {r.suggestion_id && ' · from a shift note'}
              </span>
              <button
                type="button"
                className="py-1 uppercase tracking-wide text-white/30 hover:text-white"
                disabled={busy}
                onClick={() => onUndo(r.id)}
              >
                Undo
              </button>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

// ---------------------------------------------------------------------------
// Placing or editing an order
// ---------------------------------------------------------------------------

interface DraftLine {
  /** The saved line, when editing one; null for a new line. */
  id: string | null;
  itemId: string;
  /**
   * Not an item on the list (a new fire pit): named here, tracked on the
   * order, and receiving it moves no stock.
   */
  custom: boolean;
  name: string;
  quantity: string;
  cost: string;
  /** Something has arrived on it: it can't be removed or moved to another item. */
  locked: boolean;
}

/** The item picker's choice for something the list does not track. */
const NOT_LISTED = '__not-listed';

function draftLine(item: InventoryRow | undefined, itemId: string): DraftLine {
  const suggested = item?.reorder_at != null ? Math.max(item.reorder_at * 2 - item.in_stock, 1) : 1;
  return {
    id: null,
    itemId,
    custom: false,
    name: '',
    quantity: formatQuantity(suggested),
    cost: item?.unit_cost_cents == null ? '' : (item.unit_cost_cents / 100).toFixed(2),
    locked: false,
  };
}

/** A row nothing was picked or named on: skipped when saving, replaced when adding. */
function isBlank(line: DraftLine): boolean {
  return !line.id && (line.custom ? !line.name.trim() : !line.itemId);
}

/** The vendor picker's choice for typing in a vendor not seen before. */
const NEW_VENDOR = '__new-vendor';

/** A line to send: an item on the list, or something named that the list does not track. */
function newLine(line: DraftLine, quantity: number, cost: number | null) {
  return line.custom
    ? { itemId: null, name: line.name.trim(), quantity, unitCostCents: cost }
    : { itemId: line.itemId, quantity, unitCostCents: cost };
}

function OrderEditor({
  order,
  seedItem,
  items,
  vendors,
  onClose,
  onSaved,
}: {
  order: Order | null;
  seedItem: string | null;
  items: InventoryRow[] | null;
  /** Vendors the list and past orders name, for the vendor picker. */
  vendors: string[];
  onClose: () => void;
  onSaved: (order: Order, people: Record<string, string>) => void;
}) {
  const id = useId();
  const firstRef = useRef<HTMLSelectElement>(null);
  const newVendorRef = useRef<HTMLInputElement>(null);
  const byId = useMemo(() => new Map((items ?? []).map((i) => [i.id, i])), [items]);
  const [vendor, setVendor] = useState(order?.vendor ?? '');
  // Typing a vendor the picker does not list yet.
  const [typingVendor, setTypingVendor] = useState(false);
  const vendorOptions = useMemo(() => {
    const current = (order?.vendor ?? '').trim();
    return current && !vendors.some((v) => v.toLowerCase() === current.toLowerCase())
      ? [...vendors, current].sort((a, b) => a.localeCompare(b))
      : vendors;
  }, [vendors, order]);
  useEffect(() => {
    if (typingVendor) newVendorRef.current?.focus();
  }, [typingVendor]);
  const [reference, setReference] = useState(order?.reference ?? '');
  const [orderedOn, setOrderedOn] = useState(order?.ordered_on ?? '');
  const [expectedOn, setExpectedOn] = useState(order?.expected_on ?? '');
  const [note, setNote] = useState(order?.note ?? '');
  const [lines, setLines] = useState<DraftLine[]>(() =>
    order
      ? order.lines.map((l) => ({
          id: l.id,
          itemId: l.item_id ?? '',
          custom: !l.item_id,
          name: l.item_name,
          quantity: formatQuantity(l.quantity),
          cost: l.unit_cost_cents == null ? '' : (l.unit_cost_cents / 100).toFixed(2),
          locked: l.receipts.length > 0,
        }))
      : []
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // A new order opened from an item starts with it (and its vendor) once the list is in.
  const seeded = useRef(false);
  useEffect(() => {
    if (order || seeded.current || !items) return;
    seeded.current = true;
    const item = seedItem ? byId.get(seedItem) : undefined;
    if (item) {
      setLines([draftLine(item, item.id)]);
      if (item.vendor) setVendor(item.vendor);
    } else setLines([{ ...draftLine(undefined, ''), quantity: '' }]);
  }, [items, order, seedItem, byId]);

  const active = (items ?? []).filter((i) => i.active);
  const used = new Set(lines.map((l) => l.itemId));
  // Items that need re-ordering and are not on the order yet — from this
  // vendor when one is given.
  const lowToAdd = active.filter(
    (i) =>
      isLow(i) &&
      !used.has(i.id) &&
      (!vendor.trim() || (i.vendor ?? '').toLowerCase() === vendor.trim().toLowerCase())
  );

  const set = (index: number, patch: Partial<DraftLine>) =>
    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, ...patch } : l)));

  const save = async () => {
    setError(null);
    const parsed: { line: DraftLine; quantity: number; cost: number | null }[] = [];
    for (const line of lines) {
      // A row left empty is skipped, not an error.
      if (isBlank(line)) continue;
      const quantity = parseQuantity(line.quantity);
      if (quantity == null || quantity <= 0) {
        const name = line.custom ? line.name.trim() : byId.get(line.itemId)?.name;
        return setError(`Enter how many of ${name ?? 'each item'} to order`);
      }
      let cost: number | null = null;
      if (line.cost.trim()) {
        cost = parseDollars(line.cost);
        if (cost == null) return setError(`${line.cost} isn't a price`);
      }
      parsed.push({ line, quantity, cost });
    }
    if (parsed.length === 0) return setError('Add at least one item');
    const fields = {
      vendor: vendor.trim() || null,
      reference: reference.trim() || null,
      note: note.trim() || null,
      expectedOn: expectedOn || null,
      ...(orderedOn ? { orderedOn } : {}),
    };
    setBusy(true);
    try {
      let res: { order: Order; people: Record<string, string> };
      if (!order) {
        res = await sendJson(INVENTORY_ORDERS_API, 'POST', {
          ...fields,
          lines: parsed.map((p) => newLine(p.line, p.quantity, p.cost)),
        });
      } else {
        const kept = new Set(parsed.map((p) => p.line.id).filter(Boolean));
        const body: OrderPatchInput = {
          ...fields,
          addLines: parsed
            .filter((p) => !p.line.id)
            .map((p) => newLine(p.line, p.quantity, p.cost)),
          updateLines: parsed.flatMap((p) => {
            const saved = order.lines.find((l) => l.id === p.line.id);
            if (!saved) return [];
            if (saved.quantity === p.quantity && saved.unit_cost_cents === p.cost) return [];
            return [{ id: saved.id, quantity: p.quantity, unitCostCents: p.cost }];
          }),
          removeLines: order.lines.filter((l) => !kept.has(l.id)).map((l) => l.id),
        };
        res = await sendJson(`${INVENTORY_ORDERS_API}?id=${order.id}`, 'PATCH', body);
      }
      onSaved(res.order, res.people);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the order');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      labelledBy={id}
      onClose={onClose}
      initialFocus={firstRef}
      panelClassName={`${modalPanelClass} flex max-h-[90vh] w-full max-w-2xl flex-col overflow-y-auto p-4 sm:p-5`}
    >
      <div className="mb-3 flex items-start justify-between gap-3">
        <h2 id={id} className="text-lg font-semibold text-[var(--pyre-creme)]">
          {order ? `Edit ${orderLabel(order)}` : 'New order'}
        </h2>
        <CloseButton onClick={onClose} />
      </div>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="block">
            <label className={microLabel} htmlFor={`${id}-vendor`}>
              Vendor
            </label>
            {typingVendor ? (
              <div className="mt-1 flex items-center gap-2">
                <input
                  id={`${id}-vendor`}
                  ref={newVendorRef}
                  value={vendor}
                  maxLength={ORDER_LIMITS.vendor}
                  placeholder="New vendor's name"
                  autoCapitalize="words"
                  onChange={(e) => setVendor(e.target.value)}
                  className={`${fieldClass} min-w-0 flex-1`}
                />
                {vendorOptions.length > 0 && (
                  <button
                    type="button"
                    className="py-1.5 font-mono text-[10px] uppercase tracking-wide text-white/40 hover:text-white"
                    onClick={() => {
                      const known = vendorOptions.find(
                        (v) => v.toLowerCase() === vendor.trim().toLowerCase()
                      );
                      setVendor(known ?? '');
                      setTypingVendor(false);
                    }}
                  >
                    Pick one
                  </button>
                )}
              </div>
            ) : (
              <select
                id={`${id}-vendor`}
                ref={firstRef}
                value={vendor}
                onChange={(e) => {
                  if (e.target.value === NEW_VENDOR) {
                    setVendor('');
                    setTypingVendor(true);
                  } else setVendor(e.target.value);
                }}
                className={`${selectFieldClass} mt-1 w-full`}
              >
                <option value="">No vendor</option>
                {vendorOptions.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
                <option value={NEW_VENDOR}>New vendor…</option>
              </select>
            )}
          </div>
          <label className="block">
            <span className={microLabel}>Order number or tracking link</span>
            <input
              value={reference}
              maxLength={ORDER_LIMITS.reference}
              onChange={(e) => setReference(e.target.value)}
              className={`${fieldClass} mt-1 w-full`}
            />
          </label>
          <label className="block">
            <span className={microLabel}>Ordered on</span>
            <input
              type="date"
              value={orderedOn}
              onChange={(e) => setOrderedOn(e.target.value)}
              className={`${fieldClass} mt-1 w-full`}
              placeholder="today"
            />
          </label>
          <label className="block">
            <span className={microLabel}>Expected</span>
            <input
              type="date"
              value={expectedOn}
              onChange={(e) => setExpectedOn(e.target.value)}
              className={`${fieldClass} mt-1 w-full`}
            />
          </label>
        </div>

        <fieldset className="space-y-2">
          <legend className={`${microLabel} mb-1`}>Items</legend>
          {items === null && <p className="text-xs text-white/50">Loading the inventory…</p>}
          {lines.map((line, index) => (
            <div
              key={line.id ?? `new-${index}`}
              className="grid grid-cols-[1fr_1fr_auto] items-center gap-2 rounded border border-white/10 p-2 sm:flex sm:flex-wrap sm:border-0 sm:p-0"
            >
              {line.custom ? (
                <span className="col-span-3 flex min-w-0 items-center gap-2 sm:flex-1">
                  <input
                    aria-label="What was ordered"
                    placeholder="What was ordered (e.g. Fire pit)"
                    value={line.name}
                    maxLength={ORDER_LIMITS.itemName}
                    disabled={!!line.id}
                    title={
                      line.id
                        ? 'Not on the inventory list: tracked on the order, no stock'
                        : undefined
                    }
                    onChange={(e) => set(index, { name: e.target.value })}
                    className={`${fieldClass} min-w-0 flex-1`}
                  />
                  {!line.id && (
                    <button
                      type="button"
                      className="font-mono text-[10px] uppercase tracking-wide text-white/40 hover:text-white"
                      onClick={() => set(index, { custom: false, name: '' })}
                    >
                      From list
                    </button>
                  )}
                </span>
              ) : (
                <select
                  aria-label="Item"
                  value={line.itemId}
                  disabled={line.locked}
                  onChange={(e) => {
                    if (e.target.value === NOT_LISTED) {
                      set(index, { custom: true, itemId: '' });
                      return;
                    }
                    const item = byId.get(e.target.value);
                    set(index, {
                      itemId: e.target.value,
                      ...(item && !line.cost && item.unit_cost_cents != null
                        ? { cost: (item.unit_cost_cents / 100).toFixed(2) }
                        : {}),
                    });
                  }}
                  className={`${selectFieldClass} col-span-3 min-w-0 sm:flex-1`}
                >
                  <option value="">Pick an item…</option>
                  {line.locked && !byId.get(line.itemId) && (
                    <option value={line.itemId}>
                      {order?.lines.find((l) => l.id === line.id)?.item_name ?? 'Removed item'}
                    </option>
                  )}
                  {active
                    .filter((i) => i.id === line.itemId || !used.has(i.id))
                    .map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name}
                        {isLow(i) ? ' (low)' : ''}
                      </option>
                    ))}
                  <option value={NOT_LISTED}>Something not on the list…</option>
                </select>
              )}
              <label className="min-w-0 sm:contents">
                <span className={`${microLabel} mb-1 block sm:hidden`}>Quantity</span>
                <input
                  aria-label="Quantity"
                  inputMode="decimal"
                  placeholder="qty"
                  value={line.quantity}
                  onChange={(e) => set(index, { quantity: e.target.value })}
                  className={`${fieldClass} w-full sm:w-20`}
                />
              </label>
              <label className="min-w-0 sm:contents">
                <span className={`${microLabel} mb-1 block sm:hidden`}>Cost each</span>
                <input
                  aria-label="Cost each"
                  inputMode="decimal"
                  placeholder="$ each"
                  value={line.cost}
                  onChange={(e) => set(index, { cost: e.target.value })}
                  className={`${fieldClass} w-full sm:w-24`}
                />
              </label>
              {line.custom ? (
                <span
                  className="hidden font-mono text-[10px] text-white/40 sm:inline"
                  title="Not on the inventory list: receiving it marks the order, and no stock changes"
                >
                  not stocked
                </span>
              ) : (
                line.itemId &&
                byId.get(line.itemId) && (
                  <span className="hidden font-mono text-[10px] text-white/40 sm:inline">
                    {formatQuantity(byId.get(line.itemId)?.in_stock ?? 0)} in stock
                  </span>
                )
              )}
              <button
                type="button"
                className="self-end px-1 py-2.5 font-mono text-[10px] uppercase tracking-wide text-white/40 hover:text-white disabled:opacity-30 sm:ml-auto"
                disabled={line.locked}
                title={
                  line.locked ? 'Something arrived on this line: cancel it instead' : undefined
                }
                onClick={() => setLines((prev) => prev.filter((_, i) => i !== index))}
              >
                Remove
              </button>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={buttonClass}
              onClick={() =>
                setLines((prev) => [
                  ...prev.filter((l) => !isBlank(l)),
                  { ...draftLine(undefined, ''), quantity: '' },
                ])
              }
            >
              Add item
            </button>
            <button
              type="button"
              className={buttonClass}
              title="Something the inventory list does not count, like a new fire pit: its delivery is tracked on the order, without stock"
              onClick={() =>
                setLines((prev) => [
                  ...prev.filter((l) => !isBlank(l)),
                  { ...draftLine(undefined, ''), custom: true, quantity: '1' },
                ])
              }
            >
              Add something not on the list
            </button>
            {lowToAdd.length > 0 && (
              <button
                type="button"
                className={buttonClass}
                onClick={() =>
                  setLines((prev) => [
                    ...prev.filter((l) => !isBlank(l)),
                    ...lowToAdd.map((i) => draftLine(i, i.id)),
                  ])
                }
                title="Every item at or below its re-order level"
              >
                Add {lowToAdd.length} low item{lowToAdd.length === 1 ? '' : 's'}
                {vendor.trim() ? ` from ${vendor.trim()}` : ''}
              </button>
            )}
          </div>
        </fieldset>

        <label className="block">
          <span className={microLabel}>Note</span>
          <textarea
            value={note}
            maxLength={ORDER_LIMITS.note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            className={`${fieldClass} mt-1 w-full`}
          />
        </label>

        {error && <ErrorBanner>{error}</ErrorBanner>}
        <div className="flex items-center gap-2">
          <button type="submit" className={goldButtonClass} disabled={busy || items === null}>
            {busy ? 'Saving…' : order ? 'Save order' : 'Place order'}
          </button>
          <span className="text-xs text-white/50">
            Nothing is added to stock until it is marked received.
          </span>
        </div>
      </form>
    </Modal>
  );
}
