// The shift-note composer: write what the next crew or the admins should
// know (optionally starting from one of the admins' templates), attach photos
// or video backing what you saw. A note is dated by when it is posted. A note
// is shared with everyone who holds the page unless the writer ticks "only
// admins can see this". Used
// in two places — the top of /admin/shift-notes and the quick-add modal the
// header's plus button opens (QuickShiftNote) — so both write notes the same
// way. Media uploads eagerly: each file starts uploading the moment it is
// picked (a staged attachment with no note yet, per-chip progress), and
// creating the note claims the finished uploads by id — so submitting never
// waits on file transfer that could have already happened.
//
// A created note is announced on the document (SHIFT_NOTE_CREATED_EVENT), so
// the log on /admin/shift-notes picks up a note written from the header modal
// without a reload, the same way it picks up one written inline.
//
// The note can @-mention anyone who will be able to read it — everyone with
// the page, or the admins when it is marked admins only
// (lib/shift-notes/mentions). The holders are fetched the first time the
// field is focused, since the header's composer sits on every admin page.

import { type Ref, useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  CameraIcon,
  ImageIcon,
  LockIcon,
  PaperclipIcon,
  SendIcon,
  UnlockIcon,
} from '@/components/admin/ChatIcons';
import { confirmAction } from '@/components/admin/ConfirmDialog';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { MentionTextarea } from '@/components/admin/MentionTextarea';
import { compactInputClass, microLabelClass } from '@/components/admin/ui';
import type { ClassificationView } from '@/lib/classify/view';
import { readError } from '@/lib/client/api';
import { useCachedJson } from '@/lib/client/cachedJson';
import type { ShiftNoteAttachmentRow, ShiftNoteRow } from '@/lib/db';
import type { MentionCandidate } from '@/lib/mentions';
import {
  ACCEPT_ATTRIBUTE,
  checkFile,
  downscaleImage,
  formatBytes,
  MAX_ATTACHMENTS_PER_NOTE,
} from '@/lib/shift-notes/media';
import { noteMentionPeople, SHIFT_NOTE_MENTION_PEOPLE_URL } from '@/lib/shift-notes/mentions';
import {
  draftEdited,
  SHIFT_NOTE_TEMPLATES_URL,
  type ShiftNoteTemplateRow,
  templateText,
} from '@/lib/shift-notes/templates';
import { NOTE_BODY_MAX } from '@/lib/shift-notes/validate';
import type { PeopleNames } from '@/lib/sops/names';

export const textareaClass = `${compactInputClass} min-h-[100px] w-full`;

/** What POST /api/admin/shift-notes hands back for a new note. */
export interface CreatedShiftNote {
  note: ShiftNoteRow;
  attachments: ShiftNoteAttachmentRow[];
  people: PeopleNames;
  /** The classifier's read of the note, for admins (it starts out pending). */
  classification?: ClassificationView;
}

/** Fired on `document` with a CreatedShiftNote detail after every new note. */
export const SHIFT_NOTE_CREATED_EVENT = 'pyre:shift-note-created';

/** Fired on `document` after an admin changes the templates, so open composers re-read them. */
export const SHIFT_NOTE_TEMPLATES_CHANGED_EVENT = 'pyre:shift-note-templates-changed';

/** One composer file and where its eager upload stands. */
interface StagedFile {
  /** fileKey of the original pick — dedupe identity and React key. */
  key: string;
  /** The original file, kept for retry (downscaling runs again). */
  file: File;
  status: 'uploading' | 'uploaded' | 'failed';
  /** 0–100 while uploading. */
  progress: number;
  /** The staged attachment row, once the upload lands. */
  attachment: ShiftNoteAttachmentRow | null;
  error?: string;
}

/**
 * POST one multipart form via XHR — fetch can't report upload progress, and a
 * 50 MB video over venue wifi needs a moving number, not a frozen spinner.
 * Cookies ride along same-origin by default, so the route's auth and
 * same-origin checks behave exactly as with fetch.
 */
