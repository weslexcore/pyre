// What Pyre Agent reads of /admin/campaigns, on behalf of the person in the
// conversation: the campaigns themselves (type, run dates, goals), the
// tagged links generated for each placement with their short links and QR
// targets, the standalone short links, and how each campaign is doing — the
// numbers /admin/campaigns/performance shows, read against the goals the
// campaign committed to.
//
// Grants are the dashboard APIs', rule for rule:
//   - campaigns: GET /api/admin/campaigns (the list) and /api/admin/shortlinks
//     need the /admin/campaigns page; GET /api/admin/campaigns/[id] also lets
//     a /admin/journeys holder read one campaign (a journey's linked one). So
//     a journeys-only reader may look one campaign up by its id or slug, and
//     nothing else.
//   - campaign performance: GET /api/admin/campaign-performance takes either
//     page.
// Nothing here returns who created a campaign or a link (an email), nor any
// guest: performance is aggregates by campaign, placement, or utm_source.
//
// Performance numbers come from the same report the dashboard serves
// (lib/campaigns/performance-report): its five-minute cached copy, else a
// fresh build, else the last good report flagged stale. Only when nothing can
// be built does it fall back to the short-link clicks the store holds, and
// say so. Shaping is pure and split from the store reads so
// campaigns.test.ts needs no Redis or PostHog.
// Server-only.

import { easternDate, todayEastern } from '@pyre/schedule-core';
import {
  type CampaignGoal,
  listCampaignsWithLinks,
  slugifyCampaign,
  type UtmCampaign,
  type UtmLink,
} from '@pyre/webhook-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage, type PageAccess } from '@/components/admin/adminTools';
import { describeLink } from '@/lib/campaigns/describe';
import {
  elapsedFraction,
  GOAL_METRICS,
  GOAL_STATE_LABEL,
  goalMetricLabel,
  goalProgress,
  goalWindow,
} from '@/lib/campaigns/goals';
import { getPerformanceReport } from '@/lib/campaigns/performance-report';
import { type CampaignPhase, campaignPhase } from '@/lib/campaigns/phase';
import { PLACEMENT_GROUPS, placementByKey } from '@/lib/campaigns/placements';
import {
  loadShortLinkIndex,
  orphanShortlinks,
  type ShortLinkIndex,
  shortUrlFor,
} from '@/lib/campaigns/server';
import { CAMPAIGN_TYPES, campaignTypeLabel, type LinkRow } from '@/lib/campaigns/types';
import { listStandaloneShortLinks } from '@/lib/shortlinks/server';
import type { StandaloneShortLink } from '@/lib/shortlinks/types';
import type { AgentRead, AgentReader, ReadError } from './types';

export const CAMPAIGNS_HREF = '/admin/campaigns';
export const JOURNEYS_HREF = '/admin/journeys';
export const PERFORMANCE_HREF = '/admin/campaigns/performance';
export const SHORTLINKS_HREF = '/admin/campaigns/shortlinks';

export const campaignHref = (id: string) => `${CAMPAIGNS_HREF}/${encodeURIComponent(id)}`;

const DEFAULT_CAMPAIGNS = 25;
const MAX_CAMPAIGNS = 100;
const DEFAULT_LINKS = 40;
const MAX_LINKS = 150;
const DEFAULT_ROWS = 20;
const MAX_ROWS = 100;
const QUERY_CAP = 120;
const NOTES_PREVIEW = 300;
const LABEL_CAP = 160;

// --- Input helpers (the model's JSON is untrusted) ---

export function text(value: unknown, cap = QUERY_CAP): string {
  return typeof value === 'string' ? value.trim().slice(0, cap) : '';
}

export function limitOf(raw: unknown, fallback: number, max: number): number {
  const n = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
  return typeof n === 'number' && Number.isFinite(n)
    ? Math.min(Math.max(Math.trunc(n), 1), max)
    : fallback;
}

function oneOf<T extends string>(raw: unknown, allowed: readonly T[]): T | null {
  const v = text(raw, 40).toLowerCase();
  return (allowed as readonly string[]).includes(v) ? (v as T) : null;
}

/** Words of a query, minus the filler a question wraps a name in. */
const FILLER = new Set(['the', 'a', 'an', 'our', 'for', 'of', 'campaign', 'campaigns']);
export function queryWords(query: string): string[] {
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const kept = words.filter((w) => !FILLER.has(w));
  return kept.length > 0 ? kept : words;
}

