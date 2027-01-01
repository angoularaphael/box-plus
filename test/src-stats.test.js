'use strict';

// Résultats des pubs par code ?src= : ce que compte chaque colonne du tableau de l'admin.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.BOXPLUS_ANALYTICS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-src-'));
delete process.env.VERCEL;
delete process.env.BOXPLUS_ANALYTICS_REMOTE;
delete process.env.BOXPLUS_ORDERS_REMOTE;

const { buildSrcStats } = require('../storefront/lib/admin-stats');
const { trackPageview, trackEvent, loadSrcRows } = require('../storefront/lib/analytics');

const visit = (link, vid, at) => ({ type: 'pageview', path: link, vid, at });
const step = (src, order_id, at, n = 3) => ({ type: 'event', name: 'funnel_step', props: { src, order_id, step: n }, at });
const paid = (order_id, paid_at, extra = {}) => ({ order_id, payment: { status: 'paid', paid_at }, ...extra });
const january = { fromDay: '2027-01-01', toDay: '2027-01-31' };
const row = (stats, src) => stats.rows.find((r) => r.src === src);

test('une visite = une personne arrivée par le lien, même si elle recharge la page', () => {
  const stats = buildSrcStats({
    ...january,
    rows: [
      visit('/offre-noel?src=sen-a', 'v1', '2027-01-02T10:00:00Z'),
      visit('/offre-noel?src=sen-a&fbclid=abc', 'v1', '2027-01-03T10:00:00Z'),
      visit('/offre-noel?src=SEN-A', 'v2', '2027-01-03T11:00:00Z'),
      visit('/offre-noel?src=etu-b', 'v1', '2027-01-04T10:00:00Z'),
    ],
  });
  assert.equal(row(stats, 'sen-a').visits, 2);
  assert.equal(row(stats, 'etu-b').visits, 1);
  assert.deepEqual(stats.totals, { visits: 3, started: 0, paid: 0 });
});

test('revenir sans le lien ne compte pas comme une nouvelle arrivée de pub', () => {
  const stats = buildSrcStats({
    ...january,
    rows: [{ ...visit('/abonnements', 'v1', '2027-01-05T10:00:00Z'), props: { src: 'affiche' } }],
  });
  assert.deepEqual(stats.rows, []);
});

test('une inscription compte une fois, au jour du départ, pour le dernier code vu', () => {
  const stats = buildSrcStats({
    ...january,
    rows: [
      step('sen-a', 'BC-1', '2027-01-02T10:00:00Z', 3),
      step('sen-a', 'BC-1', '2027-01-02T10:02:00Z', 4),
      step('video', 'BC-1', '2027-01-03T09:00:00Z', 4),
      step('video', 'BC-2', '2026-12-20T09:00:00Z', 3),
    ],
  });
  assert.equal(row(stats, 'sen-a'), undefined);
  assert.equal(row(stats, 'video').started, 1);
});

test('payée : au jour du paiement, même si elle a été commencée avant la période', () => {
  const rows = [step('video', 'BC-2', '2026-12-30T09:00:00Z'), step('video', 'BC-3', '2027-01-02T09:00:00Z')];
  const paidOrders = [paid('BC-2', '2027-01-02T10:00:00Z'), paid('BC-3', '2027-02-01T10:00:00Z'), paid('BC-9', '2027-01-02T10:00:00Z')];
  assert.deepEqual(buildSrcStats({ ...january, rows, paidOrders }).rows, [{ src: 'video', visits: 0, started: 1, paid: 1 }]);
});

test('ni coaching, ni changement de formule, ni essai gratuit, ni dossier non payé', () => {
  const rows = ['COACH-1', 'CHANGE-1', 'BC-4', 'BC-5'].map((id) => step('noel', id, '2027-01-02T09:00:00Z'));
  const paidOrders = [
    paid('COACH-1', '2027-01-02T10:00:00Z'),
    paid('CHANGE-1', '2027-01-02T10:00:00Z'),
    { order_id: 'BC-4', payment: { status: 'free' }, updated_at: '2027-01-02T10:00:00Z' },
    { order_id: 'BC-5', payment: { status: 'pending' }, updated_at: '2027-01-02T10:00:00Z' },
  ];
  assert.deepEqual(buildSrcStats({ ...january, rows, paidOrders }).rows, [{ src: 'noel', visits: 0, started: 2, paid: 0 }]);
});

test('les jours sont ceux de Paris, bornes comprises', () => {
  const rows = [
    visit('/offre-noel?src=noel', 'v1', '2026-12-31T22:59:00Z'), // 31/12 à 23 h 59
    visit('/offre-noel?src=noel', 'v2', '2026-12-31T23:01:00Z'), // 01/01 à 0 h 01
    visit('/offre-noel?src=noel', 'v3', '2027-01-01T22:59:00Z'), // 01/01 à 23 h 59
    visit('/offre-noel?src=noel', 'v4', '2027-01-01T23:01:00Z'), // 02/01 à 0 h 01
  ];
  assert.equal(row(buildSrcStats({ rows, fromDay: '2027-01-01', toDay: '2027-01-01' }), 'noel').visits, 2);
});

test('un code envoyé de travers est nettoyé comme sur le site (12 caractères, minuscules)', () => {
  const stats = buildSrcStats({
    ...january,
    rows: [step('<b>Étudiants Toulouse</b>', 'BC-6', '2027-01-02T09:00:00Z'), step('<>', 'BC-7', '2027-01-02T09:00:00Z')],
  });
  assert.deepEqual(stats.rows.map((r) => r.src), ['btudiantstou']);
});

test('loadSrcRows ne garde que les arrivées codées et les étapes qui portent un code', async () => {
  const ua = 'Mozilla/5.0 (iPhone)';
  trackPageview({ path: '/offre-noel?src=video', vid: 'visiteur-1', ua, props: { src: 'video' } });
  trackPageview({ path: '/abonnements', vid: 'visiteur-1', ua, props: { src: 'video' } });
  trackPageview({ path: '/offre-noel', vid: 'visiteur-2', ua });
  trackEvent({ name: 'funnel_step', props: { step: 3, order_id: 'BC-8', src: 'video' }, path: '/inscription', vid: 'visiteur-1', ua });
  trackEvent({ name: 'funnel_step', props: { step: 3, order_id: 'BC-10' }, path: '/inscription', vid: 'visiteur-2', ua });
  trackEvent({ name: 'select_offer', props: { src: 'video' }, path: '/abonnements', vid: 'visiteur-1', ua });
  const day = 86400000;
  const since = new Date(Date.now() - day).toISOString();
  const { rows, incomplete } = await loadSrcRows({ visitsSince: since, stepsSince: since, until: new Date(Date.now() + day).toISOString() });
  assert.equal(incomplete, false);
  assert.deepEqual(rows.map((r) => r.path || r.props.order_id), ['/offre-noel?src=video', '/inscription']);
  assert.equal(rows[1].props.order_id, 'BC-8');
});
