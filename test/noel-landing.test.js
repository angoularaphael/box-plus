'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { findEnrichedProduct, getEnrichedProducts } = require('../storefront/lib/merch');
const {
  isAdultFixedTermComptant,
  isNoelOffer,
  scalapayMaxInstallments,
  splitInstallmentCents,
  productSupportsInstallmentChoice,
  productSupportsScalapay,
  normalizePaymentPlan,
} = require('../lib/billing-plan');
const { robotsTxt, buildSitemapXml } = require('../storefront/lib/seo');
const { resolveProductConfig } = require('../bot/catalog');

function deciplusStaffCatalog() {
  return [
    { id: 92, title: 'COMPTANT 3 MOIS', type: 'abo', categoryId: 'abo', price: 150 },
    { id: 91, title: 'COMPTANT 6 MOIS', type: 'abo', categoryId: 'abo', price: 250 },
    { id: 121, title: 'OFFRE NOEL 3 MOIS', type: 'abo', categoryId: 'abo', price: 99 },
    { id: 122, title: 'OFFRE NOEL 6 MOIS', type: 'abo', categoryId: 'abo', price: 149 },
  ];
}

test('offres Noel : 99 et 149 euros, sans casser le comptant live', () => {
  const three = findEnrichedProduct('noel-3-mois');
  const six = findEnrichedProduct('noel-6-mois');
  const live3 = findEnrichedProduct('comptant-3-mois');
  const live6 = findEnrichedProduct('comptant-6-mois');
  assert.ok(three && six);
  assert.equal(three.price_cents, 9900);
  assert.equal(six.price_cents, 14900);
  assert.equal(three.deciplus_id, 121);
  assert.equal(six.deciplus_id, 122);
  assert.equal(live3.price_cents, 15000);
  assert.equal(live6.price_cents, 25000);
  for (const p of [three, six]) {
    assert.equal(isAdultFixedTermComptant(p), true);
    assert.equal(productSupportsInstallmentChoice(p), true);
    assert.equal(productSupportsScalapay(p), true);
    assert.equal(p.requires_iban, false);
    assert.equal(p.landing_only, false);
  }
});

test('offres Noel : visibles dans le catalogue admin et l onglet promo', () => {
  const promo = getEnrichedProducts({ tab: 'abonnements', subsection: 'promo' }).map((p) => p.id);
  assert.ok(promo.includes('noel-3-mois'));
  assert.ok(promo.includes('noel-6-mois'));
  const allAdmin = getEnrichedProducts({ activeOnly: false }).map((p) => p.id);
  assert.ok(allAdmin.includes('noel-3-mois'));
  assert.ok(allAdmin.includes('noel-6-mois'));
  for (const subsection of ['comptant', 'prelevement', 'enfants']) {
    const ids = getEnrichedProducts({ tab: 'abonnements', subsection }).map((p) => p.id);
    assert.ok(!ids.includes('noel-3-mois'), subsection);
    assert.ok(!ids.includes('noel-6-mois'), subsection);
  }
});

test('offres Noel : le bot vend OFFRE NOEL 3/6 mois au prix paye', () => {
  const catalog = deciplusStaffCatalog();
  const three = findEnrichedProduct('noel-3-mois');
  const six = findEnrichedProduct('noel-6-mois');
  const cfg3 = resolveProductConfig(
    {
      product_id: 'noel-3-mois',
      product_name: three.name,
      deciplus_id: three.deciplus_id,
      deciplus_product_name: three.deciplus_product_name,
      payment: { amount: 99, billing_plan: 'comptant', payment_plan: 'once' },
      product_snapshot: three,
    },
    catalog
  );
  const cfg6 = resolveProductConfig(
    {
      product_id: 'noel-6-mois',
      product_name: six.name,
      deciplus_id: six.deciplus_id,
      deciplus_product_name: six.deciplus_product_name,
      payment: { amount: 149, billing_plan: 'comptant', payment_plan: 'once' },
      product_snapshot: six,
    },
    catalog
  );
  assert.equal(String(cfg3.deciplus_product_id), '121');
  assert.match(String(cfg3.deciplus_product_name || cfg3.label || ''), /OFFRE\s*NOEL\s*3\s*MOIS/i);
  assert.equal(String(cfg6.deciplus_product_id), '122');
  assert.match(String(cfg6.deciplus_product_name || cfg6.label || ''), /OFFRE\s*NOEL\s*6\s*MOIS/i);
  const live3 = findEnrichedProduct('comptant-3-mois');
  const live6 = findEnrichedProduct('comptant-6-mois');
  assert.equal(live3.deciplus_id, 92);
  assert.equal(live6.deciplus_id, 91);
  const cfgLive3 = resolveProductConfig(
    {
      product_id: 'comptant-3-mois',
      product_name: live3.name,
      deciplus_id: live3.deciplus_id,
      payment: { amount: 150, billing_plan: 'comptant', payment_plan: 'once' },
    },
    catalog
  );
  assert.equal(String(cfgLive3.deciplus_product_id), '92');
});