// --- Campaign status / matching ---

export const CAMPAIGN_STATUS_FILTERS = [
  'active',
  'live',
  'upcoming',
  'ended',
  'archived',
  'all',
] as const;
export type CampaignStatusFilter = (typeof CAMPAIGN_STATUS_FILTERS)[number];

export function statusFilterOf(raw: unknown, fallback: CampaignStatusFilter): CampaignStatusFilter {
  const v = text(raw, 20).toLowerCase();
  if (v === 'running' || v === 'current') return 'live';
  if (v === 'past' || v === 'finished' || v === 'over') return 'ended';
  if (v === 'any' || v === 'every') return 'all';
  return oneOf(v, CAMPAIGN_STATUS_FILTERS) ?? fallback;
}

/** "active" is the list API's default: everything not archived. */
export function statusMatches(phase: CampaignPhase, filter: CampaignStatusFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'active') return phase !== 'archived';
  return phase === filter;
}

/**
 * Campaigns a lookup names: an exact id or slug (or the slug the words
 * spell) first, then every campaign whose name or slug holds all the words.
 */
export function matchCampaigns(campaigns: UtmCampaign[], query: string): UtmCampaign[] {
  const q = query.trim().toLowerCase();
  if (!q) return campaigns;
  const exact = campaigns.filter(
    (c) =>
      c.id.toLowerCase() === q ||
      c.slug.toLowerCase() === q ||
      c.slug.toLowerCase() === slugifyCampaign(q) ||
      c.name.trim().toLowerCase() === q
  );
  if (exact.length > 0) return exact;
  const words = queryWords(q);
  return campaigns.filter((c) => {
    const hay = `${c.name} ${c.slug} ${c.type}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** A journeys-only reader may open one campaign, by its id or slug only. */
export function exactCampaign(campaigns: UtmCampaign[], query: string): UtmCampaign | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  return campaigns.find((c) => c.id.toLowerCase() === q || c.slug.toLowerCase() === q) ?? null;
}

function typeOf(raw: unknown): string | null {
  const v = text(raw, 40).toLowerCase();
  if (!v) return null;
  const hit = CAMPAIGN_TYPES.find((t) => t.key === v || t.label.toLowerCase() === v);
  return hit?.key ?? null;
}

// --- Links ---

/**
 * Link records with their short link attached — the join toLinkRows makes
 * for the detail page, without its write-back of a legacy code (a read never
 * writes).
 */
export function joinLinks(
  campaign: Pick<UtmCampaign, 'slug'>,
  links: UtmLink[],
  index: ShortLinkIndex
): LinkRow[] {
  const candidates = index.bySlug.get(campaign.slug.toLowerCase()) ?? [];
  return links.map((link) => {
    let short = link.shortCode ? index.byCode.get(link.shortCode) : undefined;
    if (!short) short = candidates.find((s) => s.url === link.url);
    return {
      ...link,
      shortCode: short ? short.code : '',
      shortUrl: short ? shortUrlFor(short.code) : null,
      clicks: short ? Number(short.clicks) || 0 : 0,
    };
  });
}

function placementGroupLabel(key: string): string {
  const group = placementByKey(key)?.group;
  return group ? (PLACEMENT_GROUPS.find((g) => g.key === group)?.label ?? '') : '';
}

/** Words a link search runs against: placement, group, note, variant, utm values, code. */
function linkHaystack(link: LinkRow): string {
  return [
    describeLink(link),
    placementGroupLabel(link.placementKey),
    link.placementKey,
    link.label,
    link.variant,
    link.source,
    link.medium,
    link.content,
    link.shortCode,
  ]
    .join(' ')
    .toLowerCase();
}

/** Whether a link sits on a placement: its key, its group, or words of its label. */
export function placementMatches(link: LinkRow, placement: string): boolean {
  const p = placement.trim().toLowerCase();
  if (!p) return true;
  if (link.placementKey === p) return true;
  const def = placementByKey(link.placementKey);
  if (def && (def.group === p || placementGroupLabel(link.placementKey).toLowerCase() === p)) {
    return true;
  }
  const hay = `${describeLink(link)} ${link.source} ${link.medium}`.toLowerCase();
  return queryWords(p).every((w) => hay.includes(w));
}

/**
 * Items scored by how many query words they hold: those holding every word,
 * or — when none does — those holding the most, flagged partial.
 */
export function rankByWords<T>(
  items: T[],
  query: string,
  haystack: (item: T) => string
): { hits: T[]; partial: boolean } {
  const words = queryWords(query);
  if (words.length === 0) return { hits: items, partial: false };
  const scored = items.map((item) => {
    const hay = haystack(item);
    return { item, score: words.filter((w) => hay.includes(w)).length };
  });
  const best = Math.max(0, ...scored.map((s) => s.score));
  if (best === 0) return { hits: [], partial: false };
  return {
    hits: scored.filter((s) => s.score === best).map((s) => s.item),
    partial: best < words.length,
  };
}

const ymdOf = (ms: number) => (ms > 0 ? easternDate(new Date(ms)) : null);

export function linkView(link: LinkRow) {
  const placement = placementByKey(link.placementKey);
  return {
    placement: describeLink(link),
    ...(link.label ? { note: link.label.slice(0, LABEL_CAP) } : {}),
    group: placementGroupLabel(link.placementKey) || 'Other',
    shortUrl: link.shortUrl,
    url: link.url,
    // The QR on the dashboard encodes the short link when there is one.
    qrTarget: link.shortUrl ?? link.url,
    pasteShort: placement?.preferShort ?? false,
    clicks: link.clicks,
    created: ymdOf(Number(link.createdAt)),
  };
}

function goalsLine(goals: CampaignGoal[]): string | null {
  if (!goals?.length) return null;
  return goals.map((g) => `${goalMetricLabel(g.metric)} ${g.target}`).join(', ');
}

// --- campaigns: pure shaping ---

export interface CampaignsInput {
  campaign: string;
  status: CampaignStatusFilter;
  type: string | null;
  link: string;
  placement: string;
  standalone: boolean;
  limit: number;
}

export function parseCampaignsInput(input: Record<string, unknown>): CampaignsInput {
  const campaign = text(input.campaign ?? input.id ?? input.slug ?? input.name);
  return {
    campaign,
    status: statusFilterOf(input.status, campaign ? 'all' : 'active'),
    type: typeOf(input.type),
    link: text(input.link ?? input.query),
    placement: text(input.placement, 60),
    standalone: input.includeStandalone !== false && input.standalone !== false,
    limit: limitOf(input.limit, campaign ? DEFAULT_LINKS : DEFAULT_CAMPAIGNS, MAX_LINKS),
  };
}

export interface CampaignData {
  campaign: UtmCampaign;
  links: LinkRow[];
  /** Short links under this campaign's slug that no link record claims. */
  orphans: Array<{ code: string; shortUrl: string; url: string; label: string; clicks: number }>;
}

function campaignClicksOf(data: CampaignData): number {
  return (
    data.links.reduce((n, l) => n + l.clicks, 0) + data.orphans.reduce((n, o) => n + o.clicks, 0)
  );
}

function campaignLine(data: CampaignData, today: string) {
  const c = data.campaign;
  const goals = goalsLine(c.goals);
  return {
    id: c.id,
    name: c.name,
    slug: c.slug,
    type: campaignTypeLabel(c.type),
    phase: campaignPhase(c, today),
    starts: c.startsAt || null,
    ends: c.endsAt || null,
    links: data.links.length,
    clicks: campaignClicksOf(data),
    ...(goals ? { goals } : {}),
    url: campaignHref(c.id),
  };
}

/** One campaign in full: its run, goals, and every link (filtered by link / placement). */
export function shapeCampaignDetail(data: CampaignData, input: CampaignsInput, today: string) {
  const c = data.campaign;
  let links = data.links;
  if (input.placement) links = links.filter((l) => placementMatches(l, input.placement));
  let partial = false;
  if (input.link) {
    const ranked = rankByWords(links, input.link, linkHaystack);
    links = ranked.hits;
    partial = ranked.partial;
  }
  links = [...links].sort((a, b) => b.clicks - a.clicks || a.createdAt - b.createdAt);
  const shown = links.slice(0, input.limit);
  const searching = !!(input.link || input.placement);
  const orphans = searching ? [] : data.orphans.slice(0, 20);
  return {
    today,
    campaign: {
      id: c.id,
      name: c.name,
      slug: c.slug,
      type: campaignTypeLabel(c.type),
      phase: campaignPhase(c, today),
      starts: c.startsAt || null,
      ends: c.endsAt || null,
      destination: c.destinationUrl || null,
      ...(c.notes
        ? {
            notes: c.notes.length > NOTES_PREVIEW ? `${c.notes.slice(0, NOTES_PREVIEW)}…` : c.notes,
          }
        : {}),
      goals: (c.goals ?? []).map((g) => ({
        metric: g.metric,
        label: goalMetricLabel(g.metric),
        target: g.target,
      })),
      totalLinks: data.links.length,
      clicks: campaignClicksOf(data),
      status: c.status,
      /** What suggest_campaign_edit is made against. */
      updatedAt: c.updatedAt,
      url: campaignHref(c.id),
    },
    count: links.length,
    links: shown.map(linkView),
    ...(orphans.length > 0
      ? {
          otherShortLinks: orphans.map((o) => ({
            label: o.label.slice(0, LABEL_CAP) || null,
            shortUrl: o.shortUrl,
            url: o.url,
            clicks: o.clicks,
          })),
        }
      : {}),
    ...(partial ? { note: 'No link matched every word; these matched the most.' } : {}),
    truncated: links.length > shown.length,
  };
}

/** The campaign list: one line each, newest first, filtered by status and type. */
export function shapeCampaignList(all: CampaignData[], input: CampaignsInput, today: string) {
  const rows = all
    .filter((d) => statusMatches(campaignPhase(d.campaign, today), input.status))
    .filter((d) => !input.type || d.campaign.type === input.type)
    .sort((a, b) => Number(b.campaign.createdAt) - Number(a.campaign.createdAt));
  const limit = Math.min(input.limit, MAX_CAMPAIGNS);
  const shown = rows.slice(0, limit);
  return {
    today,
    url: CAMPAIGNS_HREF,
    status: input.status,
    count: rows.length,
    campaigns: shown.map((d) => campaignLine(d, today)),
    truncated: rows.length > shown.length,
  };
}

/**
 * Links across campaigns (and the standalone short links) matching a
 * search — "the short link for the gym flyer".
 */
export function shapeLinkSearch(
  all: CampaignData[],
  standalone: StandaloneShortLink[],
  input: CampaignsInput,
  today: string
) {
  type Hit =
    | { kind: 'campaign'; data: CampaignData; link: LinkRow }
    | { kind: 'standalone'; link: StandaloneShortLink };
  const scoped = all
    .filter((d) => statusMatches(campaignPhase(d.campaign, today), input.status))
    .filter((d) => !input.type || d.campaign.type === input.type);
  let hits: Hit[] = scoped.flatMap((data) =>
    data.links
      .filter((link) => !input.placement || placementMatches(link, input.placement))
      .map((link) => ({ kind: 'campaign' as const, data, link }))
  );
  // A standalone short link has no placement; only a word search reaches it.
  if (input.link && input.standalone && !input.placement) {
    hits = hits.concat(standalone.map((link) => ({ kind: 'standalone' as const, link })));
  }
  let partial = false;
  if (input.link) {
    const ranked = rankByWords(hits, input.link, (h) =>
      h.kind === 'campaign'
        ? `${linkHaystack(h.link)} ${h.data.campaign.name} ${h.data.campaign.slug}`.toLowerCase()
        : `${h.link.label} ${h.link.code} ${h.link.url} ${h.link.campaign?.name ?? ''}`.toLowerCase()
    );
    hits = ranked.hits;
    partial = ranked.partial;
  }
  hits.sort((a, b) => b.link.clicks - a.link.clicks);
  const limit = Math.min(input.limit, MAX_LINKS);
  const shown = hits.slice(0, limit);
  return {
    today,
    url: CAMPAIGNS_HREF,
    count: hits.length,
    links: shown.map((h) =>
      h.kind === 'campaign'
        ? {
            campaign: h.data.campaign.name,
            campaignUrl: campaignHref(h.data.campaign.id),
            ...linkView(h.link),
          }
        : {
            campaign: h.link.campaign?.name ?? null,
            placement: 'Standalone short link',
            ...(h.link.label ? { note: h.link.label.slice(0, LABEL_CAP) } : {}),
            shortUrl: h.link.shortUrl,
            url: h.link.url,
            qrTarget: h.link.shortUrl,
            clicks: h.link.clicks,
            created: ymdOf(h.link.createdAt),
            campaignUrl: SHORTLINKS_HREF,
          }
    ),
    ...(partial ? { note: 'No link matched every word; these matched the most.' } : {}),
    truncated: hits.length > shown.length,
  };
}

// --- campaigns: the read ---

async function loadCampaignData(): Promise<CampaignData[]> {
  const all = await listCampaignsWithLinks();
  const index = await loadShortLinkIndex(all.flatMap((c) => c.links));
  return all.map(({ campaign, links }) => {
    const rows = joinLinks(campaign, links, index);
    return { campaign, links: rows, orphans: orphanShortlinks(campaign, rows, index) };
  });
}

export function canReadCampaigns(access: PageAccess): boolean {
  return canViewPage(access, CAMPAIGNS_HREF) || canViewPage(access, JOURNEYS_HREF);
}

export async function readCampaigns(
  reader: AgentReader,
  raw: Record<string, unknown>,
  load: () => Promise<CampaignData[]> = loadCampaignData,
  loadStandalone: () => Promise<StandaloneShortLink[]> = async () =>
    (await listStandaloneShortLinks()).links
): Promise<Record<string, unknown> | ReadError> {
  const input = parseCampaignsInput(raw);
  const today = todayEastern();
  const full = canViewPage(reader.access, CAMPAIGNS_HREF);
  if (!full && !input.campaign) {
    return {
      error:
        'Listing campaigns needs the Campaigns page. With Journeys access you can open one campaign by its id or slug.',
      status: 403,
    };
  }

  const all = await load();
  if (input.campaign) {
    const campaigns = all.map((d) => d.campaign);
    const matches = full
      ? matchCampaigns(campaigns, input.campaign)
      : [exactCampaign(campaigns, input.campaign)].filter((c): c is UtmCampaign => !!c);
    if (matches.length === 0) {
      return { error: `No campaign matches "${input.campaign}".`, status: 404 };
    }
    if (matches.length > 1) {
      const ids = new Set(matches.map((m) => m.id));
      return {
        ...shapeCampaignList(
          all.filter((d) => ids.has(d.campaign.id)),
          { ...input, status: 'all' },
          today
        ),
        note: `"${input.campaign}" matches ${matches.length} campaigns; ask again with one's slug for its links.`,
      };
    }
    const data = all.find((d) => d.campaign.id === matches[0].id) as CampaignData;
    return shapeCampaignDetail(data, input, today);
  }

  if (input.link || input.placement) {
    const standalone =
      input.link && input.standalone && !input.placement ? await loadStandalone() : [];
    return shapeLinkSearch(all, standalone, input, today);
  }
  return shapeCampaignList(all, input, today);
}

