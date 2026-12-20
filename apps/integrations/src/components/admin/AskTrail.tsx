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

/** A three-looped knot, drawn as one closed line. */
const KNOT_PATH =
  'M12 15.4C14.97 15.4 17.89 14.21 19.59 12.46C21.29 10.7 21.72 8.44 20.83 6.9C19.94 5.36 17.77 4.61 15.4 5.2C13.03 5.79 10.54 7.73 9.06 10.3C7.57 12.87 7.14 15.99 7.81 18.34C8.48 20.7 10.22 22.2 12 22.2C13.78 22.2 15.52 20.7 16.19 18.34C16.86 15.99 16.43 12.87 14.94 10.3C13.46 7.73 10.97 5.79 8.6 5.2C6.23 4.61 4.06 5.36 3.17 6.9C2.28 8.44 2.71 10.7 4.41 12.46C6.11 14.21 9.03 15.4 12 15.4Z';

/** A streak of light running round the knot while it slowly turns (styles/admin.css). */
function WorkingSpinner() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      className="ask-spinner h-5 w-5 shrink-0 text-sky-400"
    >
      <path d={KNOT_PATH} opacity="0.25" />
      <path className="ask-spinner-streak" d={KNOT_PATH} pathLength={100} />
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
