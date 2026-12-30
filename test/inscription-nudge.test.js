'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isNudgeDue, completeDeadlineAt } = require('../storefront/lib/inscription-nudge');
const { resolvePaypalLandingPage } = require('../storefront/lib/paypal');

test('landing PayPal : Portet CB = BILLING, compte = LOGIN, 4x = NO_PREFERENCE', () => {
  assert.equal(resolvePaypalLandingPage({ guestCard: true }), 'BILLING');
  assert.equal(resolvePaypalLandingPage({ paymentPlan: 'once' }), 'LOGIN');
  assert.equal(resolvePaypalLandingPage({ paymentPlan: '4x' }), 'NO_PREFERENCE');
  assert.equal(resolvePaypalLandingPage({ paymentPlan: '4x', guestCard: true }), 'NO_PREFERENCE');
});

test('lien de reprise : étape réelle, produit et jeton', () => {
  const prev = process.env.STORE_URL;
  process.env.STORE_URL = 'https://boutique.boxingcenter.fr';
  const { resumeUrl, describeResume, resumeStep } = require('../storefront/lib/inscription-nudge');
  const token = 'a'.repeat(48);
  const order = {
    order_id: 'BC-123',
    access_token: token,
    product_id: 'abo-mensuel',
    step: 3,
    customer_short: { first_name: 'Léa', last_name: 'Martin', email: 'lea@test.local', phone: '0612345678' },
    product_snapshot: { id: 'abo-mensuel', price_cents: 2999, requires_payment: true },
  };
  const url = resumeUrl(order);
  assert.match(url, /^https:\/\/boutique\.boxingcenter\.fr\/inscription\?/);
  assert.match(url, /order=BC-123/);
  assert.match(url, /product=abo-mensuel/);
  assert.match(url, /step=3/);
  assert.match(url, new RegExp(`bc_token=${token}`));
  assert.equal(resumeStep(order), 3);
  const info = describeResume(order);
  assert.equal(info.can_resume, true);
  assert.equal(info.step_label, 'Identité');
  assert.equal(info.email, 'lea@test.local');
  assert.equal(info.phone, '0612345678');
  assert.equal(describeResume({ ...order, step: 8 }).can_resume, false);
  const pay = describeResume(order, { kind: 'pay' });
  assert.equal(pay.kind, 'pay');
  assert.equal(pay.step, 4);
  assert.match(pay.url, /step=4/);
  assert.match(pay.url, /pay=1/);
  assert.equal(pay.can_pay, true);
  assert.equal(
    describeResume(
      { ...order, payment: { status: 'paid' }, product_snapshot: { price_cents: 2999 } },
      { kind: 'pay' }
    ).can_pay,
    false
  );
  assert.equal(resumeUrl(order, { minStep: 5 }).includes('step=5'), true);
  if (prev === undefined) delete process.env.STORE_URL;
  else process.env.STORE_URL = prev;
});

test('message erreur mail reprise — Brevo, pas Resend', () => {
  const { resumeEmailFailureMessage } = require('../storefront/lib/inscription-nudge');
  assert.equal(resumeEmailFailureMessage({ error: 'no_email' }), 'Pas d’e-mail sur ce dossier');
  assert.match(
    resumeEmailFailureMessage({ error: 'brevo_not_configured' }),
    /BREVO_API_KEY/
  );
  assert.match(resumeEmailFailureMessage({ error: 'API key invalid' }), /Brevo/);
});

