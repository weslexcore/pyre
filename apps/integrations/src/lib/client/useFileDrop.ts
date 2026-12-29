// Files dragged from the computer onto a part of the page. Spread `handlers`
// on the element that takes them and draw something over it while `over`.
// Things dragged within the page itself (a link, a photo in an answer, a row
// being reordered) are not files being brought in, and are left alone.

import { type DragEvent, useEffect, useRef, useState } from 'react';

export function useFileDrop({
  disabled,
  onFiles,
}: {
  /** Files cannot be taken just now: a drop does nothing, rather than opening the file. */
  disabled: boolean;
  onFiles: (files: File[]) => void;
}) {
  const [over, setOver] = useState(false);
  const fromPage = useRef(false);

  useEffect(() => {
    const start = () => {
      fromPage.current = true;
    };
    const end = () => {
      fromPage.current = false;
    };
    document.addEventListener('dragstart', start, true);
    document.addEventListener('dragend', end, true);
    return () => {
      document.removeEventListener('dragstart', start, true);
      document.removeEventListener('dragend', end, true);
    };
  }, []);

  const bringsFiles = (e: DragEvent) =>
    !fromPage.current && Array.from(e.dataTransfer.types).includes('Files');

  return {
    over: over && !disabled,
    handlers: {
      onDragOver(e: DragEvent) {
        if (!bringsFiles(e)) return;
        // Without this the browser would open the file in place of the page.
        e.preventDefault();
        e.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
        setOver(true);
      },
      onDragLeave(e: DragEvent) {
        // Moving between children leaves one for another; only going out counts.
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
        setOver(false);
      },
      onDrop(e: DragEvent) {
        setOver(false);
        if (!bringsFiles(e)) return;
        e.preventDefault();
        const files = Array.from(e.dataTransfer.files);
        if (!disabled && files.length > 0) onFiles(files);
      },
    },
  };
}
