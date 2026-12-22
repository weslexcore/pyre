// One agent suggestion, for an admin to decide. A pending one opens as an
// editor holding the agent's proposal (or the admin's saved edit of it):
// whatever is in the editor when they press Approve is what gets applied, so a
// small wording change never needs a second trip to the card or the SOP.
// The reason field sits beside Approve and Dismiss and is optional for both:
// either is one press with or without one, and the agent sees it the next
// time it reads the same record. On touch the card also swipes — right
// approves, left dismisses (SwipeToDecide) — open or folded. "Chat about
// this" is the third way out, for a suggestion that is nearly right: it opens
// Pyre Agent beside the page with this suggestion attached, and the agent
// revises it here on the person's feedback (it comes back as their edit, the
// AI's original still one click away). A decided one collapses to a line
// with a link to what it made.

import { useEffect, useMemo, useState } from 'react';
import { IconTip } from '@/components/admin/IconTip';
import { compactInputClass, iconButtonClass } from '@/components/admin/ui';
import { openAgentChat, useAgentChatAvailable } from '@/lib/pyre-agent/open-chat';
import type { PeopleNames } from '@/lib/sops/names';
import { personName } from '@/lib/sops/names';
import {
  currentPayload,
  describeSuggestion,
  kindLabel,
  type PayloadByKind,
  parsePayload,
  type SuggestionKind,
  type SuggestionResultLink,
  type SuggestionView,
  suggestionTitle,
} from '@/lib/suggestions/types';
import { CheckIcon, ChevronDownIcon, ChevronUpIcon, CloseIcon, SpeechIcon } from '../ChatIcons';
import { buttonClass } from '../ShiftNoteComposer';
import { CHIP_CLASS, SparkleIcon } from '../Signals';
import * as api from './client';
import { type EditorProps, SUGGESTION_EDITORS } from './editors';
import { SwipeToDecide } from './SwipeToDecide';

const KIND_TONES: Record<SuggestionKind, string> = {
  'board_card.create':
    'border-[var(--pyre-gold)]/50 bg-[var(--pyre-gold)]/10 text-[var(--pyre-gold)]',
  'board_card.comment': 'border-white/20 bg-white/5 text-white/70',
  'sop.edit': 'border-[var(--pyre-creme)]/40 bg-[var(--pyre-creme)]/10 text-[var(--pyre-creme)]',
  'sop.create': 'border-[var(--pyre-creme)]/60 bg-[var(--pyre-creme)]/15 text-[var(--pyre-creme)]',
  'shift_assignment.update':
    'border-[var(--pyre-blue)]/50 bg-[var(--pyre-blue)]/10 text-[var(--pyre-blue)]',
  'inventory.count': 'border-emerald-400/40 bg-emerald-400/10 text-emerald-300',
  'inventory.create': 'border-emerald-400/40 bg-emerald-400/10 text-emerald-300',
  'inventory_order.receive': 'border-sky-400/40 bg-sky-400/10 text-sky-300',
  'message.create': 'border-[var(--pyre-gold)]/50 bg-[var(--pyre-gold)]/10 text-[var(--pyre-gold)]',
  'message.edit':
    'border-[var(--pyre-creme)]/40 bg-[var(--pyre-creme)]/10 text-[var(--pyre-creme)]',
  'journey.create': 'border-violet-400/50 bg-violet-400/10 text-violet-300',
  'journey.edit': 'border-violet-400/40 bg-violet-400/10 text-violet-300',
  'newsletter.create': 'border-rose-400/50 bg-rose-400/10 text-rose-300',
  'newsletter.edit': 'border-rose-400/40 bg-rose-400/10 text-rose-300',
  'campaign.create': 'border-amber-400/50 bg-amber-400/10 text-amber-300',
  'campaign.edit': 'border-amber-400/40 bg-amber-400/10 text-amber-300',
  'email_template.edit': 'border-sky-400/40 bg-sky-400/10 text-sky-300',
};