test('mails reprise / relance : transactionnel Boxing Center, comme la résiliation', () => {
  const prev = process.env.STORE_URL;
  process.env.STORE_URL = 'https://boutique.boxingcenter.fr';
  const { resumeWhatsAppText, nudgeWhatsAppText } = require('../storefront/lib/inscription-nudge');
  const { buildInscriptionNudgeEmail } = require('../storefront/lib/campaign-email');
  const token = 'b'.repeat(48);
  const unpaid = {
    order_id: 'BC-MAIL',
    access_token: token,
    product_id: 'dp-104',
    step: 4,
    customer_short: { first_name: 'Diego', last_name: 'Cardozo', email: 'd@test.local' },
    customer_full: { gym: 'st-cyprien' },
    product_snapshot: { name: 'OFFRE A 29€', price_cents: 2999, requires_payment: true },
    payment: { status: 'failed' },
  };
  const payMail = buildInscriptionNudgeEmail({
    name: 'Diego',
    url: 'https://boutique.boxingcenter.fr/inscription?order=BC-MAIL&step=4&pay=1',
    kind: 'pay',
  });
  assert.equal(payMail.fromName, 'David');
  assert.equal(payMail.fromEmail, 'david@boxingcenter.fr');
  assert.equal(payMail.subject, 'Il reste le paiement de votre inscription — Boxing Center');
  assert.match(payMail.html, /Bonjour Diego/);
  assert.match(payMail.html, /paiement/);
  assert.match(payMail.html, /boutique\.boxingcenter\.fr\/inscription/);
  assert.match(payMail.emailText, /Bonjour Diego/);
  assert.match(payMail.emailText, /paiement/);
  assert.match(payMail.emailText, /boutique\.boxingcenter\.fr\/inscription/);
  assert.doesNotMatch(payMail.subject, /c’est David/);
  assert.doesNotMatch(payMail.emailText, /C’est David|désinscription/);
  const payWa = resumeWhatsAppText(unpaid, { kind: 'pay' });
  assert.match(payWa, /Bonjour Diego/);
  assert.match(payWa, /Payez ici/);
  assert.match(payWa, /boutique\.boxingcenter\.fr\/inscription/);

  const paid = {
    ...unpaid,
    step: 6,
    payment: { status: 'paid', paid_at: '2026-08-16T08:00:00.000Z' },
  };
  const nudgeMail = buildInscriptionNudgeEmail({
    name: 'Diego',
    url: 'https://boutique.boxingcenter.fr/inscription?order=BC-MAIL',
    paidDossier: true,
  });
  assert.match(nudgeMail.subject, /dossier/);
  assert.match(nudgeMail.html, /règlement est bien reçu/);
  assert.match(nudgeMail.emailText, /règlement est bien reçu/);
  assert.equal(nudgeMail.fromName, 'David');
  assert.equal(nudgeMail.fromEmail, 'david@boxingcenter.fr');
  const wa = nudgeWhatsAppText(paid);
  assert.match(wa, /Bonjour Diego/);
  assert.match(wa, /pas finalisé/);
  assert.match(wa, /dossier et la signature/);
  if (prev === undefined) delete process.env.STORE_URL;
  else process.env.STORE_URL = prev;
});

