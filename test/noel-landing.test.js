'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { findEnrichedProduct, getEnrichedProducts } = require('../storefront/lib/merch');
const { isAdultFixedTermComptant, productSupportsInstallmentChoice, productSupportsScalapay } = require('../lib/billing-plan');
const { robotsTxt, buildSitemapXml } = require('../storefront/lib/seo');
const { resolveProductConfig } = require('../bot/catalog');
const { getStoreProducts } = require('../storefront/lib/deciplus-sync');

function botCatalogFromStore() {
  const catalog = getStoreProducts();
  return (catalog.products || [])
    .filter((p) => p.deciplus_id)
    .map((p) => ({
      id: p.deciplus_id,
      title: p.name,
      type: p.type || 'abo',
      categoryId: p.type || 'abo',
      price: Number(p.deciplus_price ?? p.price_cents / 100),
    }));
}

test('offres Noel : 99 et 149 euros, sans casser le comptant live', () => {
  const three = findEnrichedProduct('noel-3-mois');
  const six = findEnrichedProduct('noel-6-mois');
  const live3 = findEnrichedProduct('comptant-3-mois');
  const live6 = findEnrichedProduct('comptant-6-mois');
  assert.ok(three && six);
  assert.equal(three.price_cents, 9900);
  assert.equal(six.price_cents, 14900);
  assert.equal(three.deciplus_id, 92);
  assert.equal(six.deciplus_id, 91);
  assert.equal(live3.price_cents, 15000);
  assert.equal(live6.price_cents, 25000);
  for (const p of [three, six]) {
    assert.equal(isAdultFixedTermComptant(p), true);
    assert.equal(productSupportsInstallmentChoice(p), true);
    assert.equal(productSupportsScalapay(p), true);
    assert.equal(p.requires_iban, false);
    assert.equal(p.landing_only, true);
  }
});

test('offres Noel : absentes des onglets abonnements, visibles en landing', () => {
  for (const subsection of ['promo', 'comptant', 'prelevement', 'enfants']) {
    const ids = getEnrichedProducts({ tab: 'abonnements', subsection }).map((p) => p.id);
    assert.ok(!ids.includes('noel-3-mois'), subsection);
    assert.ok(!ids.includes('noel-6-mois'), subsection);
  }
  const landing = getEnrichedProducts({ tab: 'landing' });
  const ids = landing.map((p) => p.id);
  assert.ok(ids.includes('noel-3-mois'));
  assert.ok(ids.includes('noel-6-mois'));
});

test('offres Noel : le bot vend COMPTANT 3/6 mois au prix paye', () => {
  const catalog = botCatalogFromStore();
  const three = findEnrichedProduct('noel-3-mois');
  const cfg = resolveProductConfig(
    {
      product_id: 'noel-3-mois',
      product_name: three.name,
      deciplus_id: three.deciplus_id,
      payment: { amount: 99, billing_plan: 'comptant', payment_plan: 'once' },
      product_snapshot: three,
    },
    catalog
  );
  assert.equal(String(cfg.deciplus_product_id), '92');
  assert.match(String(cfg.deciplus_product_name || cfg.label || ''), /COMPTANT\s*3\s*MOIS/i);
});

test('page visuel : CTA vers inscription, pas dans le sitemap', () => {
  const html = fs.readFileSync(
    path.join(__dirname, '..', 'storefront', 'public', 'visuel', 'index.html'),
    'utf8'
  );
  assert.match(html, /data-checkout="noel-3-mois"/);
  assert.match(html, /data-checkout="noel-6-mois"/);
  assert.match(html, /function checkoutHref/);
  assert.match(html, /\/inscription\?product=/);
  assert.doesNotMatch(html, /gymChips/);
  assert.doesNotMatch(html, /&gym=/);
  assert.match(html, /id="noelTrack"/);
  assert.match(html, /bcNoelStartMusic/);
  assert.match(html, /id="coachCall"/);
  assert.match(html, /id="coachCallClose"/);
  assert.match(html, /bcNoelShowCoach/);
  assert.match(html, /class="sec-cta/);
  const xml = buildSitemapXml(path.join(__dirname, '..', 'storefront', 'public'));
  assert.ok(!xml.includes('/visuel'));
  assert.match(robotsTxt(), /Disallow: \/visuel/);
});