export function KindBadge({ kind, payload }: { kind: SuggestionKind; payload?: unknown }) {
  return <span className={`${CHIP_CLASS} ${KIND_TONES[kind]}`}>{kindLabel(kind, payload)}</span>;
}

/** Renders the kind's editor with its payload type intact. */
function Editor<K extends SuggestionKind>({ kind, ...props }: { kind: K } & EditorProps<K>) {
  const Component = SUGGESTION_EDITORS[kind] as (p: EditorProps<K>) => React.JSX.Element;
  return <Component {...props} />;
}

function samePayload(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * A stored payload in the shape its editor holds, or null when it can't be
 * read as one. Parsed once, when the suggestion loads — never while the admin
 * types, since parsing trims text and would eat a space the moment it's typed.
 */
function editable(kind: SuggestionKind, raw: unknown): Record<string, unknown> | null {
  const parsed = parsePayload(kind, raw);
  return parsed.ok ? (parsed.value as unknown as Record<string, unknown>) : null;
}

export function SuggestionCard({
  suggestion,
  result,
  target,
  names,
  onChange,
  onDecided,
  collapsible = false,
  inChat = false,
}: {
  suggestion: SuggestionView;
  result?: SuggestionResultLink;
  target?: SuggestionResultLink;
  names: PeopleNames;
  /** A new version of this suggestion (saved, decided, or refreshed after a conflict). */
  onChange: (next: SuggestionView, result?: SuggestionResultLink) => void;
  /** It was approved or dismissed. */
  onDecided?: (next: SuggestionView) => void;
  /**
   * Start as a one-line summary that opens into the editor on a click (under
   * a shift note, where an open editor would crowd out the note itself).
   */
  collapsible?: boolean;
  /** Drawn inside the Pyre Agent chat itself, where "Chat about this" would point at itself. */
  inChat?: boolean;
}) {
  const kind = suggestion.kind;
  const saved = currentPayload(suggestion);
  // The saved copy and the agent's original, in editor shape, to compare the
  // draft against (the draft itself is exactly what the admin typed).
  const baseline = useMemo(() => editable(kind, saved), [kind, saved]);
  const original = useMemo(() => editable(kind, suggestion.payload), [kind, suggestion.payload]);
  const [draft, setDraft] = useState<Record<string, unknown> | null>(baseline);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [note, setNote] = useState('');
  const [open, setOpen] = useState(!collapsible);
  const chatAvailable = useAgentChatAvailable();
  const canChat = chatAvailable && !inChat;

  // A saved edit or a rebase from elsewhere replaces the draft.
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the saved copy's identity
  useEffect(() => {
    setDraft(editable(kind, currentPayload(suggestion)));
  }, [suggestion.edited_at, suggestion.id]);

  // Checked for the buttons and the error line only; the editor keeps the text as typed.
  const parsed = parsePayload(kind, draft);
  const dirty = !samePayload(draft, baseline);
  const editedFromOriginal = !samePayload(draft, original);
  const pending = suggestion.status === 'pending' || suggestion.status === 'applying';

  const run = async (action: () => Promise<api.Decided>, decides: boolean) => {
    setBusy(true);
    setError(null);
    setConflict(false);
    try {
      const { suggestion: next, result: made } = await action();
      const view = { ...next, sourceChanged: suggestion.sourceChanged };
      onChange(view, made);
      if (decides) onDecided?.(view);
    } catch (e) {
      if (e instanceof api.SuggestionError) {
        setError(e.message);
        setConflict(e.status === 409 && kind === 'sop.edit' && !!e.detail?.currentVersion);
        if (e.suggestion) onChange({ ...e.suggestion, sourceChanged: suggestion.sourceChanged });
      } else {
        setError(e instanceof Error ? e.message : 'Something went wrong');
      }
    } finally {
      setBusy(false);
    }
  };

  // The buttons and the swipe decide the same way: what is in the editor,
  // with whatever reason has been typed.
  const canApprove = !busy && parsed.ok && suggestion.status !== 'applying';
  const approve = () => void run(() => api.approve(suggestion.id, draft, note.trim()), true);
  const dismiss = () => void run(() => api.dismiss(suggestion.id, note.trim()), true);
  // The agent reads the saved copy, so what is in the editor is saved first.
  const chat = async () => {
    if (dirty && parsed.ok) await run(() => api.saveEdit(suggestion.id, draft), false);
    openAgentChat({
      suggestionIds: [suggestion.id],
      label: describeSuggestion(kind, draft ?? saved),
    });
  };

  if (!pending) {
    const who = suggestion.decided_by ? personName(suggestion.decided_by, names) : null;
    return (
      <div className="flex flex-wrap items-center gap-2 px-1 py-1 font-mono text-[10px] text-white/40">
        <KindBadge kind={kind} payload={suggestion.applied_payload ?? saved} />
        <span className="min-w-0 truncate text-white/60">
          {suggestionTitle(kind, suggestion.applied_payload ?? saved)}
        </span>
        {suggestion.status === 'approved' ? (
          <span>
            approved{who ? ` by ${who}` : ''}
            {suggestion.decision_note ? `: “${suggestion.decision_note}”` : ''}
            {result?.href && (
              <>
                {' → '}
                <a
                  href={result.href}
                  className="text-[var(--pyre-gold)] underline hover:text-white"
                >
                  {result.label}
                </a>
              </>
            )}
          </span>
        ) : (
          <span>
            {suggestion.status}
            {who ? ` by ${who}` : ''}
            {suggestion.decision_note ? `: “${suggestion.decision_note}”` : ''}
          </span>
        )}
      </div>
    );
  }

  // Folded: one line saying what it proposes; the editor mounts on opening,
  // and a draft typed before folding it again is kept.
  if (!open) {
    return (
      <SwipeToDecide
        canApprove={canApprove}
        canDismiss={!busy}
        onApprove={approve}
        onDismiss={dismiss}
        mouse
      >
        <button
          type="button"
          aria-expanded={false}
          onClick={() => setOpen(true)}
          className="flex w-full items-center gap-2 rounded border border-[var(--pyre-gold)]/25 bg-black/20 px-3 py-2 text-left transition-colors hover:border-[var(--pyre-gold)]/50 hover:bg-black/30"
        >
          <SparkleIcon className="shrink-0 text-[var(--pyre-gold)]" />
          <KindBadge kind={kind} payload={draft ?? saved} />
          <span className="min-w-0 flex-1 truncate text-xs text-white/80">
            {suggestionTitle(kind, draft ?? saved)}
          </span>
          {(dirty || suggestion.edited_by) && (
            <span className="hidden shrink-0 font-mono text-[10px] text-white/40 sm:inline">
              edited
            </span>
          )}
          <IconTip label="Review" className="shrink-0 text-[var(--pyre-gold)]">
            <ChevronDownIcon />
            <span className="sr-only">Review</span>
          </IconTip>
        </button>
      </SwipeToDecide>
    );
  }

  return (
    <SwipeToDecide
      canApprove={canApprove}
      canDismiss={!busy}
      onApprove={approve}
      onDismiss={dismiss}
      className="space-y-3 rounded border border-[var(--pyre-gold)]/25 bg-black/20 p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <SparkleIcon className="text-[var(--pyre-gold)]" />
        <KindBadge kind={kind} payload={draft ?? saved} />
        {suggestion.confidence !== null && (
          <span className="font-mono text-[10px] text-white/30">
            {Math.round(suggestion.confidence * 100)}% sure
          </span>
        )}
        {suggestion.edited_by && (
          <span className="font-mono text-[10px] text-white/40">
            edited by {personName(suggestion.edited_by, names)}
          </span>
        )}
        {suggestion.sourceChanged && (
          <span className="font-mono text-[10px] text-[var(--pyre-gold)]">
            note edited or replied to since this was suggested
          </span>
        )}
        {collapsible && (
          <IconTip label="Hide" className="ml-auto">
            <button
              type="button"
              aria-expanded={true}
              className="text-white/40 hover:text-white"
              aria-label="Hide"
              onClick={() => setOpen(false)}
            >
              <ChevronUpIcon />
            </button>
          </IconTip>
        )}
      </div>
      {suggestion.rationale && (
        <p className="text-xs italic text-white/60">{suggestion.rationale}</p>
      )}

      {draft ? (
        <>
          <Editor
            kind={kind}
            value={draft as unknown as PayloadByKind[typeof kind]}
            onChange={(next) => setDraft(next as unknown as Record<string, unknown>)}
            target={target}
            disabled={busy}
            idPrefix={`${inChat ? 'chat-' : ''}suggestion-${suggestion.id}`}
            names={names}
          />
          {!parsed.ok && (
            <p className="font-mono text-[10px] text-[var(--pyre-red)]">{parsed.error}</p>
          )}
        </>
      ) : (
        <p className="font-mono text-[10px] text-[var(--pyre-red)]">
          This suggestion’s saved form can’t be read, so it can’t be edited here.
          {(() => {
            const check = parsePayload(kind, saved);
            return check.ok ? null : ` ${check.error}`;
          })()}
        </p>
      )}

      {(error || suggestion.error) && (
        <p className="rounded border border-[var(--pyre-red)]/40 bg-[var(--pyre-red)]/10 px-2 py-1.5 font-mono text-[10px] text-[var(--pyre-red)]">
          {error ?? suggestion.error}
          {conflict && (
            <button
              type="button"
              className="ml-2 underline hover:text-white"
              disabled={busy}
              onClick={() => void run(() => api.rebase(suggestion.id), false)}
            >
              Rebase onto the current version
            </button>
          )}
        </p>
      )}

      {/* The reason is optional for both decisions, so it sits with them:
          Approve or Dismiss is one press either way. Enter in it does
          nothing — it can't know which decision is meant. */}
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
        <IconTip label={editedFromOriginal ? 'Approve with edits' : 'Approve'}>
          <button
            type="button"
            className={`${iconButtonClass} !border-[var(--pyre-gold)]/40 !bg-[var(--pyre-gold)]/10 !text-[var(--pyre-gold)] hover:!border-[var(--pyre-gold)]`}
            aria-label={editedFromOriginal ? 'Approve with edits' : 'Approve'}
            disabled={!canApprove}
            onClick={approve}
          >
            <CheckIcon />
          </button>
        </IconTip>
        <IconTip label="Dismiss">
          <button
            type="button"
            className={iconButtonClass}
            aria-label="Dismiss"
            disabled={busy}
            onClick={dismiss}
          >
            <CloseIcon />
          </button>
        </IconTip>
        {canChat && (
          <IconTip label="Chat about this: tell Pyre Agent what should change; it revises this suggestion">
            <button
              type="button"
              className={iconButtonClass}
              disabled={busy || suggestion.status === 'applying'}
              aria-label="Chat about this"
              onClick={() => void chat()}
            >
              <SpeechIcon />
            </button>
          </IconTip>
        )}
        {dirty && parsed.ok && (
          <button
            type="button"
            className={buttonClass}
            disabled={busy}
            onClick={() => void run(() => api.saveEdit(suggestion.id, draft), false)}
          >
            Save for later
          </button>
        )}
        {editedFromOriginal && (
          <button
            type="button"
            className="font-mono text-[10px] uppercase tracking-wide text-white/40 underline hover:text-white"
            disabled={busy}
            onClick={() => setDraft(original)}
          >
            Reset to the AI’s version
          </button>
        )}
      </div>
    </SwipeToDecide>
  );
}