test('relance 30 min : due si bloqué à une étape, max 3 tentatives', () => {
  const { isNudgeDue, completeDeadlineAt, MAX_NUDGE_ATTEMPTS } = require('../storefront/lib/inscription-nudge');
  const now = Date.parse('2026-08-13T18:00:00.000Z');
  const paid = '2026-08-13T17:20:00.000Z';
  const identity = {
    access_token: 't'.repeat(48),
    customer_short: { first_name: 'Diego', email: 'd@test.local', phone: '0612345678' },
  };
  const base = {
    ...identity,
    step: 6,
    payment: { status: 'paid', paid_at: paid },
    funnel: { complete_deadline_at: '2026-08-13T17:50:00.000Z' },
  };
  assert.equal(MAX_NUDGE_ATTEMPTS, 3);
  assert.equal(isNudgeDue(base, now), true);
  assert.equal(isNudgeDue({ ...base, step: 8 }, now), false);
  assert.equal(
    isNudgeDue(
      { ...base, funnel: { complete_deadline_at: '2026-08-13T17:50:00.000Z', nudge_sent_at: paid } },
      now
    ),
    true,
    'email déjà parti → encore dû pour le WhatsApp'
  );
  assert.equal(
    isNudgeDue(
      {
        ...base,
        funnel: {
          complete_deadline_at: '2026-08-13T17:50:00.000Z',
          nudge_email_sent_at: paid,
          nudge_whatsapp_sent_at: paid,
        },
      },
      now
    ),
    true,
    'legacy 1re tentative complète, 40 min plus tard → 2e relance'
  );
  assert.equal(
    isNudgeDue(
      {
        ...base,
        funnel: {
          complete_deadline_at: '2026-08-13T17:50:00.000Z',
          nudge_email_sent_at: '2026-08-13T17:40:00.000Z',
          nudge_whatsapp_sent_at: '2026-08-13T17:40:00.000Z',
        },
      },
      now
    ),
    false,
    'legacy 1re tentative il y a 20 min → pas encore la 2e'
  );
  assert.equal(
    isNudgeDue(
      {
        ...base,
        funnel: {
          complete_deadline_at: '2026-08-13T17:50:00.000Z',
          nudge_attempts: 1,
          last_nudge_at: '2026-08-13T17:30:00.000Z',
        },
      },
      now
    ),
    true,
    '2e tentative 30 min après la 1re'
  );
  assert.equal(
    isNudgeDue(
      {
        ...base,
        funnel: {
          complete_deadline_at: '2026-08-13T17:50:00.000Z',
          nudge_attempts: 3,
          last_nudge_at: '2026-08-13T16:00:00.000Z',
        },
      },
      now
    ),
    false,
    'plafond 3 tentatives'
  );
  assert.equal(
    isNudgeDue(
      {
        ...base,
        funnel: {
          complete_deadline_at: '2026-08-13T17:50:00.000Z',
          nudge_attempts: 1,
          last_nudge_at: '2026-08-13T17:55:00.000Z',
        },
      },
      now,
      { force: true }
    ),
    false,
    'force n’ignore pas le délai 30 min entre 2 relances'
  );
  assert.equal(
    isNudgeDue(
      {
        ...base,
        funnel: { complete_deadline_at: '2026-08-13T17:50:00.000Z', nudge_queued_at: '2026-08-13T17:59:00.000Z' },
      },
      now
    ),
    false
  );
  assert.equal(
    isNudgeDue(
      {
        ...base,
        funnel: { complete_deadline_at: '2026-08-13T17:50:00.000Z', nudge_queued_at: '2026-08-13T17:59:00.000Z' },
      },
      now,
      { force: true }
    ),
    true,
    'force ignore le cooldown de file'
  );
  assert.equal(
    isNudgeDue(
      {
        ...base,
        funnel: { complete_deadline_at: '2026-08-13T17:50:00.000Z', nudge_queued_at: '2026-08-13T17:50:00.000Z' },
      },
      now
    ),
    true
  );
  assert.equal(isNudgeDue(base, Date.parse('2026-08-13T17:49:00.000Z'), { force: true }), true);
  assert.equal(
    isNudgeDue({ ...base, payment: { status: 'pending', paid_at: paid } }, now),
    true,
    'impayé bloqué 30 min à une étape → relance aussi'
  );
  assert.equal(
    isNudgeDue(
      {
        ...identity,
        step: 4,
        payment: { status: 'pending' },
        funnel: { step_entered_at: '2026-08-13T17:50:00.000Z' },
      },
      now
    ),
    false,
    'moins de 30 min sur l’étape → pas encore'
  );
  assert.equal(
    isNudgeDue(
      {
        ...identity,
        step: 4,
        payment: { status: 'pending' },
        funnel: { step_entered_at: '2026-08-13T17:20:00.000Z' },
      },
      now
    ),
    true
  );
  assert.equal(
    completeDeadlineAt({ payment: { paid_at: paid }, funnel: { complete_deadline_at: '2026-08-13T17:50:00.000Z' } }),
    '2026-08-13T17:50:00.000Z'
  );
});

