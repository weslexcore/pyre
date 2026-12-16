import { render } from '@react-email/components';
import { describe, expect, it } from 'vitest';
import { EMAIL_PREVIEW_PROPS } from '@/emails/preview-props';
import { TEMPLATE_CATALOG } from './catalog';
import { conditionalError, conditionFields, expandConditionals, isSetValue } from './conditionals';
import { buildTemplateEmail } from './render';
import { parseTemplateDoc, type TemplateDoc, type TemplateDocInput } from './schema';

const set = (fields: string[]) => (f: string) => fields.includes(f);

describe('{{#if}}', () => {
  it('keeps the side that applies', () => {
    const text = 'Hi{{#if name}} {{name}}{{else}} there{{/if}}!';
    expect(expandConditionals(text, set(['name']))).toBe('Hi {{name}}!');
    expect(expandConditionals(text, set([]))).toBe('Hi there!');
  });

  it('nests, and an else is optional', () => {
    const text = '{{#if a}}A{{#if b}}B{{/if}}{{/if}}.';
    expect(expandConditionals(text, set(['a', 'b']))).toBe('AB.');
    expect(expandConditionals(text, set(['a']))).toBe('A.');
    expect(expandConditionals(text, set(['b']))).toBe('.');
  });

  it('reports what does not close', () => {
    expect(conditionalError('{{#if a}}x')).toMatch(/never closed/);
    expect(conditionalError('x{{/if}}')).toMatch(/without an/);
    expect(conditionalError('{{#if a}}x{{else}}y{{else}}z{{/if}}')).toMatch(/two/);
    expect(conditionalError('{{#if a}}x{{/if}}')).toBeNull();
    expect(() => expandConditionals('{{#if a}}', set([]))).toThrow();
  });

  it('names the fields it tests', () => {
    expect(
      conditionFields('{{#if a}}{{#if b}}x{{/if}}{{else}}{{#if c}}y{{/if}}{{/if}}').sort()
    ).toEqual(['a', 'b', 'c']);
  });

  it('treats empty and 0 as unset', () => {
    expect(isSetValue('')).toBe(false);
    expect(isSetValue(' 0 ')).toBe(false);
    expect(isSetValue(undefined)).toBe(false);
    expect(isSetValue('2')).toBe(true);
    expect(isSetValue('yes')).toBe(true);
  });
});

const doc = (patch: Partial<TemplateDocInput> = {}): TemplateDocInput => ({
  subject: 'Your week, {{firstName}}',
  preheader: '',
  content: {
    background: 'clouds',
    blocks: [
      { type: 'slot', name: 'shifts' },
      { type: 'slot', name: 'time-off' },
    ],
  },
  ...patch,
});

describe('a template doc', () => {
  it('parses with the template fields and its slots', () => {
    expect(parseTemplateDoc('weekly-shifts', doc()).ok).toBe(true);
  });

  it('refuses a field the template does not have, in a token or a condition', () => {
    const parsed = parseTemplateDoc(
      'weekly-shifts',
      doc({ subject: '{{#if nickname}}{{bookUrl}}{{/if}}' })
    );
    expect(parsed.ok).toBe(false);
    if (!parsed.ok)
      expect(parsed.issues.join(' ')).toMatch(
        /\{\{nickname\}\}.*\{\{bookUrl\}\}|\{\{bookUrl\}\}.*\{\{nickname\}\}/
      );
  });

  it('refuses removing a required slot, an unknown one, or a repeat', () => {
    const removed = parseTemplateDoc(
      'weekly-shifts',
      doc({ content: { blocks: [{ type: 'slot', name: 'shifts' }] } })
    );
    expect(removed.ok).toBe(false);
    if (!removed.ok) expect(removed.issues.join(' ')).toMatch(/Time off section can't be removed/);

    const unknown = parseTemplateDoc(
      'weekly-shifts',
      doc({
        content: {
          blocks: [
            { type: 'slot', name: 'shifts' },
            { type: 'slot', name: 'shifts' },
            { type: 'slot', name: 'time-off' },
            { type: 'slot', name: 'faqs' },
          ],
        },
      })
    );
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.issues.join(' ')).toMatch(/twice/);
      expect(unknown.issues.join(' ')).toMatch(/no section called "faqs"/);
    }
  });

  it('allows an automatic background only where the template offers one', () => {
    expect(TEMPLATE_CATALOG.confirmation.autoBackground).toBeTruthy();
    const auto = doc({ content: { background: 'auto', blocks: doc().content.blocks } });
    expect(parseTemplateDoc('weekly-shifts', auto).ok).toBe(false);
  });

  it('refuses a condition that does not close', () => {
    expect(parseTemplateDoc('weekly-shifts', doc({ subject: '{{#if firstName}}Hi' })).ok).toBe(
      false
    );
  });
});

describe('filling a template', () => {
  const swapDoc = (text: string): TemplateDoc => {
    const parsed = parseTemplateDoc('sub-swap-offer-notice', {
      subject: '{{offererName}} offered a swap',
      preheader: '',
      content: {
        blocks: [
          { type: 'paragraph', text },
          { type: 'heading', text: '' },
        ],
      },
    });
    if (!parsed.ok) throw new Error(parsed.issues.join('; '));
    return parsed.doc;
  };
  const props = EMAIL_PREVIEW_PROPS['sub-swap-offer-notice'];

  it('reads a value as written, never as Markdown or a link', async () => {
    const built = buildTemplateEmail(
      'sub-swap-offer-notice',
      { ...props, note: '**not bold** [x](https://evil.example) me@example.com' },
      swapDoc('They added: {{note}} and **this** is bold.')
    );
    const html = await render(built.element);
    expect(html).toContain('**not bold** [x](https://evil.example) me@example.com');
    expect(html).not.toContain('href="https://evil.example"');
    expect(html).not.toContain('mailto:');
    expect(html).toContain('<strong>this</strong>');
  });

  it('links a field used as an address, unchanged', async () => {
    const built = buildTemplateEmail(
      'sub-swap-offer-notice',
      props,
      swapDoc('See the [schedule]({{scheduleUrl}}).')
    );
    expect(await render(built.element)).toContain(`href="${props.scheduleUrl}"`);
  });

  it('drops a block left empty and collapses the subject', async () => {
    const built = buildTemplateEmail(
      'sub-swap-offer-notice',
      { ...props, note: null },
      swapDoc('{{#if note}}They added: {{note}}{{/if}}')
    );
    expect(built.subject).toBe('Omar offered a swap');
    const text = await render(built.element, { plainText: true });
    expect(text).not.toContain('They added');
  });
});
