'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { getChromiumLaunchOptions, shouldAbortDeciplusAsset } = require('../bot/playwright-launch');

test('Chromium BotHosting : flags anti page crashed', () => {
  const prev = process.env.PLAYWRIGHT_BROWSERS_PATH;
  process.env.PLAYWRIGHT_BROWSERS_PATH = '/tmp/ms-playwright';
  try {
    const { args } = getChromiumLaunchOptions();
    if (process.platform !== 'linux') {
      assert.ok(Array.isArray(args));
      return;
    }
    assert.ok(args.includes('--disable-dev-shm-usage'));
    assert.ok(args.includes('--renderer-process-limit=1'));
    assert.ok(args.some((a) => a.includes('max-old-space-size')));
  } finally {
    if (prev == null) delete process.env.PLAYWRIGHT_BROWSERS_PATH;
    else process.env.PLAYWRIGHT_BROWSERS_PATH = prev;
  }
});

test('Deciplus : images video et tracking bloques, API staff conservee', () => {
  assert.equal(shouldAbortDeciplusAsset({ resourceType: () => 'image', url: () => 'https://x/a.png' }), true);
  assert.equal(shouldAbortDeciplusAsset({ resourceType: () => 'media', url: () => 'https://x/a.mp4' }), true);
  assert.equal(
    shouldAbortDeciplusAsset({
      resourceType: () => 'script',
      url: () => 'https://www.google-analytics.com/g/collect',
    }),
    true
  );
  assert.equal(
    shouldAbortDeciplusAsset({
      resourceType: () => 'xhr',
      url: () => 'https://api.deciplus.pro/staff/v1/product/getAvailableProducts?all=true',
    }),
    false
  );
});
