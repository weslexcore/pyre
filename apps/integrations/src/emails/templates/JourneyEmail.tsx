import { Button, Hr, Img, Link, Text } from '@react-email/components';
import type { ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { isSafeHref } from '@/lib/email/journeys/inline-markdown';
import { BUTTON_COLORS, type EmailBlockInput, type TextAlign } from '@/lib/email/journeys/schema';
import { restoreFills } from '@/lib/email/templates/markdown';
import type { SlotBlock } from '@/lib/email/templates/schema';
import { button, COLORS, EmailLayout, heading, text } from '../components/EmailLayout';
import { markdownTable } from '../components/markdownTable';
import { type EmailUtmSource, journeyLink, journeyLinkContent } from '../components/utm';
import type { JourneyEmailProps } from '../types';

// The one template behind every dashboard-built journey email: an ordered list
// of blocks (written in /admin/journeys, merge fields already filled) laid out
// in the standard branded shell. Copy lives in the journey definition, not
// here — this file only decides how each block type looks.
//
// Text is Markdown (react-markdown + GFM, as in AdminMessage): headings, lists,
// quotes, code, tables, rules, bold/italic/strikethrough, links and images. Each
// element is drawn with inline styles, since email clients drop stylesheets.
// Raw HTML is never rendered, links and images must be absolute https/mailto,
// and every link is tagged for the journey and step it came from.

const linkStyle = { color: COLORS.creme, textDecoration: 'underline' };
const body = { ...text, whiteSpace: 'normal' };
const subheading = { ...heading, fontSize: '18px', lineHeight: '26px', margin: '24px 0 12px' };
const minorHeading = { ...subheading, fontSize: '16px', lineHeight: '24px', margin: '20px 0 8px' };
const list = { ...body, margin: '0 0 16px', paddingLeft: '24px' };
const listItem = { margin: '0 0 8px' };
const quote = {
  ...body,
  borderLeft: `2px solid ${COLORS.sky}`,
  fontStyle: 'italic',
  margin: '0 0 16px',
  opacity: 0.85,
  paddingLeft: '12px',
};
const inlineCode = {
  backgroundColor: COLORS.blackSoft,
  borderRadius: '3px',
  fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace",
  fontSize: '14px',
  padding: '1px 4px',
};

type HastNode = { value?: unknown; children?: unknown[] };

/** The visible text of a Markdown element, for naming a link in utm_content. */
function plainText(node: HastNode | undefined): string {
  if (!node) return '';
  if (typeof node.value === 'string') return node.value;
  return (node.children ?? []).map((c) => plainText(c as HastNode)).join('');
}

/**
 * A style lined up as the block asks. Set on each element rather than a
 * wrapper, since some mail clients (desktop Outlook) don't pass text-align
 * down. Unset leaves the style as it was, so older emails render unchanged.
 */
const aligned = <S extends object>(style: S, align: TextAlign | undefined) =>
  align ? { ...style, textAlign: align } : style;

/**
 * Where a link in the email points. Journey and newsletter links to our site
 * are tagged for attribution; a template moved out of code (TemplateEmail)
 * keeps every link exactly as its send gave it — a claim link, a booking
 * link already tagged for its partner.
 */
interface LinkOptions {
  campaign: string;
  stepKey?: string;
  utmSource: EmailUtmSource;
  tagLinks: boolean;
  /**
   * The values a template's fields were filled with, held out of the
   * Markdown as placeholders (lib/email/templates/markdown) and put back
   * once it is parsed.
   */
  fills?: readonly string[];
}

function sentHref(href: string, content: string, o: LinkOptions): string {
  return o.tagLinks ? journeyLink(href, o.campaign, content, o.utmSource) : href;
}

function markdownComponents(links: LinkOptions, align?: TextAlign): Components {
  return {
    h1: ({ children }) => <Text style={aligned(heading, align)}>{children}</Text>,
    h2: ({ children }) => <Text style={aligned(subheading, align)}>{children}</Text>,
    h3: ({ children }) => <Text style={aligned(minorHeading, align)}>{children}</Text>,
    h4: ({ children }) => <Text style={aligned(minorHeading, align)}>{children}</Text>,
    h5: ({ children }) => <Text style={aligned(minorHeading, align)}>{children}</Text>,
    h6: ({ children }) => <Text style={aligned(minorHeading, align)}>{children}</Text>,
    // pre-line keeps a single line break the author typed, as plain text did.
    p: ({ children }) => <Text style={aligned(text, align)}>{children}</Text>,
    ul: ({ children }) => <ul style={list}>{children}</ul>,
    ol: ({ children, start }) => (
      <ol style={list} start={start}>
        {children}
      </ol>
    ),
    li: ({ children }) => <li style={listItem}>{children}</li>,
    // A checkbox input is stripped or drawn oddly by most mail clients.
    input: ({ checked }) => <span>{checked ? '☑ ' : '☐ '}</span>,
    blockquote: ({ children }) => <div style={aligned(quote, align)}>{children}</div>,
    code: ({ children }) => <code style={inlineCode}>{children}</code>,
    ...markdownTable(align),
    hr: () => <Hr style={{ borderColor: COLORS.sky, margin: '28px 0 20px' }} />,
    a: ({ children, href, node }) => {
      if (!href || !isSafeHref(href)) return <>{children}</>;
      const label = plainText(node) || href;
      return (
        <Link
          href={sentHref(href, journeyLinkContent(links.stepKey, label, href), links)}
          style={linkStyle}
        >
          {children}
        </Link>
      );
    },
    img: ({ src, alt }) =>
      typeof src === 'string' && isSafeHref(src) ? (
        <Img
          src={src}
          alt={alt ?? ''}
          width="100%"
          style={{ borderRadius: '8px', margin: '0 0 20px', maxWidth: '100%' }}
        />
      ) : null,
  };
}

function Markdown({
  source,
  links,
  inline = false,
  align,
}: {
  source: string;
  links: LinkOptions;
  /** Inside an existing line (a bullet, the sign-off): no paragraph wrapper. */
  inline?: boolean;
  align?: TextAlign;
}): ReactNode {
  const components = markdownComponents(links, align);
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={links.fills?.length ? [restoreFills(links.fills)] : []}
      components={inline ? { ...components, p: ({ children }) => <>{children}</> } : components}
    >
      {source}
    </ReactMarkdown>
  );
}

