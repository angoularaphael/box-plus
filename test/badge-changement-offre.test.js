'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { offerExcludesBadge } = require('../bot/sale');

test('changement vers une offre prelevement : le badge paye est garde', () => {
  assert.equal(offerExcludesBadge({}, { name: 'OFFRE DUO 29€', sale_type: 'abonnement' }), false);
  assert.equal(offerExcludesBadge({}, { name: '44,99€/4 semaines Sans Engagement', sale_type: 'abonnement' }), false);
});

test('offre comptant : le badge peut etre retire', () => {
  assert.equal(offerExcludesBadge({}, { name: 'COMPTANT 3 MOIS', sale_type: 'abonnement' }), true);
  assert.equal(offerExcludesBadge({}, { name: 'OFFRE PROMO 12MOIS', sale_type: 'abonnement' }), true);
  assert.equal(offerExcludesBadge({ paiement_comptant: true }, { name: 'OFFRE DUO 29€' }), true);
});
