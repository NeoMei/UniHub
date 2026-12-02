import assert from 'node:assert/strict';
import { chromium } from 'playwright';

export async function withAdminPage(operator, run) {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addCookies(Object.entries(operator.cookies).map(([name, value]) => ({ name, value: encodeURIComponent(value), domain: '127.0.0.1', path: '/' })));
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await run(page);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