function Block({
  block,
  links,
  renderSlot,
}: {
  block: EmailBlockInput | SlotBlock;
  links: LinkOptions;
  renderSlot?: (name: string) => ReactNode;
}): ReactNode {
  switch (block.type) {
    case 'slot':
      return renderSlot?.(block.name) ?? null;
    case 'heading':
      return <Text style={aligned(heading, block.align)}>{block.text}</Text>;
    case 'paragraph':
      return <Markdown source={block.text} links={links} align={block.align} />;
    case 'list':
      return (
        <ul style={list}>
          {block.items.map((item, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: static render, order never changes
            <li key={i} style={listItem}>
              <Markdown source={item} links={links} inline />
            </li>
          ))}
        </ul>
      );
    case 'button': {
      if (!block.label || !isSafeHref(block.url)) return null;
      const href = sentHref(block.url, journeyLinkContent(links.stepKey, block.label), links);
      const color = BUTTON_COLORS[block.color ?? 'red'] ?? BUTTON_COLORS.red;
      if (block.style === 'link') {
        return (
          <Text style={{ ...text, margin: '0 0 24px' }}>
            <Link
              href={href}
              style={{ color: color.hex, fontWeight: 600, textDecoration: 'underline' }}
            >
              {block.label}
            </Link>
          </Text>
        );
      }
      const width = block.fullWidth
        ? {
            display: 'block',
            width: '100%',
            textAlign: 'center' as const,
            boxSizing: 'border-box' as const,
          }
        : {};
      const look =
        block.style === 'outline'
          ? { backgroundColor: 'transparent', color: color.hex, border: `2px solid ${color.hex}` }
          : { backgroundColor: color.hex, color: color.text };
      return (
        <Button href={href} style={{ ...button, ...look, ...width }}>
          {block.label}
        </Button>
      );
    }
    case 'divider':
      return (
        <Hr
          style={{
            borderColor: block.color ? BUTTON_COLORS[block.color].hex : COLORS.sky,
            margin: '28px 0 20px',
          }}
        />
      );
    case 'image': {
      if (!isSafeHref(block.src)) return null;
      const img = (
        <Img
          src={block.src}
          alt={block.alt}
          width="100%"
          style={{ borderRadius: '8px', margin: '0 0 20px', maxWidth: '100%' }}
        />
      );
      return block.href && isSafeHref(block.href) ? (
        <Link
          href={sentHref(
            block.href,
            journeyLinkContent(links.stepKey, block.alt || 'image'),
            links
          )}
        >
          {img}
        </Link>
      ) : (
        img
      );
    }
    case 'event':
      // Already turned into the blocks above by fillEvents (lib/email/events).
      return null;
    case 'signoff':
      return (
        <Text style={text}>
          <Markdown source={block.text} links={links} inline />
        </Text>
      );
  }
}

/**
 * The body of a dashboard-built email: its blocks, in order, with every link
 * tagged. Shared by journey steps and the newsletter, which differ only in
 * utm_source and in the unsubscribe link their footer carries, and by the
 * templates moved out of code (TemplateEmail), whose links stay as given and
 * whose slot blocks render the coded sections `renderSlot` names.
 */
export function EmailBlocks({
  blocks,
  campaign,
  stepKey,
  utmSource = 'lifecycle',
  tagLinks = true,
  fills,
  renderSlot,
}: {
  blocks: (EmailBlockInput | SlotBlock)[];
  campaign: string;
  stepKey?: string;
  utmSource?: EmailUtmSource;
  tagLinks?: boolean;
  fills?: readonly string[];
  renderSlot?: (name: string) => ReactNode;
}) {
  const links: LinkOptions = { campaign, stepKey, utmSource, tagLinks, fills };
  return (
    <>
      {blocks.map((block, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: static render, order never changes
        <Block key={i} block={block} links={links} renderSlot={renderSlot} />
      ))}
    </>
  );
}

export function JourneyEmail({
  preview,
  background,
  logo,
  blocks,
  fills,
  campaign,
  stepKey,
  unsubscribeUrl,
}: JourneyEmailProps) {
  return (
    <EmailLayout
      preview={preview}
      background={background}
      logo={logo}
      unsubscribeUrl={unsubscribeUrl}
    >
      <EmailBlocks blocks={blocks} fills={fills} campaign={campaign} stepKey={stepKey} />
    </EmailLayout>
  );
}

JourneyEmail.PreviewProps = {
  firstName: 'Julien',
  subject: 'How was your first session?',
  preview: 'Your second credit is waiting.',
  background: 'trees',
  campaign: 'preview',
  blocks: [
    { type: 'heading', text: 'How was it, Julien?' },
    {
      type: 'paragraph',
      text: 'We hope your first session left you **clear-headed** and a little bit invincible.\n\nYour second credit is already on your account.',
    },
    { type: 'button', label: 'Book your next session', url: 'https://pyresauna.com/events' },
    { type: 'divider' },
    { type: 'paragraph', text: 'Wes + Julien' },
  ],
  unsubscribeUrl: 'https://pyre-integrations.vercel.app/api/unsubscribe?token=preview',
} satisfies JourneyEmailProps;

export default JourneyEmail;