export function uploadWithProgress(
  form: FormData,
  onProgress: (pct: number) => void
): { promise: Promise<ShiftNoteAttachmentRow>; xhr: XMLHttpRequest } {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<ShiftNoteAttachmentRow>((resolve, reject) => {
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () => {
      let parsed: { attachment?: ShiftNoteAttachmentRow; error?: string } = {};
      try {
        parsed = JSON.parse(xhr.responseText) as typeof parsed;
      } catch {
        // Non-JSON body; the status check below carries the error.
      }
      if (xhr.status >= 200 && xhr.status < 300 && parsed.attachment) resolve(parsed.attachment);
      else reject(new Error(parsed.error ?? `HTTP ${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error('Upload failed — check the connection'));
    xhr.onabort = () => reject(new Error('Upload canceled'));
    xhr.open('POST', '/api/admin/shift-note-media');
    xhr.send(form);
  });
  return { promise, xhr };
}

/** "Thursday, Aug 21" (+ year when it isn't this year). */
export function formatDay(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day));
  const thisYear = new Date().getFullYear() === year;
  return utc.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    ...(thisYear ? {} : { year: 'numeric' }),
    timeZone: 'UTC',
  });
}

/** Stable identity for a staged file, so picking the same one twice is a no-op. */
const fileKey = (file: File) => `${file.name}:${file.size}:${file.lastModified}`;

/** The "Note added…" line, including any files that didn't make it. */
export function createdNotice(created: CreatedShiftNote, sent: number): string {
  const attached = created.attachments.length;
  // Fewer claimed than sent only happens in a rare race (a stale staged
  // upload swept mid-submit); the note itself is safe either way.
  const shortfall = sent - attached;
  return (
    'Note added.' +
    (attached > 0 ? ` ${attached} file${attached === 1 ? '' : 's'} attached.` : '') +
    (shortfall > 0
      ? ` ${shortfall} file${shortfall === 1 ? '' : 's'} could not be attached — please add ${shortfall === 1 ? 'it' : 'them'} again on the note.`
      : '')
  );
}

export function ShiftNoteComposer({
  onCreated,
  onUploadingChange,
  textareaRef,
  heading = null,
  preloadTemplates = false,
}: {
  /** After a note lands; `notice` is the summary line to show the writer. */
  onCreated?: (created: CreatedShiftNote, notice: string) => void;
  /** Whether a file is mid-transfer, for a host that needs to know. */
  onUploadingChange?: (uploading: boolean) => void;
  /** Lets a host focus the note field (the modal does on open). */
  textareaRef?: Ref<HTMLTextAreaElement>;
  /** A title above the form; none by default (the form is just the note field). */
  heading?: string | null;
  /** Read the templates on mount rather than on first focus (the page's own composer). */
  preloadTemplates?: boolean;
}) {
  const fieldId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draftBody, setDraftBody] = useState('');
  const [adminOnly, setAdminOnly] = useState(false);
  // The file button's menu (take a photo, add photos or video): closed by a
  // pick, a click elsewhere or Escape.
  const [filesOpen, setFilesOpen] = useState(false);
  const filesRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!filesOpen) return;
    const onPointer = (e: PointerEvent) => {
      if (!filesRef.current?.contains(e.target as Node)) setFilesOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFilesOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [filesOpen]);
  const [staged, setStaged] = useState<StagedFile[]>([]);
  const [waitingUploads, setWaitingUploads] = useState(false);

  // Who the note may @-mention: the page's holders, read once the field is
  // focused, narrowed to the admins while "only admins can see this" is on.
  const [wantsPeople, setWantsPeople] = useState(false);
  const holders = useCachedJson<{ people: MentionCandidate[] }>(
    wantsPeople ? SHIFT_NOTE_MENTION_PEOPLE_URL : null
  );
  const mentionPeople = noteMentionPeople(holders.data?.people ?? [], {
    author_email: '',
    admin_only: adminOnly,
  });

  // The admins' templates, read the same way: only once someone is about to
  // write (the header's composer sits hidden on every admin page). Archived
  // ones come back for admins (they manage them) but are never offered here.
  const templateList = useCachedJson<{ templates: ShiftNoteTemplateRow[] }>(
    wantsPeople || preloadTemplates ? SHIFT_NOTE_TEMPLATES_URL : null
  );
  const templates = (templateList.data?.templates ?? []).filter((t) => t.active);
  // The template the draft started from ('' for none). Switching swaps the
  // draft for the new template's text; "No template" clears it.
  const [templateId, setTemplateId] = useState('');
  const chosenTemplate = templates.find((t) => t.id === templateId) ?? null;

  const switchTemplate = async (nextId: string) => {
    if (nextId === templateId) return;
    const next = templates.find((t) => t.id === nextId) ?? null;
    // Writing beyond the template's own text would be lost: ask first.
    if (
      draftEdited(draftBody, chosenTemplate) &&
      !(await confirmAction({
        title: next ? `Switch to “${next.name}”?` : 'Clear the note?',
        body: next
          ? 'What you’ve written will be replaced by this template.'
          : 'What you’ve written will be cleared.',
        confirmLabel: next ? 'Switch' : 'Clear',
        danger: true,
      }))
    ) {
      return;
    }
    setTemplateId(next ? next.id : '');
    setDraftBody(templateText(next));
  };
  const { reload: reloadTemplates } = templateList;
  const readsTemplates = wantsPeople || preloadTemplates;
  useEffect(() => {
    if (!readsTemplates) return;
    const onChanged = () => void reloadTemplates();
    document.addEventListener(SHIFT_NOTE_TEMPLATES_CHANGED_EVENT, onChanged);
    return () => document.removeEventListener(SHIFT_NOTE_TEMPLATES_CHANGED_EVENT, onChanged);
  }, [readsTemplates, reloadTemplates]);

  // Mirror of `staged` that updates synchronously, so code that just awaited
  // something (submit, upload settle) reads current chips, not a stale render.
  const stagedRef = useRef<StagedFile[]>([]);
  const updateStaged = useCallback((updater: (prev: StagedFile[]) => StagedFile[]) => {
    stagedRef.current = updater(stagedRef.current);
    setStaged(stagedRef.current);
  }, []);

  // In-flight uploads: promises for submit to await, XHRs so a removed chip
  // can abort its transfer.
  const uploadPromises = useRef(new Map<string, Promise<void>>());
  const uploadXhrs = useRef(new Map<string, XMLHttpRequest>());

  /**
   * Upload one staged chip (fresh pick or retry): downscale, POST without a
   * noteId — the server stages the file until the note exists to claim it —
   * and move the chip through uploading → uploaded/failed as it goes.
   */
  const startUpload = (key: string, original: File) => {
    updateStaged((prev) =>
      prev.map((s) =>
        s.key === key ? { ...s, status: 'uploading', progress: 0, error: undefined } : s
      )
    );
    const task = (async () => {
      try {
        const file = await downscaleImage(original);
        const form = new FormData();
        form.set('file', file);
        const { promise, xhr } = uploadWithProgress(form, (pct) =>
          updateStaged((prev) => prev.map((s) => (s.key === key ? { ...s, progress: pct } : s)))
        );
        uploadXhrs.current.set(key, xhr);
        const attachment = await promise;
        updateStaged((prev) =>
          prev.map((s) =>
            s.key === key ? { ...s, status: 'uploaded', progress: 100, attachment } : s
          )
        );
      } catch (e) {
        // A chip removed mid-flight is already gone from the list — the map
        // finds nothing and this is a no-op.
        updateStaged((prev) =>
          prev.map((s) =>
            s.key === key
              ? { ...s, status: 'failed', error: e instanceof Error ? e.message : 'Upload failed' }
              : s
          )
        );
      } finally {
        uploadXhrs.current.delete(key);
        uploadPromises.current.delete(key);
      }
    })();
    uploadPromises.current.set(key, task);
  };

  /** Stage files, rejecting bad ones immediately; uploads start now. */
  const stageFiles = (list: FileList | null) => {
    if (!list || list.length === 0) return;
    setError(null);
    const good: File[] = [];
    for (const file of Array.from(list)) {
      const problem = checkFile(file);
      if (problem) setError(problem);
      else good.push(file);
    }
    const seen = new Set(stagedRef.current.map((s) => s.key));
    const fresh = good.filter((file) => !seen.has(fileKey(file)));
    const room = Math.max(0, MAX_ATTACHMENTS_PER_NOTE - stagedRef.current.length);
    if (fresh.length > room) {
      setError(`A note can hold ${MAX_ATTACHMENTS_PER_NOTE} attachments at most`);
    }
    const taken = fresh.slice(0, room);
    if (taken.length === 0) return;
    updateStaged((prev) => [
      ...prev,
      ...taken.map((file) => ({
        key: fileKey(file),
        file,
        status: 'uploading' as const,
        progress: 0,
        attachment: null,
      })),
    ]);
    for (const file of taken) startUpload(fileKey(file), file);
  };

  /** Drop a chip: cancel its transfer, or delete the already-staged upload. */
  const removeStaged = (entry: StagedFile) => {
    uploadXhrs.current.get(entry.key)?.abort();
    if (entry.attachment) {
      // Best-effort — a missed delete is an unclaimed row the daily sweep collects.
      void fetch(`/api/admin/shift-note-media?id=${encodeURIComponent(entry.attachment.id)}`, {
        method: 'DELETE',
      });
    }
    updateStaged((prev) => prev.filter((s) => s.key !== entry.key));
  };

  const addNote = async () => {
    setBusy(true);
    setError(null);
    try {
      // Uploads have been running since the files were picked; usually they
      // are already done and this await is instant.
      if (uploadPromises.current.size > 0) {
        setWaitingUploads(true);
        await Promise.allSettled([...uploadPromises.current.values()]);
        setWaitingUploads(false);
      }
      if (stagedRef.current.some((s) => s.status === 'failed')) {
        setError('Some files failed to upload — retry or remove them, then add the note.');
        return;
      }
      const attachmentIds = stagedRef.current
        .map((s) => s.attachment?.id)
        .filter((id): id is string => !!id);
      const res = await fetch('/api/admin/shift-notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: draftBody, adminOnly, attachmentIds }),
      });
      if (!res.ok) throw new Error(await readError(res));
      const created = (await res.json()) as CreatedShiftNote;
      setDraftBody('');
      setTemplateId('');
      // Each note starts shared again; admins-only is a choice made per note.
      setAdminOnly(false);
      updateStaged(() => []);
      document.dispatchEvent(
        new CustomEvent<CreatedShiftNote>(SHIFT_NOTE_CREATED_EVENT, { detail: created })
      );
      onCreated?.(created, createdNotice(created, attachmentIds.length));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to add the note');
    } finally {
      setBusy(false);
      setWaitingUploads(false);
    }
  };

  // Leaving the page mid-transfer kills the upload; warn only then. Files
  // that finished uploading are safe to abandon — the server sweeps unclaimed
  // ones — so no nagging once transfers settle.
  const uploading = staged.some((s) => s.status === 'uploading');
  useEffect(() => {
    onUploadingChange?.(uploading);
    if (!uploading) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [uploading, onUploadingChange]);

  return (
    <div className="space-y-5">
      {heading && (
        <h2 className="font-mono text-xs uppercase tracking-wide text-white/60">{heading}</h2>
      )}

      {templates.length > 0 && (
        <div className="space-y-1.5">
          <label htmlFor={`${fieldId}-template`} className={microLabelClass}>
            Template
          </label>
          <select
            id={`${fieldId}-template`}
            className={`${compactInputClass} block w-full py-2 sm:w-72`}
            value={templateId}
            onChange={(e) => void switchTemplate(e.target.value)}
          >
            <option value="">No template</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* The lock and the send button sit inside the field, as they do on a
          reply; the field grows with the text where the browser can size it. */}
      <div className="relative">
        <MentionTextarea
          id={`${fieldId}-body`}
          ref={textareaRef}
          aria-label="Shift note"
          rows={6}
          className={`${compactInputClass} block field-sizing-content min-h-40 w-full resize-none !rounded-xl px-3.5 py-3 pb-12 text-base leading-relaxed sm:text-sm`}
          placeholder="We used 20 towels today // cold plunge is warming up // @ to mention someone"
          maxLength={NOTE_BODY_MAX}
          value={draftBody}
          onChange={setDraftBody}
          people={mentionPeople}
          onFocus={() => setWantsPeople(true)}
        />
        <div ref={filesRef} className="absolute bottom-1.5 left-1.5">
          {/* Always in the page, hidden while closed, so a pick still lands
              after the menu shuts. */}
          {
            <div
              className={`${filesOpen ? '' : 'hidden '}absolute bottom-full left-0 z-10 mb-1 w-max overflow-hidden rounded-lg border border-white/15 bg-[var(--pyre-black)] shadow-lg`}
            >
              <label className="flex cursor-pointer items-center gap-2 px-3 py-2 font-mono text-xs uppercase tracking-wide text-white/70 hover:bg-white/10 hover:text-white">
                <CameraIcon />
                Take a photo
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="hidden"
                  onChange={(e) => {
                    stageFiles(e.target.files);
                    e.target.value = '';
                    setFilesOpen(false);
                  }}
                />
              </label>
              <label className="flex cursor-pointer items-center gap-2 px-3 py-2 font-mono text-xs uppercase tracking-wide text-white/70 hover:bg-white/10 hover:text-white">
                <ImageIcon />
                Add photos / video
                <input
                  type="file"
                  accept={ACCEPT_ATTRIBUTE}
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    stageFiles(e.target.files);
                    e.target.value = '';
                    setFilesOpen(false);
                  }}
                />
              </label>
            </div>
          }
          <button
            type="button"
            aria-label="Add photos / video"
            aria-expanded={filesOpen}
            title={`Add photos or video (up to ${MAX_ATTACHMENTS_PER_NOTE})`}
            className="rounded-lg border border-transparent p-1.5 text-white/40 transition-colors hover:text-white disabled:opacity-40"
            disabled={staged.length >= MAX_ATTACHMENTS_PER_NOTE}
            onClick={() => setFilesOpen(!filesOpen)}
          >
            <PaperclipIcon />
          </button>
        </div>
        <div className="absolute right-1.5 bottom-1.5 flex items-center gap-1">
          {(waitingUploads || adminOnly) && (
            <span className="mr-1 font-mono text-[10px] uppercase tracking-wide text-[var(--pyre-gold)]">
              {waitingUploads ? 'Waiting for uploads…' : 'Only admins can see this'}
            </span>
          )}
          <button
            type="button"
            aria-pressed={adminOnly}
            aria-label="Only admins can see this"
            title={
              adminOnly
                ? 'Only admins will see this note. Click to share it with everyone'
                : 'Make this note admins only'
            }
            className={`rounded-lg border p-1.5 transition-colors ${
              adminOnly
                ? 'border-[var(--pyre-gold)]/60 text-[var(--pyre-gold)]'
                : 'border-transparent text-white/40 hover:text-white'
            }`}
            onClick={() => setAdminOnly(!adminOnly)}
          >
            {adminOnly ? <LockIcon /> : <UnlockIcon />}
          </button>
          <button
            type="button"
            aria-label="Add note"
            title="Add note"
            className="rounded-lg border border-[var(--pyre-gold)]/50 bg-[var(--pyre-gold)]/10 p-1.5 text-[var(--pyre-gold)] transition-colors hover:border-[var(--pyre-gold)] disabled:opacity-40"
            disabled={busy || !draftBody.trim()}
            onClick={() => void addNote()}
          >
            <SendIcon
              className={waitingUploads ? 'h-4 w-4 motion-safe:animate-pulse' : 'h-4 w-4'}
            />
          </button>
        </div>
      </div>

      <div className="space-y-2">
        {staged.length > 0 && (
          <ul className="flex flex-wrap gap-2 pt-1">
            {staged.map((entry) => (
              <li
                key={entry.key}
                aria-busy={entry.status === 'uploading'}
                className={`flex items-center gap-2 rounded border px-2.5 py-1.5 font-mono text-[10px] ${
                  entry.status === 'failed'
                    ? 'border-[var(--pyre-red)]/40 bg-[var(--pyre-red)]/10 text-[var(--pyre-red)]'
                    : 'border-white/10 bg-white/5 text-white/60'
                }`}
              >
                <span className="max-w-40 truncate" title={entry.file.name}>
                  {entry.file.name}
                </span>
                <span className="text-white/30">{formatBytes(entry.file.size)}</span>
                {entry.status === 'uploading' && (
                  <span className="text-white/40">uploading {entry.progress}%</span>
                )}
                {entry.status === 'uploaded' && (
                  <span className="text-[var(--pyre-sage)]">uploaded</span>
                )}
                {entry.status === 'failed' && (
                  <>
                    <span title={entry.error}>failed</span>
                    <button
                      type="button"
                      className="uppercase underline hover:text-white"
                      onClick={() => startUpload(entry.key, entry.file)}
                    >
                      Retry
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="text-white/40 hover:text-[var(--pyre-red)]"
                  aria-label={`Remove ${entry.file.name}`}
                  onClick={() => removeStaged(entry)}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {error && <ErrorBanner>{error}</ErrorBanner>}
    </div>
  );
}

export { buttonClass } from '@/components/admin/ui';
