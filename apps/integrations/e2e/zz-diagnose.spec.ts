// TEMPORARY: finds what loses text typed into the dock on the CI runner.
// Removed before this is merged.
import { MOBILE_ONLY_TAG } from '@pyre/e2e-utils';
import { ADMIN } from './roles';
import { expect, open, test } from './test';

test.use({ storageState: ADMIN.storageState as string });

for (let i = 0; i < 50; i++) {
  test(`diagnose ${i}`, { tag: MOBILE_ONLY_TAG }, async ({ page }) => {
    await page.addInitScript(() => {
      const key = 'zz-log';
      const lines: string[] = JSON.parse(sessionStorage.getItem(key) ?? '[]');
      const log = (...parts: unknown[]) => {
        lines.push([Math.round(performance.now()), ...parts].join(' '));
        sessionStorage.setItem(key, JSON.stringify(lines));
      };
      const name = (t: EventTarget | null) =>
        t instanceof Element ? t.id || t.getAttribute('aria-label') || t.tagName : 'window';
      log('NEW DOCUMENT', location.href);
      const events = 'focusin focusout input pointerdown pointerup click pagehide popstate';
      for (const type of [...events.split(' '), 'astro:after-swap', 'astro:page-load']) {
        addEventListener(
          type,
          (e) => log(type, name(e.target), (e.target as HTMLTextAreaElement)?.value ?? ''),
          true
        );
      }
      addEventListener('pyre-agent:open', () => log('open event'));
      new MutationObserver((records) => {
        for (const r of records) {
          if (r.type === 'attributes') {
            log('attr', name(r.target), r.attributeName);
            continue;
          }
          for (const n of r.addedNodes)
            if (n instanceof Element && (n.id.includes('dock') || n.querySelector('textarea')))
              log('added', name(n));
          for (const n of r.removedNodes)
            if (n instanceof Element && (n.id.includes('dock') || n.querySelector('textarea')))
              log('removed', name(n));
        }
      }).observe(document, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['inert', 'disabled'],
      });
    });
    await open(page, '/admin/water');
    const dock = page.getByRole('dialog', { name: 'Pyre Agent' });
    await page.getByRole('button', { name: 'Pyre Agent' }).click();
    await expect(dock).toBeVisible();
    const box = dock.getByLabel('Your question');
    await box.fill('typed words');
    try {
      await expect(box).toHaveValue('typed words', { timeout: 3_000 });
    } catch {
      throw new Error(
        `LOST ${await page.evaluate(() => `${sessionStorage.getItem('zz-log')} active=${document.activeElement?.id}`)}`
      );
    }
  });
}
