import { describe, expect, it } from 'vitest';
import { ADMIN_TOOLS } from './adminTools';
import { hasToolIcon } from './ToolIcon';

describe('tool icons', () => {
  it('has an icon for every tool on the dashboard', () => {
    expect(ADMIN_TOOLS.filter((tool) => !hasToolIcon(tool.href)).map((t) => t.href)).toEqual([]);
  });
});