export const campaignsRead: AgentRead = {
  canRead: canReadCampaigns,
  noAccess: 'Campaigns are on the Campaigns page, which this person does not hold.',
  read: (_db: SupabaseClient, reader, input) => readCampaigns(reader, input),
};

// --- campaign performance ---

export const PERFORMANCE_METRICS = [
  'clicks',
  'pageviews',
  'visitors',
  'mailingListSignups',
  'introOfferSignups',
  'bookings',
  'introPurchases',
  'creditPacks',
  'memberships',
] as const;
export type PerformanceMetric = (typeof PERFORMANCE_METRICS)[number];
type Counts = Record<PerformanceMetric, number>;

/** The report windows the performance API caches. */
export const REPORT_DAYS = [7, 30, 90] as const;

/** The fields of the cached /api/admin/campaign-performance report this reads. */
export interface PerformanceReport {
  generatedAt: string;
  days: number;
  stale?: boolean;
  campaigns: Array<
    Omit<Counts, 'clicks'> & {
      id: string;
      name: string;
      slug: string;
      shortlinkClicks: number;
      goals?: CampaignGoal[];
      linkPerformance?: Array<Counts & { id: string; label: string }>;
    }
  >;
  sources: Array<Omit<Counts, 'clicks'> & { source: string; shortlinkClicks: number }>;
  posthog?: { configured?: boolean; missingEvents?: string[]; error?: string | null };
  /** Set by the clicks-only fallback: no conversion or visit numbers at all. */
  clicksOnly?: boolean;
}

