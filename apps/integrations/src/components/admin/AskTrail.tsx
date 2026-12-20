// The assistant's trail for one answer on /admin/ask, in three depths. At
// rest it is one quiet line: a geometric spinner and what it is doing while it
// works, then how many steps it took. Clicking the line lists the steps in
// plain words (the narration it wrote between lookups and every tool it
// called); clicking a step shows the call's exact input and result. It fills
// in live and stays beside the answer afterwards, so "how did it get that?"
// has somewhere to go. Reopened conversations get the trail the agent stored
// with the turn (knowledge_queries.trail).

import { useState } from 'react';
import {
  plainToolCall,
  summarizeToolResult,
  summarizeTrail,
  TOOL_ACTIVITY_LABELS,
  type TrailStep,
  type TrailToolStep,
} from '@/lib/knowledge/trail';

interface Props {
  steps: TrailStep[];
  /** True while the answer is still being worked out. */
  live: boolean;
  /** True once the answer itself is being written. */
  writing?: boolean;
  open: boolean;
  onToggle: () => void;
}

/** Narration rows show this much before a click reveals the rest. */
const THOUGHT_PREVIEW_LENGTH = 140;

/** A tool's output, pretty when it is JSON, plain otherwise. */
function formatOutput(output: string): string {
  try {
    return JSON.stringify(JSON.parse(output), null, 2);
  } catch {
    return output;
  }
}

function stepKey(step: TrailStep, index: number): string {
  return step.kind === 'tool' ? `tool-${step.callId || index}` : `thought-${index}`;
}

/** The line shown while the assistant works: its newest running step, else `idle`. */
export function liveActivityLabel(steps: TrailStep[], idle = 'Thinking'): string {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step.kind === 'tool' && step.status === 'running') {
      return TOOL_ACTIVITY_LABELS[step.tool] ?? 'Working';
    }
  }
  return idle;
}

/** How a step went, when there is more to say than that it finished. */
function stepNote(step: TrailToolStep): string | null {
  if (step.status === 'running') return null;
  if (step.status === 'failed') return 'did not work';
  const note = summarizeToolResult(step);
  return note === 'done' || note === 'no output' ? null : note;
}

/** Two squares, one inside the other, turning against each other (styles/admin.css). */
function WorkingSpinner() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinejoin="round"
      className="ask-spinner h-4 w-4 shrink-0 text-sky-400"
    >
      <rect className="ask-spinner-outer" x="4.5" y="4.5" width="15" height="15" />
      <rect
        className="ask-spinner-inner"
        x="8.5"
        y="8.5"
        width="7"
        height="7"
        fill="currentColor"
        fillOpacity="0.3"
      />
    </svg>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`shrink-0 text-white/30 transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
    >
      ›
    </span>
  );
}

const DETAIL_CLASS =
  'overflow-auto whitespace-pre-wrap rounded bg-black/30 p-2 font-mono text-[11px] leading-snug text-white/60';

export function AskTrail({ steps, live, writing = false, open, onToggle }: Props) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const toggleStep = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  if (steps.length === 0 && !live) return null;

  const headline = live
    ? `${liveActivityLabel(steps, writing ? 'Writing' : 'Thinking')}…`
    : summarizeTrail(steps);
  const hasSteps = steps.length > 0;
  // While the answer is being worked out, the line, its label and each step
  // ease in as they arrive (styles/admin.css) instead of popping into place.
  // A finished trail, or one reopened from history, is simply there.
  const easeIn = live ? 'ask-trail-in' : '';

  return (
    <div className={`mb-2 text-xs ${easeIn}`}>
      <button
        type="button"
        className={`flex max-w-full items-center gap-2 py-1 text-left transition-colors enabled:hover:text-white/80 ${live ? 'text-white/60' : 'text-white/40'}`}
        onClick={onToggle}
        disabled={!hasSteps}
        aria-expanded={hasSteps ? open : undefined}
        title={hasSteps ? (open ? 'Hide the steps' : 'Show the steps') : undefined}
      >
        {live && <WorkingSpinner />}
        {/* Keyed on the label while live, so each new activity fades in over the last. */}
        <span key={live ? headline : 'done'} className={`min-w-0 truncate ${easeIn}`}>
          {headline}
        </span>
        {hasSteps && <Chevron open={open} />}
      </button>

      {open && hasSteps && (
        <ol className="mt-1 ml-2 border-l border-white/10 pl-3">
          {steps.map((step, index) => {
            const key = stepKey(step, index);
            const isOpen = expanded.has(key);
            if (step.kind === 'thought') {
              const long = step.text.length > THOUGHT_PREVIEW_LENGTH;
              const text =
                isOpen || !long
                  ? step.text
                  : `${step.text.slice(0, THOUGHT_PREVIEW_LENGTH).trimEnd()}…`;
              return (
                <li key={key} className={`py-1 text-white/40 ${easeIn}`}>
                  {long ? (
                    <button
                      type="button"
                      className="whitespace-pre-wrap text-left hover:text-white/70"
                      onClick={() => toggleStep(key)}
                      aria-expanded={isOpen}
                    >
                      {text}
                    </button>
                  ) : (
                    <p className="whitespace-pre-wrap">{text}</p>
                  )}
                </li>
              );
            }
            const note = stepNote(step);
            return (
              <li key={key} className={easeIn}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 py-1 text-left text-white/65 hover:text-white"
                  onClick={() => toggleStep(key)}
                  aria-expanded={isOpen}
                >
                  <span
                    className={`min-w-0 truncate ${step.status === 'running' ? 'motion-safe:animate-pulse' : ''}`}
                  >
                    {plainToolCall(step)}
                    {note && (
                      <span
                        className={
                          step.status === 'failed' ? 'text-[var(--pyre-red)]' : 'text-white/35'
                        }
                      >
                        {` · ${note}`}
                      </span>
                    )}
                  </span>
                  <Chevron open={isOpen} />
                </button>
                {isOpen && (
                  <div className="space-y-2 pt-1 pb-2">
                    <div>
                      <p className="mb-1 text-white/40">Input</p>
                      <pre className={`max-h-40 ${DETAIL_CLASS}`}>
                        {JSON.stringify(step.input, null, 2)}
                      </pre>
                    </div>
                    <div>
                      <p className="mb-1 text-white/40">Result</p>
                      {step.error && <p className="mb-1 text-[var(--pyre-red)]">{step.error}</p>}
                      {step.output ? (
                        <pre className={`max-h-72 ${DETAIL_CLASS}`}>
                          {formatOutput(step.output)}
                        </pre>
                      ) : (
                        <p className="text-white/40">
                          {step.status === 'running' ? 'Still running.' : 'No output was recorded.'}
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
