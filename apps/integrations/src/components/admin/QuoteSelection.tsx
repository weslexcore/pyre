// Quoting from the conversation: highlight text in a message and a Quote
// button appears under the selection; pressing it hands the text to the
// chat, which attaches it to the next message as context.
import { type RefObject, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MAX_QUOTE_LENGTH } from '@/lib/knowledge/question';
import { QuoteIcon } from './ChatIcons';

interface Spot {
  x: number;
  y: number;
  text: string;
}

export function QuoteButton({
  containerRef,
  onQuote,
}: {
  /** The conversation: only a selection that starts and ends inside it counts. */
  containerRef: RefObject<HTMLElement | null>;
  onQuote: (text: string) => void;
}) {
  const [spot, setSpot] = useState<Spot | null>(null);
  // A press on the button can collapse the selection before the click
  // lands (a phone does); the button must outlive that.
  const pressing = useRef(false);

  useEffect(() => {
    let frame = 0;
    const read = () => {
      frame = 0;
      if (pressing.current) return;
      const selection = window.getSelection();
      const container = containerRef.current;
      const inside = (node: Node | null) => !!node && !!container?.contains(node);
      if (
        !selection ||
        selection.isCollapsed ||
        selection.rangeCount === 0 ||
        !inside(selection.anchorNode) ||
        !inside(selection.focusNode)
      ) {
        setSpot(null);
        return;
      }
      const text = selection.toString().trim().slice(0, MAX_QUOTE_LENGTH).trim();
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      if (!text || (rect.width === 0 && rect.height === 0)) {
        setSpot(null);
        return;
      }
      setSpot({ x: rect.left + rect.width / 2, y: rect.bottom, text });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    const container = containerRef.current;
    document.addEventListener('selectionchange', schedule);
    container?.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      document.removeEventListener('selectionchange', schedule);
      container?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [containerRef]);

  if (!spot) return null;

  // In a portal on <body>: the chat window is transformed while it animates,
  // and a fixed-position button inside it would be placed against the wrong box.
  return createPortal(
    <button
      type="button"
      aria-label="Quote"
      title="Quote in your message"
      className="fixed z-[70] -translate-x-1/2 rounded-full border border-[var(--pyre-gold)]/60 bg-[var(--pyre-black)] p-2 text-[var(--pyre-gold)] shadow-lg shadow-black/60 hover:border-[var(--pyre-gold)]"
      style={{
        left: Math.max(48, Math.min(spot.x, window.innerWidth - 48)),
        top: Math.max(8, Math.min(spot.y + 8, window.innerHeight - 44)),
      }}
      // Keeps the selection (and the composer's focus) through the press.
      onPointerDown={(e) => {
        e.preventDefault();
        pressing.current = true;
      }}
      onPointerCancel={() => {
        pressing.current = false;
      }}
      onClick={() => {
        pressing.current = false;
        onQuote(spot.text);
        window.getSelection()?.removeAllRanges();
        setSpot(null);
      }}
    >
      <QuoteIcon />
    </button>,
    document.body
  );
}