const METRIC_ALIASES: Record<string, PerformanceMetric> = {
  click: 'clicks',
  taps: 'clicks',
  views: 'pageviews',
  visits: 'visitors',
  signups: 'mailingListSignups',
  emailsignups: 'mailingListSignups',
  mailinglist: 'mailingListSignups',
  introsignups: 'introOfferSignups',
  booking: 'bookings',
  purchases: 'introPurchases',
  intropurchases: 'introPurchases',
  packs: 'creditPacks',
  creditpacks: 'creditPacks',
  membership: 'memberships',
};

export function metricOf(raw: unknown): PerformanceMetric | null {
  const v = text(raw, 40);
  if (!v) return null;
  const exact = PERFORMANCE_METRICS.find((m) => m.toLowerCase() === v.toLowerCase());
  if (exact) return exact;
  return METRIC_ALIASES[v.toLowerCase().replace(/[^a-z]/g, '')] ?? null;
}

/** Snap a window to the report's: 7, 30 or 90 days. */
export function reportDaysOf(raw: unknown): { days: number; clipped: boolean } | null {
  const n = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null;
  const days = REPORT_DAYS.find((d) => d >= n) ?? 90;
  return { days, clipped: n > 90 };
}

export const PERFORMANCE_GROUPS = ['campaign', 'placement', 'source'] as const;
export type PerformanceGroup = (typeof PERFORMANCE_GROUPS)[number];

