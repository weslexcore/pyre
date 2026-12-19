import type { GiftCardData } from './types.ts';

const DEFAULT_LEDE = 'SELF CARE TOGETHER';

/**
 * Render two `<section class="page">`s per card (front, then back) into `root`, numbered from 1,
 * so a batch exports as paired PNGs ready for double-sided printing: card N is pages 2N-1 (front)
 * and 2N (back). Set `pages` in post.config.ts to `cards.length * 2`.
 */
export function renderGiftCards(cards: GiftCardData[], root: HTMLElement): void {
  root.replaceChildren(
    ...cards.flatMap((card, i) => [
      wrapPage(buildFront(card), i * 2 + 1),
      wrapPage(buildBack(card), i * 2 + 2),
    ])
  );
  // pages.js may have already run against an empty body; re-apply the active page.
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

/** "$50" for numbers (cents only when needed); strings print as given. */
export function formatValue(value: NonNullable<GiftCardData['value']>): string {
  if (typeof value !== 'number') return value;
  return Number.isInteger(value) ? `$${value}` : `$${value.toFixed(2)}`;
}

function wrapPage(content: HTMLElement, pageNumber: number): HTMLElement {
  const page = document.createElement('section');
  page.className = 'page';
  page.dataset.page = String(pageNumber);
  page.append(content);
  return page;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/* Front: the same black brand face used on the voucher cards. */
function buildFront(card: GiftCardData): HTMLElement {
  const article = el('article', 'tpl-gift-card tpl-gift-card--front post');
  if (card.accent) article.dataset.accent = card.accent;

  const tagline = el('p', 'tpl-gift-card__tagline');
  tagline.append('Sauna ', el('span', 'tpl-gift-card__plus', '+'), ' Cold Plunge');

  article.append(
    el('h1', 'tpl-gift-card__wordmark', 'Pyre'),
    tagline,
    el('span', 'tpl-gift-card__cite', 'pyresauna.com · @pyre_sauna')
  );
  return article;
}

/* Back: header on top, full-width amount and code rows in the middle, lede + redeem note along
   the bottom. With no QR code the rows run edge to edge of the safe area. */
function buildBack(card: GiftCardData): HTMLElement {
  const article = el('article', 'tpl-gift-card tpl-gift-card--back post');
  if (card.accent) article.dataset.accent = card.accent;

  const header = el('header', 'tpl-gift-card__header');
  const logo = el('img', 'tpl-gift-card__logo');
  logo.src = new URL('../../shared/logos/pyre_logo_gold.svg', import.meta.url).href;
  logo.alt = 'Pyre';
  header.append(el('span', 'tpl-gift-card__eyebrow', 'Gift card'), logo);

  const fields = el('div', 'tpl-gift-card__fields');
  fields.append(buildValue(card), buildCode(card));
  const names = buildNames(card);
  if (names) fields.append(names);

  const footer = el('footer', 'tpl-gift-card__footer');
  const redeem = el('span', 'tpl-gift-card__redeem');
  redeem.append('Enter the code at checkout', document.createElement('br'), 'pyresauna.com');
  footer.append(el('p', 'tpl-gift-card__lede', card.lede ?? DEFAULT_LEDE), redeem);

  article.append(header, fields, footer);
  return article;
}

/* "$50" when a value is given; otherwise a "$" and a ruled line to hand-write the amount on. */
function buildValue(card: GiftCardData): HTMLElement {
  if (card.value !== undefined) {
    return el('h1', 'tpl-gift-card__value', formatValue(card.value));
  }
  const value = el('h1', 'tpl-gift-card__value tpl-gift-card__value--blank');
  value.append(el('span', 'tpl-gift-card__currency', '$'), el('span', 'tpl-gift-card__write-in'));
  return value;
}

/* "code: PYRE-…" when a code is given; otherwise the label and a ruled line to hand-write it on. */
function buildCode(card: GiftCardData): HTMLElement {
  const row = el('p', 'tpl-gift-card__code');
  row.append(
    el('span', 'tpl-gift-card__code-label', 'Code:'),
    card.code === undefined
      ? el('span', 'tpl-gift-card__write-in')
      : el('strong', 'tpl-gift-card__code-value', card.code)
  );
  if (card.expires) row.append(el('span', 'tpl-gift-card__expiry', card.expires));
  return row;
}

function buildNames(card: GiftCardData): HTMLElement | null {
  const parts: string[] = [];
  if (card.to) parts.push(`For ${card.to}`);
  if (card.from) parts.push(`From ${card.from}`);
  if (parts.length === 0) return null;
  return el('p', 'tpl-gift-card__names', parts.join(' · '));
}
