import { describe, expect, it } from 'vitest';
import {
  draftEdited,
  isSortOrder,
  normalizeTemplateBody,
  normalizeTemplateName,
  sortTemplates,
  TEMPLATE_NAME_MAX,
  templateText,
} from './templates';
import { NOTE_BODY_MAX } from './validate';

describe('normalizeTemplateName', () => {
  it('trims and caps', () => {
    expect(normalizeTemplateName('  End of night  ')).toBe('End of night');
    expect(normalizeTemplateName('   ')).toBeNull();
    expect(normalizeTemplateName('x'.repeat(TEMPLATE_NAME_MAX + 1))).toBeNull();
    expect(normalizeTemplateName(3)).toBeNull();
  });
});

describe('normalizeTemplateBody', () => {
  it('keeps the shape but drops trailing whitespace', () => {
    expect(normalizeTemplateBody('Towels:\n- accepted: \n- dirty: \n\n')).toBe(
      'Towels:\n- accepted: \n- dirty:'
    );
    expect(normalizeTemplateBody('  indented')).toBe('  indented');
  });

  it('refuses empty or oversized text', () => {
    expect(normalizeTemplateBody(' \n ')).toBeNull();
    expect(normalizeTemplateBody('x'.repeat(NOTE_BODY_MAX + 1))).toBeNull();
    expect(normalizeTemplateBody(null)).toBeNull();
  });
});

describe('isSortOrder', () => {
  it('takes whole numbers only', () => {
    expect(isSortOrder(0)).toBe(true);
    expect(isSortOrder(-3)).toBe(true);
    expect(isSortOrder(1.5)).toBe(false);
    expect(isSortOrder('1')).toBe(false);
  });
});

describe('sortTemplates', () => {
  it('orders by position, then name', () => {
    const sorted = sortTemplates([
      { sort_order: 2, name: 'A' },
      { sort_order: 1, name: 'Z' },
      { sort_order: 1, name: 'B' },
    ]);
    expect(sorted.map((t) => t.name)).toEqual(['B', 'Z', 'A']);
  });
});

describe('templateText', () => {
  it('is the template, or blank for no template', () => {
    expect(templateText({ body: 'Towels:' })).toBe('Towels:');
    expect(templateText(null)).toBe('');
  });
});

describe('draftEdited', () => {
  const towels = { body: 'Towels:\n- used:' };

  it('is false while the draft is just the chosen template, or empty with none', () => {
    expect(draftEdited('Towels:\n- used:\n', towels)).toBe(false);
    expect(draftEdited('  ', null)).toBe(false);
  });

  it('is true once something was written', () => {
    expect(draftEdited('Towels:\n- used: 20', towels)).toBe(true);
    expect(draftEdited('We used 20 towels today', null)).toBe(true);
  });
});