export interface PerformanceInput {
  campaign: string;
  status: CampaignStatusFilter;
  days: number | null;
  clipped: boolean;
  groupBy: PerformanceGroup;
  metrics: PerformanceMetric[];
  sortBy: PerformanceMetric;
  hideEmpty: boolean;
  limit: number;
}

export function parsePerformanceInput(input: Record<string, unknown>): PerformanceInput {
  const campaign = text(input.campaign ?? input.id ?? input.slug ?? input.name);
  const window = reportDaysOf(input.days);
  const rawMetrics = Array.isArray(input.metrics)
    ? input.metrics
    : typeof input.metrics === 'string'
      ? input.metrics.split(',')
      : [];
  const picked = [
    ...new Set(
      rawMetrics
        .slice(0, 20)
        .map(metricOf)
        .filter((m): m is PerformanceMetric => !!m)
    ),
  ];
  const metrics = picked.length > 0 ? picked : [...PERFORMANCE_METRICS];
  const sortBy = metricOf(input.sortBy) ?? (metrics.includes('visitors') ? 'visitors' : metrics[0]);
  const groupRaw = text(input.groupBy, 20).toLowerCase();
  const groupBy: PerformanceGroup =
    groupRaw === 'link' || groupRaw === 'links' || groupRaw === 'placements'
      ? 'placement'
      : groupRaw === 'channel' || groupRaw === 'utm_source'
        ? 'source'
        : (oneOf(groupRaw, PERFORMANCE_GROUPS) ?? 'campaign');
  return {
    campaign,
    status: statusFilterOf(input.status, 'all'),
    days: window?.days ?? null,
    clipped: window?.clipped ?? false,
    groupBy,
    metrics: metrics.includes(sortBy) ? metrics : [...metrics, sortBy],
    sortBy,
    hideEmpty: input.hideEmpty !== false,
    limit: limitOf(input.limit, DEFAULT_ROWS, MAX_ROWS),
  };
}

