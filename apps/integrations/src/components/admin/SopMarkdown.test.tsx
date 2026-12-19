// Static-markup render of the SOP markdown component, exercising the GFM
// shapes the seeded checklists rely on (headings, task lists, blockquotes).
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { keepLineBreaks, SopMarkdown } from './SopMarkdown';

const SAMPLE = `## Large Sauna

- [ ] Uncover wood + stage wood under anteroom bench
- [x] Wipe sauna glass

> **Ongoing:** check sauna progress / add wood throughout.
`;

describe('SopMarkdown', () => {
  it('renders headings, task-list checkboxes, and blockquotes', () => {
    const html = renderToStaticMarkup(<SopMarkdown content={SAMPLE} />);
    expect(html).toContain('Large Sauna');
    expect(html).toContain('Uncover wood + stage wood under anteroom bench');
    // Task checkboxes here are reference-only — the live ones are
    // ChecklistView's — so they render disabled.
    expect(html.match(/type="checkbox"/g)?.length).toBe(2);
    expect(html).toContain('checked');
    expect(html).toContain('disabled');
    expect(html).toContain('<blockquote');
    expect(html).toContain('Ongoing:');
  });

  it('renders a required item as a checkbox with the requirement spelled out', () => {
    const html = renderToStaticMarkup(
      <SopMarkdown content={'- [ ] Uncover wood\n- [!] Ensure fire is out\n'} />
    );
    // GFM alone would print a literal "[!]" and lose the box entirely.
    expect(html).not.toContain('[!]');
    expect(html.match(/type="checkbox"/g)?.length).toBe(2);
    expect(html).toContain('>Required</code>');
    expect(html).toContain('Ensure fire is out');
  });

  it('nests sub-task lists inside their parent task item', () => {
    const nested = `- [ ] Put away:
  - [ ] Lights
  - [ ] Speakers
`;
    const html = renderToStaticMarkup(<SopMarkdown content={nested} />);
    // Three checkboxes, and the sub-list rendered as a ul inside the parent li.
    expect(html.match(/type="checkbox"/g)?.length).toBe(3);
    expect(html).toMatch(/<li>[\s\S]*Put away:[\s\S]*<ul[\s\S]*Lights[\s\S]*<\/ul>\s*<\/li>/);
  });

  it('renders three-level plain bullet nesting (on-shift duty lists)', () => {
    const nested = `- Saunas
  - Ensure saunas remain at proper temperature
    - 180–190 for Finnish sauna
    - 190+ for tent
`;
    const html = renderToStaticMarkup(<SopMarkdown content={nested} />);
    // ul > li > ul > li > ul — the innermost items sit inside two ancestors.
    expect(html).toMatch(/<ul[^>]*>[\s\S]*<ul[^>]*>[\s\S]*<ul[^>]*>[\s\S]*Finnish sauna/);
    expect(html.match(/<ul/g)?.length).toBe(3);
  });

  it('wraps search matches in <mark> across element types', () => {
    const html = renderToStaticMarkup(
      <SopMarkdown
        content={'## Sauna\n\n- [ ] Wipe **sauna** glass\n\nPlain sauna text.'}
        highlight="sauna"
      />
    );
    // Heading text, bold text inside a task item, and paragraph text all mark.
    expect(html.match(/<mark/g)?.length).toBe(3);
    expect(html).toContain('<mark');
  });

  it('ignores highlight terms under the minimum length', () => {
    const html = renderToStaticMarkup(<SopMarkdown content={'sauna'} highlight="s" />);
    expect(html).not.toContain('<mark');
  });

  it('renders plain paragraphs without markdown syntax leaking through', () => {
    const html = renderToStaticMarkup(<SopMarkdown content={'Just **bold** text.'} />);
    expect(html).toContain('<strong');
    expect(html).not.toContain('**');
  });

  it('turns library links into peek buttons when onSopLink is provided', () => {
    const html = renderToStaticMarkup(
      <SopMarkdown
        content={'[Towels](/admin/sops/momence-dirty-towels) and [Momence](https://momence.com)'}
        onSopLink={() => {}}
      />
    );
    // The library link becomes a button; the external link stays an anchor.
    expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*>Towels<\/button>/);
    expect(html).toContain('<a href="https://momence.com"');
    expect(html).not.toContain('href="/admin/sops/momence-dirty-towels"');
  });

  it('opens external links in a new tab and keeps in-app links in place', () => {
    const html = renderToStaticMarkup(
      <SopMarkdown
        content={'[PubMed](https://pubmed.ncbi.nlm.nih.gov/25705824/) and [Runs](/admin/sops/runs)'}
      />
    );
    expect(html).toMatch(/<a href="https:\/\/pubmed[^>]*target="_blank"/);
    expect(html).toMatch(/<a href="\/admin\/sops\/runs"[^>]*>/);
    expect(html).not.toMatch(/<a href="\/admin\/sops\/runs"[^>]*target=/);
  });

  it('gives headings ids so in-document links can jump to them', () => {
    const html = renderToStaticMarkup(
      <SopMarkdown
        content={'## Safety: what the research says\n\n[Jump](#safety-what-the-research-says)'}
      />
    );
    expect(html).toContain('<h3 id="safety-what-the-research-says"');
    expect(html).toMatch(/<a href="#safety-what-the-research-says"[^>]*>Jump<\/a>/);
    expect(html).not.toMatch(/<a href="#[^>]*target=/);
  });

  it('leaves library links as plain anchors without onSopLink', () => {
    const html = renderToStaticMarkup(
      <SopMarkdown content={'[Towels](/admin/sops/momence-dirty-towels)'} />
    );
    expect(html).toContain('<a href="/admin/sops/momence-dirty-towels"');
    expect(html).not.toContain('<button');
  });
});

describe('keepLineBreaks', () => {
  it('keeps typed lines apart', () => {
    expect(keepLineBreaks('Towels low\nHeater slow')).toBe('Towels low  \nHeater slow');
  });

  it('leaves blank lines, the last line, and code fences alone', () => {
    expect(keepLineBreaks('a\n\nb')).toBe('a\n\nb');
    expect(keepLineBreaks('```\nx\ny\n```')).toBe('```\nx\ny\n```');
  });

  it('renders a note with links and a checklist', () => {
    const html = renderToStaticMarkup(
      <SopMarkdown
        lineBreaks
        content={
          'Towels low\nSee [closing](/admin/sops/closing)\n\n- [x] restocked\n- [ ] ordered more'
        }
      />
    );
    expect(html).toContain('Towels low<br/>');
    expect(html).toContain('href="/admin/sops/closing"');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('checked=""');
  });
  it('draws an off-site image as a link when remote images are off', () => {
    const id = '3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c';
    const html = renderToStaticMarkup(
      <SopMarkdown
        remoteImages={false}
        content={`![Heater](https://evil.example/p.png?d=sam)\n\n![](//evil.example/q.png)\n\n![x](data:image/png;base64,AAAA)\n\n![Breaker panel](/api/admin/sop-images/${id})\n\n![Diagram](/diagram.png)`}
      />
    );
    // Nothing is fetched from another host: the image becomes a link to it.
    expect(html).not.toContain('<img src="https://evil.example');
    expect(html).not.toContain('evil.example/q.png"');
    expect(html).not.toContain('<img src="data:');
    expect(html).toContain('href="https://evil.example/p.png?d=sam"');
    expect(html).toContain('>Heater</a>');
    // The library's and the site's own images still load.
    expect(html).toContain(`<img src="/api/admin/sop-images/${id}"`);
    expect(html).toContain('<img src="/diagram.png"');
  });

  it('draws library videos as players and library images as linked images', () => {
    const id = '3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c';
    const html = renderToStaticMarkup(
      <SopMarkdown
        content={`![Banking the stove](/api/admin/sop-videos/${id})\n\n![Breaker panel](/api/admin/sop-images/${id})\n\n![Diagram](/diagram.png)`}
      />
    );
    expect(html).toContain(`<video src="/api/admin/sop-videos/${id}"`);
    expect(html).toContain('Banking the stove');
    // Library images open full size in a new tab.
    expect(html).toContain(`href="/api/admin/sop-images/${id}"`);
    expect(html).toContain(`<img src="/api/admin/sop-images/${id}" alt="Breaker panel"`);
    expect(html).toContain('<img src="/diagram.png"');
    // The player sits inside the paragraph markdown wraps it in, so it must
    // not introduce block elements there.
    expect(html).not.toMatch(/<p[^>]*>(?:(?!<\/p>).)*<(?:div|figure)/);
  });
});

describe('streaming', () => {
  it('wraps each word so new ones can fade in, and only when asked', () => {
    const html = renderToStaticMarkup(
      <SopMarkdown content="Shock the **left tub** now" streaming />
    );
    expect(html.match(/class="ask-stream-word"/g)).toHaveLength(5);
    expect(html).toContain(
      '<span class="ask-stream-word" style="animation-delay:-0ms">left </span>'
    );
    expect(html.replace(/<[^>]+>/g, '')).toBe('Shock the left tub now');
    expect(renderToStaticMarkup(<SopMarkdown content="Shock the tub" />)).not.toContain(
      'ask-stream-word'
    );
  });
});
