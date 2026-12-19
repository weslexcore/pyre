// Files attached to a Pyre Agent message, in the composer: the picker, the
// chips for what is waiting to go, and the reading that turns a picked file
// into what the Ask route takes (lib/knowledge/files). Photos are shrunk
// first, like every other upload here; images and PDFs become data URLs and
// text files their text. Nothing is uploaded until the message is sent.

import { type ChangeEvent, useCallback, useRef, useState } from 'react';
import {
  type ChatFile,
  cleanFileName,
  FILE_ACCEPT,
  isBinaryFileType,
  isImageName,
  isTextFile,
  MAX_FILE_BYTES_TOTAL,
  MAX_FILES,
  MAX_TEXT_FILE_CHARS,
} from '@/lib/knowledge/files';
import { downscaleImage, formatBytes } from '@/lib/media/attachments';
import { CloseIcon, PaperclipIcon } from './ChatIcons';

/** A file waiting in the composer: what is sent, and its size for the limit. */
export interface PendingFile {
  id: number;
  file: ChatFile;
  bytes: number;
}

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('could not be read'));
    reader.readAsDataURL(file);
  });
}

/** One picked file as the chat sends it, or why it cannot be sent. */
async function readFile(picked: File): Promise<{ file: ChatFile; bytes: number } | string> {
  const name = cleanFileName(picked.name);
  if (picked.size === 0) return `${name}: the file is empty`;
  if (isTextFile(picked.name, picked.type)) {
    const text = (await picked.text()).slice(0, MAX_TEXT_FILE_CHARS);
    if (!text.trim()) return `${name}: the file is empty`;
    return { file: { name, mediaType: picked.type || 'text/plain', text }, bytes: 0 };
  }
  if (!isBinaryFileType(picked.type)) {
    return `${name}: only images, PDFs and text files can be attached`;
  }
  const ready = await downscaleImage(picked);
  if (ready.size > MAX_FILE_BYTES_TOTAL) {
    return `${name}: ${formatBytes(ready.size)} is over the ${formatBytes(MAX_FILE_BYTES_TOTAL)} a message can carry`;
  }
  return {
    file: {
      name: cleanFileName(ready.name),
      mediaType: ready.type,
      data: await readDataUrl(ready),
    },
    bytes: ready.size,
  };
}

/** The files waiting to go with the next message. */
export function useChatFiles() {
  const [files, setFiles] = useState<PendingFile[]>([]);
  const filesRef = useRef<PendingFile[]>([]);
  filesRef.current = files;
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const nextId = useRef(1);

  const add = useCallback(async (picked: readonly File[]) => {
    if (picked.length === 0) return;
    setError(null);
    setReading(true);
    const problems: string[] = [];
    try {
      for (const one of picked) {
        const held = filesRef.current;
        if (held.length >= MAX_FILES) {
          problems.push(`At most ${MAX_FILES} files can go with a message`);
          break;
        }
        let read: Awaited<ReturnType<typeof readFile>>;
        try {
          read = await readFile(one);
        } catch {
          read = `${cleanFileName(one.name)}: could not be read`;
        }
        if (typeof read === 'string') {
          problems.push(read);
          continue;
        }
        const total = filesRef.current.reduce((sum, f) => sum + f.bytes, 0) + read.bytes;
        if (total > MAX_FILE_BYTES_TOTAL) {
          problems.push(
            `${read.file.name}: the files together are over the ${formatBytes(MAX_FILE_BYTES_TOTAL)} a message can carry`
          );
          continue;
        }
        filesRef.current = [...filesRef.current, { id: nextId.current++, ...read }];
        setFiles(filesRef.current);
      }
    } finally {
      setReading(false);
      if (problems.length > 0) setError(problems.join('. '));
    }
  }, []);

  const remove = useCallback((id: number) => {
    setFiles((prev) => prev.filter((f) => f.id !== id));
  }, []);

  /** Hand over what is waiting and empty the composer of it. */
  const take = useCallback((): ChatFile[] => {
    const taken = filesRef.current.map((f) => f.file);
    if (taken.length > 0) {
      filesRef.current = [];
      setFiles([]);
    }
    setError(null);
    return taken;
  }, []);

  const clear = useCallback(() => {
    filesRef.current = [];
    setFiles([]);
    setError(null);
  }, []);

  return { files, error, reading, add, remove, take, clear };
}