function pick(counts: Partial<Counts>, metrics: PerformanceMetric[]): Partial<Counts> {
  const out: Partial<Counts> = {};
  for (const m of metrics) out[m] = Number(counts[m]) || 0;
  return out;
}

function countsOfRow(row: Omit<Counts, 'clicks'> & { shortlinkClicks: number }): Counts {
  return { ...row, clicks: Number(row.shortlinkClicks) || 0 } as Counts;
}

/** The goal readout the campaign's stats panel shows, flattened. */
export function goalsReadout(
  campaign: UtmCampaign,
  counts: Counts,
  today: string,
  untracked: Set<string>,
  clicksOnly: boolean
) {
  const phase = campaignPhase(campaign, today);
  const elapsed = elapsedFraction(campaign, today);
  return (campaign.goals ?? []).map((goal) => {
    const def = GOAL_METRICS.find((m) => m.key === goal.metric);
    const tracked = clicksOnly
      ? goal.metric === 'clicks'
      : !(def?.event && untracked.has(def.event));
    const p = goalProgress(goal, {
      value: Number(counts[goal.metric as PerformanceMetric]) || 0,
      phase,
      elapsed,
      tracked,
    });
    return {
      goal: p.label,
      target: p.target,
      value: p.value,
      pct: Math.round(p.pct * 100),
      ...(p.expected !== null ? { expectedByNow: p.expected } : {}),
      state: GOAL_STATE_LABEL[p.state],
    };
  });
}

