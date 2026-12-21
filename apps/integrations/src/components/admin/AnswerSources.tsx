// The sources an answer used, as chips under it (lib/knowledge/answer-sources
// takes them off the end of the answer's markdown), each cut to about 20
// characters with the whole title on hover and for screen readers. A library document opens
// in the SOP panel, as its link in the answer would; anything off the
// dashboard opens in a new tab.

import { type AnswerSource, shortSourceLabel } from '@/lib/knowledge/answer-sources';
import { sopSlugFromHref } from '@/lib/sops/links';

const chipClass =
  'inline-flex max-w-[14rem] items-center truncate rounded-full border border-white/15 bg-white/5 px-2.5 py-0.5 text-xs text-white/75 transition-colors hover:border-[var(--pyre-gold)]/60 hover:text-[var(--pyre-gold)]';

export function AnswerSources({
  sources,
  onSopLink,
}: {
  sources: AnswerSource[];
  onSopLink?: (slug: string, href: string) => void;
}) {
  if (sources.length === 0) return null;
  return (
    <section aria-label="Sources" className="mt-2 flex flex-wrap items-center gap-1.5">
      <span className="font-mono text-[10px] uppercase tracking-wide text-white/40">Sources</span>
      {sources.map((source) => {
        const slug = sopSlugFromHref(source.href);
        if (slug && onSopLink) {
          return (
            <button
              key={source.href}
              type="button"
              aria-haspopup="dialog"
              title={source.label}
              className={chipClass}
              onClick={() => onSopLink(slug, source.href)}
            >
              {shortSourceLabel(source.label)}
            </button>
          );
        }
        const external = /^https?:\/\//i.test(source.href);
        return (
          <a
            key={source.href}
            href={source.href}
            title={source.label}
            className={chipClass}
            rel="noopener noreferrer"
            target={external ? '_blank' : undefined}
          >
            {shortSourceLabel(source.label)}
          </a>
        );
      })}
    </section>
  );
}