/** The paperclip beside the composer; picking files hands them to `onPick`. */
export function AttachButton({
  disabled,
  onPick,
}: {
  disabled?: boolean;
  onPick: (files: File[]) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const onChange = (event: ChangeEvent<HTMLInputElement>) => {
    onPick(Array.from(event.target.files ?? []));
    // The same file can be picked again after it was removed.
    event.target.value = '';
  };
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={FILE_ACCEPT}
        className="hidden"
        tabIndex={-1}
        aria-hidden="true"
        onChange={onChange}
      />
      <button
        type="button"
        aria-label="Attach files"
        title="Attach files"
        className="shrink-0 rounded-lg p-1.5 text-white/50 transition-colors hover:text-white disabled:opacity-40"
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
      >
        <PaperclipIcon />
      </button>
    </>
  );
}

/** The files waiting above the composer, each removable. */
export function PendingFiles({
  files,
  onRemove,
}: {
  files: readonly PendingFile[];
  onRemove: (id: number) => void;
}) {
  if (files.length === 0) return null;
  return (
    <ul aria-label="Attached files" className="mb-2 flex flex-wrap gap-2">
      {files.map(({ id, file, bytes }) => (
        <li
          key={id}
          className="flex max-w-full items-center gap-2 rounded border border-white/15 bg-white/5 py-1 pl-2.5 pr-1"
        >
          <span className="shrink-0 text-[var(--pyre-gold)]">
            <PaperclipIcon className="h-3.5 w-3.5" />
          </span>
          <span className="min-w-0 truncate text-xs text-white/80">{file.name}</span>
          {bytes > 0 && (
            <span className="shrink-0 font-mono text-[10px] text-white/40">
              {formatBytes(bytes)}
            </span>
          )}
          <button
            type="button"
            className="shrink-0 rounded p-1 text-white/40 hover:text-white"
            aria-label={`Remove ${file.name}`}
            title="Remove"
            onClick={() => onRemove(id)}
          >
            <CloseIcon className="h-3 w-3" />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** A file a sent question came with, as the chat draws it. */
export interface ShownFile {
  name: string;
  /** Where the stored object is, once the log has it (lib/knowledge/file-store). */
  path?: string;
  /** The picture itself, for a question this browser just sent. */
  preview?: string;
}

/** Where a stored file is read from: the route checks who is asking. */
function fileUrl(sessionId: string, path: string): string {
  return `/api/admin/knowledge-file?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(path)}`;
}

/**
 * The files a sent question came with, above its bubble: pictures as
 * thumbnails that open full size, the rest by name (a link when the file was
 * kept). In a shared conversation everyone in it sees the same.
 */
export function SentFiles({
  files,
  sessionId,
}: {
  files: readonly ShownFile[];
  /** The conversation on screen, which stored files are read through. */
  sessionId: string | null;
}) {
  if (files.length === 0) return null;
  return (
    <ul aria-label="Attached files" className="mb-1 flex max-w-[85%] flex-wrap justify-end gap-1.5">
      {files.map((file, i) => {
        const href = file.path && sessionId ? fileUrl(sessionId, file.path) : null;
        const src = isImageName(file.name) ? (file.preview ?? href) : null;
        const chip =
          'flex min-w-0 items-center gap-1.5 rounded border border-white/15 bg-white/5 px-2 py-0.5 text-xs text-white/60';
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: two files can share a name
          <li key={i} className="min-w-0">
            {src ? (
              <a
                href={href ?? src}
                target="_blank"
                rel="noreferrer"
                title={file.name}
                className="block overflow-hidden rounded-lg border border-white/15 transition-colors hover:border-white/40"
              >
                <img src={src} alt={file.name} loading="lazy" className="h-24 w-24 object-cover" />
              </a>
            ) : href ? (
              <a
                href={href}
                target="_blank"
                rel="noreferrer"
                className={`${chip} hover:border-white/40 hover:text-white`}
              >
                <PaperclipIcon className="h-3 w-3 shrink-0" />
                <span className="truncate">{file.name}</span>
              </a>
            ) : (
              <span className={chip}>
                <PaperclipIcon className="h-3 w-3 shrink-0" />
                <span className="truncate">{file.name}</span>
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