/**
 * The report, narrowed and grouped. `campaigns` is the store's list (for
 * phase, dates, goals); the report carries the numbers.
 */
export function shapePerformance(
  report: PerformanceReport,
  campaigns: UtmCampaign[],
  input: PerformanceInput,
  today: string,
  scope: UtmCampaign[] | null
) {
  const byId = new Map(campaigns.map((c) => [c.id, c]));
  const untracked = new Set(report.posthog?.missingEvents ?? []);
  const clicksOnly = !!report.clicksOnly;
  const scopeIds = scope ? new Set(scope.map((c) => c.id)) : null;
  const inScope = report.campaigns.filter((row) => {
    if (scopeIds) return scopeIds.has(row.id);
    const c = byId.get(row.id);
    return c ? statusMatches(campaignPhase(c, today), input.status) : input.status === 'all';
  });
  const metrics = clicksOnly ? input.metrics.filter((m) => m === 'clicks') : input.metrics;
  const sortBy = clicksOnly ? 'clicks' : input.sortBy;
  const nonEmpty = (c: Partial<Counts>) => metrics.some((m) => (Number(c[m]) || 0) > 0);

  let rows: Array<Record<string, unknown> & { _sort: number }>;
  let hidden = 0;
  if (input.groupBy === 'source') {
    rows = (report.sources ?? []).map((s) => {
      const counts = countsOfRow(s);
      return { source: s.source, ...pick(counts, metrics), _sort: counts[sortBy] };
    });
  } else if (input.groupBy === 'placement') {
    rows = inScope.flatMap((row) =>
      (row.linkPerformance ?? []).map((link) => ({
        campaign: row.name,
        placement:
          link.id === 'unknown'
            ? 'No single link (attributed to the campaign only)'
            : link.label.slice(0, LABEL_CAP),
        ...pick(link, metrics),
        _sort: Number(link[sortBy]) || 0,
      }))
    );
  } else {
    rows = inScope.map((row) => {
      const counts = countsOfRow(row);
      const c = byId.get(row.id);
      const goals = c ? goalsReadout(c, counts, today, untracked, clicksOnly) : [];
      return {
        campaign: row.name,
        slug: row.slug,
        ...(c ? { phase: campaignPhase(c, today) } : {}),
        ...pick(counts, metrics),
        ...(goals.length > 0 ? { goals } : {}),
        ...(c ? { url: campaignHref(c.id) } : {}),
        _sort: counts[sortBy],
      };
    });
  }
  // A named campaign always shows; otherwise rows with nothing to report are counted, not listed.
  if (input.hideEmpty && !(scope && input.groupBy === 'campaign')) {
    const kept = rows.filter((r) => nonEmpty(r as Partial<Counts>));
    hidden = rows.length - kept.length;
    rows = kept;
  }
  rows.sort((a, b) => b._sort - a._sort);
  const shown = rows.slice(0, input.limit).map(({ _sort, ...rest }) => rest);

  const generated = Date.parse(report.generatedAt);
  const to = Number.isNaN(generated) ? today : easternDate(new Date(generated));
  const from = easternDate(
    new Date((Number.isNaN(generated) ? Date.now() : generated) - report.days * 86_400_000)
  );
  const notes: string[] = [];
  if (clicksOnly) {
    notes.push(
      'Visits, signups, bookings and purchases are not cached right now, so only short-link clicks are shown; opening the Campaign Performance page loads the rest.'
    );
  } else if (report.stale) {
    notes.push(`PostHog did not answer; these are the last good numbers, from ${to}.`);
  }
  if (untracked.size > 0) {
    notes.push(`Never received from the site (reads as zero): ${[...untracked].join(', ')}.`);
  }
  if (input.clipped) notes.push('The report reaches back 90 days at most.');
  notes.push('Clicks are all-time short-link taps; every other number is within the window.');
  return {
    days: report.days,
    from,
    to,
    groupBy: input.groupBy,
    sortBy,
    metrics,
    count: rows.length,
    rows: shown,
    ...(hidden > 0 ? { emptyHidden: hidden } : {}),
    truncated: rows.length > shown.length,
    notes,
    url: scope && scope.length === 1 ? campaignHref(scope[0].id) : PERFORMANCE_HREF,
  };
}

