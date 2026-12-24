// The artboards a social design exports at, in pixels (print sizes at
// 300dpi). The same table as apps/social/scripts/lib/sizes.ts, so a design
// imported from there keeps its sizes. Shared by the server and the browser.

export const SIZE_KEYS = [
  'square',
  'portrait',
  'landscape',
  'story',
  'reel',
  'small-menu',
  'postcard-4x6',
  'business-card',
  'index-card',
  'letter',
  'letter-landscape',
  'tall-menu',
] as const;

export type SizeKey = (typeof SIZE_KEYS)[number];

export interface Size {
  w: number;
  h: number;
  /** What people call it: "Instagram square", "Letter sheet". */
  label: string;
  /** Print artboards: bleed per edge in inches (0 for a full sheet with no trim). */
  bleedIn?: number;
  print: boolean;
}

export const SIZES: Record<SizeKey, Size> = {
  square: { w: 1080, h: 1080, label: 'Instagram square (1:1)', print: false },
  portrait: { w: 1080, h: 1350, label: 'Instagram portrait (4:5)', print: false },
  landscape: { w: 1080, h: 566, label: 'Landscape (1.91:1)', print: false },
  story: { w: 1080, h: 1920, label: 'Story (9:16)', print: false },
  reel: { w: 1080, h: 1920, label: 'Reel cover (9:16)', print: false },
  'small-menu': { w: 1080, h: 1920, label: 'Screen menu (9:16)', print: false },
  'postcard-4x6': {
    w: 1275,
    h: 1875,
    label: 'Postcard, 4×6 in',
    bleedIn: 0.125,
    print: true,
  },
  'business-card': {
    w: 1125,
    h: 675,
    label: 'Business card, 3.5×2 in',
    bleedIn: 0.125,
    print: true,
  },
  'index-card': { w: 1575, h: 975, label: 'Index card, 5×3 in', bleedIn: 0.125, print: true },
  letter: { w: 2550, h: 3300, label: 'Letter sheet, 8.5×11 in', bleedIn: 0, print: true },
  'letter-landscape': {
    w: 3300,
    h: 2550,
    label: 'Letter sheet, landscape',
    bleedIn: 0,
    print: true,
  },
  'tall-menu': { w: 1275, h: 3300, label: 'Tall menu, 4.25×11 in', bleedIn: 0, print: true },
};

export function isSizeKey(value: unknown): value is SizeKey {
  return typeof value === 'string' && (SIZE_KEYS as readonly string[]).includes(value);
}

export const DESIGN_KINDS = ['post', 'story', 'menu', 'card', 'sign', 'flyer', 'template'] as const;
export type DesignKind = (typeof DESIGN_KINDS)[number];

export const KIND_LABELS: Record<DesignKind, string> = {
  post: 'Posts',
  story: 'Stories',
  menu: 'Menus',
  card: 'Cards',
  sign: 'Signs',
  flyer: 'Flyers',
  template: 'Templates',
};

export function isDesignKind(value: unknown): value is DesignKind {
  return typeof value === 'string' && (DESIGN_KINDS as readonly string[]).includes(value);
}

/** The sizes a new design of this kind starts with. */
export const DEFAULT_SIZES: Record<DesignKind, SizeKey[]> = {
  post: ['square'],
  story: ['story'],
  menu: ['letter'],
  card: ['index-card'],
  sign: ['letter'],
  flyer: ['letter'],
  template: ['square'],
};

export type ExportFormat = 'png' | 'jpg';

export interface DesignSize {
  size: SizeKey;
  format: ExportFormat;
  /** PNG only: no white canvas behind the design, so the export keeps its alpha. */
  transparent?: boolean;
  /** Only these pages (1-based) at this size; every page when absent. */
  pages?: number[];
}