test('page offre-noel : CTA vers inscription, indexable dans le sitemap', () => {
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
  assert.match(html, /href="\/abonnements"/);
  assert.match(html, /href="\/gerer-abonnement"/);
  assert.match(html, /href="\/seance-essai"/);
  assert.match(html, /href="\/coachings"/);
  assert.match(html, /href="\/materiel"/);
  assert.match(html, /href="\/panier"/);
  assert.match(html, /href="\/abonnements" class="top-cta"/);
  assert.doesNotMatch(html, /class="top-cta"[^>]*data-checkout/);
  assert.doesNotMatch(html, /data-checkout="noel-6-mois"[^>]*class="top-cta"/);
  assert.match(html, /rel="canonical" href="https:\/\/boutique\.boxingcenter\.fr\/offre-noel"/);
  assert.match(html, /name="robots" content="index, follow/);
  assert.doesNotMatch(html, /noindex/);
  const xml = buildSitemapXml(path.join(__dirname, '..', 'storefront', 'public'));
  assert.ok(xml.includes('https://boutique.boxingcenter.fr/offre-noel'));
  assert.doesNotMatch(robotsTxt(), /Disallow: \/visuel/);
});

test('offres Noel : 3x CB seulement, pas de 4x', () => {
  const three = findEnrichedProduct('noel-3-mois');
  const six = findEnrichedProduct('noel-6-mois');
  for (const p of [three, six]) {
    assert.equal(isNoelOffer(p), true);
    assert.equal(scalapayMaxInstallments(p), 3);
    assert.equal(normalizePaymentPlan('4x', p), null);
    assert.equal(normalizePaymentPlan('scalapay', p), 'scalapay');
  }
  assert.equal(normalizePaymentPlan('4x', { id: 'comptant-12-mois' }), '4x');
  assert.equal(scalapayMaxInstallments({ id: 'comptant-12-mois' }), 4);
  assert.deepEqual(splitInstallmentCents(9900, 3), [3300, 3300, 3300]);
  assert.equal(splitInstallmentCents(14900, 3).reduce((a, b) => a + b, 0), 14900);
});

test('accueil et cadeaux Noel poussent vers /offre-noel', () => {
  const home = fs.readFileSync(path.join(__dirname, '..', 'storefront', 'public', 'index.html'), 'utf8');
  assert.match(home, /href="\/offre-noel"/);
  assert.match(home, /inscription\?product=noel-3-mois/);
  assert.match(home, /inscription\?product=noel-6-mois/);
  const ring = fs.readFileSync(path.join(__dirname, '..', 'storefront', 'public', 'js', 'noel-ring.js'), 'utf8');
  assert.match(ring, /noel-3-mois/);
  assert.match(ring, /noel-6-mois/);
  assert.match(ring, /\/offre-noel/);
  const page = fs.readFileSync(path.join(__dirname, '..', 'storefront', 'public', 'js', 'noel-page.js'), 'utf8');
  assert.match(page, /\/offre-noel/);
  assert.match(page, /99 euros les 3 mois/);
  assert.match(page, /xmp-tag/);
  assert.doesNotMatch(page, /xmp-deal/);
});

test('Noël : la note de paiement de l étape 1 annonce le 3x, jamais le 4×', () => {
  for (const id of ['noel-3-mois', 'noel-6-mois']) {
    const note = String(findEnrichedProduct(id).installments_note || '');
    assert.match(note, /3 fois/, id);
    assert.doesNotMatch(note, /4\s*[x×]/, id);
  }
});