/**
 * The report the dashboard serves for the window: its five-minute cached
 * copy, else a fresh build (cached for the page too), else the last good
 * one flagged stale. Null only when nothing could be built.
 */
async function dashboardReport(days: number): Promise<PerformanceReport | null> {
  try {
    const report = await getPerformanceReport(days);
    return report?.campaigns ? (report as unknown as PerformanceReport) : null;
  } catch (error) {
    console.warn('[pyre-agent] campaign performance build failed:', error);
    return null;
  }
}

const ZERO = {
  pageviews: 0,
  visitors: 0,
  mailingListSignups: 0,
  introOfferSignups: 0,
  bookings: 0,
  introPurchases: 0,
  creditPacks: 0,
  memberships: 0,
};

/** With nothing cached: the short-link clicks the store holds, and nothing else. */
export function clicksOnlyReport(data: CampaignData[], days: number): PerformanceReport {
  return {
    generatedAt: new Date().toISOString(),
    days,
    clicksOnly: true,
    sources: [],
    campaigns: data.map((d) => ({
      id: d.campaign.id,
      name: d.campaign.name,
      slug: d.campaign.slug,
      goals: d.campaign.goals,
      shortlinkClicks: campaignClicksOf(d),
      ...ZERO,
      linkPerformance: [
        ...d.links.map((l) => ({
          id: l.id,
          label: l.label ? `${describeLink(l)} (${l.label})` : describeLink(l),
          clicks: l.clicks,
          ...ZERO,
        })),
        ...d.orphans.map((o) => ({
          id: `short:${o.code}`,
          label: o.label || `Short link ${o.code}`,
          clicks: o.clicks,
          ...ZERO,
        })),
      ],
    })),
  };
}

export interface PerformanceDeps {
  listCampaigns: () => Promise<UtmCampaign[]>;
  report: (days: number) => Promise<PerformanceReport | null>;
  fallback: (days: number) => Promise<PerformanceReport>;
}

const performanceDeps: PerformanceDeps = {
  listCampaigns: async () => (await listCampaignsWithLinks()).map((c) => c.campaign),
  report: dashboardReport,
  fallback: async (days) => clicksOnlyReport(await loadCampaignData(), days),
};

export async function readCampaignPerformance(
  _reader: AgentReader,
  raw: Record<string, unknown>,
  deps: PerformanceDeps = performanceDeps
): Promise<Record<string, unknown> | ReadError> {
  const input = parsePerformanceInput(raw);
  const today = todayEastern();
  const campaigns = await deps.listCampaigns();

  let scope: UtmCampaign[] | null = null;
  if (input.campaign) {
    scope = matchCampaigns(campaigns, input.campaign);
    if (scope.length === 0) {
      return { error: `No campaign matches "${input.campaign}".`, status: 404 };
    }
  }

  // One campaign without a window is read the way its stats panel reads its
  // goals: the shortest report window that reaches back to its start.
  let days = input.days ?? 30;
  let coversRun: boolean | null = null;
  if (scope?.length === 1 && input.days === null) {
    const w = goalWindow(scope[0], today);
    days = w.days;
    coversRun = w.coversRun;
  }

  const report = (await deps.report(days)) ?? (await deps.fallback(days));
  const shaped = shapePerformance(report, campaigns, input, today, scope);
  if (coversRun === false) {
    shaped.notes.push('The campaign started more than 90 days ago; counts cover only the last 90.');
  }
  return {
    ...shaped,
    ...(scope && scope.length > 1 ? { matched: scope.map((c) => c.name) } : {}),
  };
}

export const campaignPerformanceRead: AgentRead = {
  canRead: canReadCampaigns,
  noAccess: 'Campaign performance is on the Campaigns page, which this person does not hold.',
  read: (_db: SupabaseClient, reader, input) => readCampaignPerformance(reader, input),
};