test('envoi relance / reprise : HTML Boxing Center, destinataire le client', () => {
  const prev = process.env.STORE_URL;
  process.env.STORE_URL = 'https://boutique.boxingcenter.fr';
  const { nudgeEmailCopy } = require('../storefront/lib/inscription-nudge');
  const unpaid = {
    order_id: 'BC-TX',
    access_token: 'c'.repeat(48),
    product_id: 'dp-104',
    step: 4,
    customer_short: { first_name: 'Diego', last_name: 'Cardozo', email: 'd@test.local' },
    customer_full: { gym: 'st-cyprien' },
    product_snapshot: { name: 'OFFRE A 29€', price_cents: 2999, requires_payment: true },
    payment: { status: 'failed' },
  };
  const pay = nudgeEmailCopy(unpaid, { kind: 'pay' });
  assert.equal(pay.fromName, 'David');
  assert.equal(pay.fromEmail, 'david@boxingcenter.fr');
  assert.match(pay.subject, /paiement/);
  assert.match(pay.subject, /Boxing Center/);
  assert.match(pay.html, /<p>Bonjour Diego/);
  assert.match(pay.emailText, /paiement/);
  assert.match(pay.emailText, /boutique\.boxingcenter\.fr\/inscription/);
  assert.doesNotMatch(pay.subject, /c’est David/);

  const paid = {
    ...unpaid,
    step: 6,
    payment: { status: 'paid', paid_at: '2026-08-16T08:00:00.000Z' },
  };
  const nudge = nudgeEmailCopy(paid);
  assert.equal(nudge.fromName, 'David');
  assert.equal(nudge.fromEmail, 'david@boxingcenter.fr');
  assert.match(nudge.html, /règlement est bien reçu/);
  assert.match(nudge.emailText, /règlement est bien reçu/);
  if (prev === undefined) delete process.env.STORE_URL;
  else process.env.STORE_URL = prev;
});

test('pas de relance SMS (« vous n’avez pas finalisé »), e-mail 3 fois', () => {
  const { shouldSendNudgeSms, MAX_NUDGE_ATTEMPTS } = require('../storefront/lib/inscription-nudge');
  assert.equal(MAX_NUDGE_ATTEMPTS, 3);
  assert.equal(shouldSendNudgeSms({ funnel: {} }), false);
  assert.equal(
    shouldSendNudgeSms({ funnel: { nudge_whatsapp_sent_at: '2026-08-13T17:40:00.000Z' } }),
    false
  );
  assert.equal(
    shouldSendNudgeSms({
      funnel: { nudge_attempts: 0, last_nudge_at: null },
    }),
    false
  );
});

test('relances : compteur remis à zéro au paiement, paniers anciens ou doublons ignorés', () => {
  const { isNudgeDue, selectDueNudges } = require('../storefront/lib/inscription-nudge');
  const now = Date.parse('2026-12-30T18:00:00.000Z');
  const client = (email) => ({ access_token: 't'.repeat(48), customer_short: { first_name: 'Test', email } });
  const before = '2026-12-22T10:39:00.000Z';
  const nudged = { nudge_attempts: 3, last_nudge_at: before, nudge_sent_at: before, nudge_email_sent_at: before, nudge_queued_at: before, step_entered_at: before };
  const paid = { ...client('a@test.local'), order_id: 'A', step: 6, payment: { status: 'paid', paid_at: '2026-12-29T10:03:00.000Z' }, funnel: nudged };
  assert.equal(isNudgeDue(paid, now), true, '3 relances avant paiement → repart à zéro');
  assert.equal(isNudgeDue({ ...paid, payment: { status: 'paid', paid_at: '2026-12-20T10:00:00.000Z' } }, now), false, '3 relances après paiement → plafond');
  const manual = (at) => ({ ...paid, funnel: { ...nudged, last_nudge_at: at, resume_email_sent_at: at } });
  assert.equal(isNudgeDue(manual('2026-12-30T16:33:00.000Z'), now), false, 'mail manuel récent');
  assert.equal(isNudgeDue(manual('2026-12-29T16:33:00.000Z'), now), true, 'mail manuel de plus de 24 h');
  const cart = (email, at) => ({ ...client(email), order_id: email + at, step: 4, payment: { status: 'pending' }, funnel: { step_entered_at: at } });
  const recent = '2026-12-30T16:00:00.000Z';
  assert.equal(isNudgeDue(cart('b@test.local', recent), now), true);
  assert.equal(isNudgeDue(cart('b@test.local', '2026-12-29T12:00:00.000Z'), now), false, 'panier de plus de 3 h');
  const due = selectDueNudges([paid, cart('A@test.local', recent), cart('b@test.local', recent)], now);
  assert.deepEqual(due.map((o) => o.customer_short.email), ['a@test.local', 'b@test.local']);
});
