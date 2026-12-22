// The sources an answer used, as chips under it (lib/knowledge/answer-sources
// takes them off the end of the answer's markdown), each cut to about 20
// characters with the whole title on hover and for screen readers. A library document opens
// in the SOP panel, as its link in the answer would; anything off the
// dashboard opens in a new tab.
// Before them, in the same row, the links the answer ended on to what it
// just did ("Open task" after making one): chips too, with an arrow.

import { type AnswerSource, shortSourceLabel } from '@/lib/knowledge/answer-sources';
import { sopSlugFromHref } from '@/lib/sops/links';

const chipClass =
  'inline-flex max-w-[14rem] items-center truncate rounded-full border border-white/15 bg-white/5 px-2.5 py-0.5 text-xs text-white/75 transition-colors hover:border-[var(--pyre-gold)]/60 hover:text-[var(--pyre-gold)]';

/** One chip: a library document opens beside the chat, anything off the dashboard in a new tab. */
function Chip({
  source,
  action,
  onSopLink,
}: {
  source: AnswerSource;
  action?: boolean;
  onSopLink?: (slug: string, href: string) => void;
}) {
  const label = shortSourceLabel(source.label);
  const className = action
    ? `${chipClass} gap-1 border-[var(--pyre-gold)]/40 text-[var(--pyre-gold)]`
    : chipClass;
  const content = action ? (
    <>
      {label}
      <span aria-hidden="true">→</span>
    </>
  ) : (
    label
  );
  const slug = sopSlugFromHref(source.href);
  if (slug && onSopLink) {
    return (
      <button
        type="button"
        aria-haspopup="dialog"
        title={source.label}
        className={className}
        onClick={() => onSopLink(slug, source.href)}
      >
        {content}
      </button>
    );
  }
  const external = /^https?:\/\//i.test(source.href);
  return (
    <a
      href={source.href}
      title={source.label}
      className={className}
      rel="noopener noreferrer"
      target={external ? '_blank' : undefined}
    >
      {content}
    </a>
  );
}

export function AnswerSources({
  sources,
  links = [],
  onSopLink,
}: {
  sources: AnswerSource[];
  /** Links to what the answer just did. */
  links?: AnswerSource[];
  onSopLink?: (slug: string, href: string) => void;
}) {
  if (sources.length === 0 && links.length === 0) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      {links.length > 0 && (
        <section aria-label="Links" className="contents">
          {links.map((link) => (
            <Chip key={link.href} source={link} action onSopLink={onSopLink} />
          ))}
        </section>
      )}
      {sources.length > 0 && (
        <section aria-label="Sources" className="contents">
          <span className="font-mono text-[10px] uppercase tracking-wide text-white/40">
            Sources
          </span>
          {sources.map((source) => (
            <Chip key={source.href} source={source} onSopLink={onSopLink} />
          ))}
        </section>
      )}
    </div>
  );
}
