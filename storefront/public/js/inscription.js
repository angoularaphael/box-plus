(function () {
  const params = new URLSearchParams(window.location.search);
  const STORAGE_KEY = 'bc_inscription_progress';
  const RESUME_COOKIE = 'bc_resume';
  const STORAGE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

  function isAccessToken(value) {
    return /^[a-f0-9]{48}$/i.test(String(value || '').trim());
  }

  function pickUrlAccessToken(searchParams) {
    const bc = String(searchParams.get('bc_token') || '').trim();
    if (isAccessToken(bc)) return bc;
    const all = searchParams.getAll('token').map((t) => String(t || '').trim()).filter(Boolean);
    const hex = all.find(isAccessToken);
    if (hex) return hex;
    return all[0] || '';
  }

  function pickPaypalOrderIdFromUrl(searchParams) {
    const explicit = String(searchParams.get('paypal_order_id') || '').trim();
    if (explicit) return explicit;
    if (searchParams.get('paypal_return') !== '1') return '';
    const all = searchParams.getAll('token').map((t) => String(t || '').trim()).filter(Boolean);
    return all.find((t) => t && !isAccessToken(t) && /^[A-Z0-9_-]{8,30}$/i.test(t)) || '';
  }

  function isPspReturn(searchParams) {
    return (
      searchParams.get('payplug_return') === '1' ||
      searchParams.get('paypal_return') === '1' ||
      searchParams.get('cawl_return') === '1'
    );
  }

  function readStoredProgress() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY) || sessionStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function writeResumeCookie(data) {
    if (!data?.orderId || !data?.token) return;
    const payload = encodeURIComponent(
      JSON.stringify({
        o: data.orderId,
        t: data.token,
        s: Number(data.step) || 1,
        p: data.productId || '',
        at: data.savedAt || Date.now(),
      })
    );
    const maxAge = Math.floor(STORAGE_TTL_MS / 1000);
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${RESUME_COOKIE}=${payload}; Path=/; Max-Age=${maxAge}; SameSite=Lax${secure}`;
  }

  function readResumeCookie() {
    try {
      const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${RESUME_COOKIE}=([^;]*)`));
      if (!match) return null;
      const c = JSON.parse(decodeURIComponent(match[1]));
      if (!c?.o || !c?.t) return null;
      return {
        orderId: c.o,
        token: c.t,
        step: Number(c.s) || 1,
        productId: c.p || null,
        savedAt: c.at || Date.now(),
      };
    } catch {
      return null;
    }
  }

  function clearResumeCookie() {
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${RESUME_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
  }

  function writeStoredProgress(data) {
    const raw = JSON.stringify(data);
    try {
      localStorage.setItem(STORAGE_KEY, raw);
    } catch {
      /* quota */
    }
    try {
      sessionStorage.setItem(STORAGE_KEY, raw);
    } catch {
      /* quota */
    }
    writeResumeCookie(data);
  }

  const state = {
    productId: params.get('product'),
    orderId: params.get('order'),
    token: pickUrlAccessToken(params),
    sessionId: isPspReturn(params) ? null : params.get('session_id'),
    step: Number(params.get('step') || 1),
    product: null,
    order: null,
    config: null,
    shortDraft: null,
    gymDraft: (() => {
      const productHint = String(params.get('product') || '').toLowerCase();
      if (productHint === 'licence-loisirs-trophy' || productHint.includes('licence-loisirs')) return 'portet';
      const rawGym = String(params.get('gym') || '').trim().toLowerCase();
      const aliases = { 'saint-cyprien': 'st-cyprien', 'st cyprien': 'st-cyprien' };
      const g = aliases[rawGym] || rawGym;
      const allowed = new Set(['minimes', 'ramonville', 'etats-unis', 'st-cyprien', 'portet']);
      return allowed.has(g) ? g : null;
    })(),
    photoUploaded: false,
    idDocumentUploaded: false,
    emailWarning: null,
    dispatchError: null,
    /** Après signature : plus aucun cache / saveProgress */
    tunnelComplete: false,
  };

  function isBalmaRetour() {
    return (
      params.get('source') === 'balma_retour' ||
      params.get('aventure') === '1' ||
      state.order?.source === 'balma_retour' ||
      state.order?.aventure === true ||
      state.order?.utm?.source === 'balma_retour'
    );
  }

  function aventureAfterPayStep() {
    return productRequiresIban(state.order || { product_snapshot: state.product }) &&
      state.order?.payment?.status === 'paid' &&
      orderNeedsIban(state.order)
      ? 5
      : 6;
  }

  const stepContent = document.getElementById('stepContent');
  const formMsg = document.getElementById('formMsg');

  function setMsg(text, type) {
    formMsg.textContent = text || '';
    formMsg.className = 'form-msg' + (type ? ` ${type}` : '');
  }

  /** Redimensionne la photo (min 200px Deciplus, max ~900px pour le job bot). */
  async function prepareMemberPhoto(file) {
    if (!file || !file.type?.startsWith('image/')) return file;
    try {
      const bitmap = await createImageBitmap(file);
      const min = 200;
      const max = 900;
      let w = bitmap.width;
      let h = bitmap.height;
      if (!w || !h) return file;
      if (w < min || h < min) {
        const scale = Math.max(min / w, min / h);
        w = Math.max(min, Math.round(w * scale));
        h = Math.max(min, Math.round(h * scale));
      } else if (w > max || h > max) {
        const scale = Math.min(max / w, max / h);
        w = Math.round(w * scale);
        h = Math.round(h * scale);
      } else if (file.type === 'image/jpeg' && file.size < 900 * 1024) {
        bitmap.close?.();
        return file;
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(bitmap, 0, 0, w, h);
      bitmap.close?.();
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
      if (!blob) return file;
      return new File([blob], 'photo.jpg', { type: 'image/jpeg' });
    } catch {
      return file;
    }
  }

  function saveProgress() {
    // Inscription terminée → ne jamais réécrire le cache (sinon « Retour » relance le tunnel)
    if (state.tunnelComplete || state.step >= 8) return;
    writeStoredProgress({
      productId: state.productId,
      orderId: state.orderId,
      token: state.token,
      sessionId: state.sessionId,
      step: state.step,
      shortDraft: state.shortDraft,
      gymDraft: state.gymDraft,
      photoUploaded: state.photoUploaded,
      idDocumentUploaded: state.idDocumentUploaded,
      customerShort: state.order?.customer_short || null,
      productSnapshot: state.product || state.order?.product_snapshot || null,
      savedAt: Date.now(),
    });
  }

  function adoptCheckoutIds(data) {
    if (!data) return;
    if (data.order_id) state.orderId = data.order_id;
    if (data.access_token) state.token = data.access_token;
    saveProgress();
    syncUrl();
  }

  function restoreProgress() {
    try {
      const saved = readStoredProgress() || readResumeCookie();
      if (!saved) return;
      if (!saved.savedAt || Date.now() - saved.savedAt > STORAGE_TTL_MS) {
        clearProgress();
        return;
      }
      // Ancien dossier déjà confirmé resté en cache → jeter
      if (Number(saved.step) >= 8 || saved.tunnelComplete) {
        clearProgress();
        return;
      }

      const urlProduct = params.get('product');
      // Nouveau produit choisi (via « Choisir une autre offre ») → ignorer l'ancien dossier
      if (
        urlProduct &&
        saved.productId &&
        urlProduct !== saved.productId &&
        !params.get('order')
      ) {
        clearProgress();
        state.productId = urlProduct;
        state.orderId = null;
        state.token = null;
        state.sessionId = null;
        state.order = null;
        state.step = 1;
        state.shortDraft = null;
        state.gymDraft = null;
        state.photoUploaded = false;
        return;
      }

      if (saved.productId && (!state.productId || state.productId === saved.productId)) {
        state.productId = saved.productId;
      }
      if (saved.orderId) state.orderId = state.orderId || saved.orderId;
      if (isAccessToken(saved.token) && !isAccessToken(state.token)) {
        state.token = saved.token;
      } else if (saved.token) state.token = state.token || saved.token;
      if (!isPspReturn(params) && saved.sessionId) {
        state.sessionId = state.sessionId || saved.sessionId;
      }
      if (saved.shortDraft) state.shortDraft = saved.shortDraft;
      if (saved.gymDraft) state.gymDraft = saved.gymDraft;
      if (saved.photoUploaded) state.photoUploaded = true;
      if (saved.idDocumentUploaded) state.idDocumentUploaded = true;
      if (saved.customerShort && !state.order?.customer_short) {
        state.order = state.order || {};
        state.order.customer_short = saved.customerShort;
      }
      if (saved.productSnapshot && !state.product) {
        state.product = saved.productSnapshot;
      }
      const urlStep = Number(params.get('step') || 0);
      if (saved.step > 1) {
        if (!urlStep || (saved.orderId && state.orderId === saved.orderId && saved.step > urlStep)) {
          state.step = Math.max(state.step, saved.step);
        }
      }
    } catch {
      clearProgress();
    }
  }

  function clearProgress() {
    try {
    localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* ignore */
    }
    try {
    sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      /* ignore */
    }
    clearResumeCookie();
  }

  /** Après validation + signature : vide tout le cache tunnel et coupe les réécritures. */
  function clearCacheAfterConfirm() {
    state.tunnelComplete = true;
    state.shortDraft = null;
    state.gymDraft = null;
    state.photoUploaded = false;
    clearProgress();
    try {
      sessionStorage.removeItem('bcp_prefill');
    } catch {
      /* ignore */
    }
    window.removeEventListener('beforeunload', saveProgress);
  }

  /** Quitter le tunnel pour choisir une autre offre — sans réinjecter l'ancien paiement. */
  function leaveToChooseAnotherOffer(e) {
    if (e) e.preventDefault();
    clearProgress();
    window.removeEventListener('beforeunload', saveProgress);
    const href =
      (window.BCPaths && typeof window.BCPaths.link === 'function'
        ? window.BCPaths.link('/abonnements')
        : null) || '/abonnements';
    window.location.href = href;
  }

  function syncUrl() {
    const qs = new URLSearchParams();
    if (state.productId) qs.set('product', state.productId);
    if (state.orderId) qs.set('order', state.orderId);
    if (state.token) {
      qs.set('token', state.token);
      qs.set('bc_token', state.token);
    }
    if (state.sessionId && state.order?.payment?.method === 'stripe') {
      qs.set('session_id', state.sessionId);
    }
    qs.set('step', String(state.step));
    if (isBalmaRetour()) {
      qs.set('aventure', '1');
      qs.set('source', 'balma_retour');
    }
    const path = '/inscription';
    const next = `${path}?${qs}`;
    if (location.pathname !== path || location.search !== `?${qs}`) {
      history.replaceState(null, '', next);
    }
  }

  function orderRequiresPayment(order) {
    const p = order?.product_snapshot || state.product;
    if (!p) return true;
    if (p.requires_payment === false) return false;
    if (Number(p.price_cents || 0) <= 0) return false;
    if (/gratuit/i.test(String(p.price_label || p.stripe_price_label || ''))) return false;
    return true;
  }

  function isPaidSeanceEssai() {
    const p = state.product || state.order?.product_snapshot || {};
    const id = String(
      state.productId ||
        state.order?.product_id ||
        p.id ||
        p.legacy_id ||
        params.get('product') ||
        ''
    ).toLowerCase();
    const tab = String(p.tab || p.subsection || '').toLowerCase();
    const hay = `${id} ${p.display_name || ''} ${p.name || ''} ${p.tagline || ''} ${tab}`.toLowerCase();
    if (p.requires_payment === false || Number(p.price_cents || 0) <= 0) return false;
    if (/offerte|gratuite/.test(hay) && Number(p.price_cents || 0) === 0) return false;
    if (id === 'seance-essai' || tab === 'seance-essai' || tab === 'essai') return true;
    if (id.includes('seance-essai') && !id.includes('offerte')) return true;
    if (/s[eé]ance d['’ ]?essai/.test(hay)) return true;
    if (/\bessai\b/.test(hay) && Number(p.price_cents || 0) === 1000) return true;
    return false;
  }


  function isLicenceLoisirsTrophy() {
    const p = state.product || state.order?.product_snapshot || {};
    const id = String(
      state.productId ||
        state.order?.product_id ||
        p.id ||
        p.legacy_id ||
        params.get('product') ||
        ''
    ).toLowerCase();
    return id === 'licence-loisirs-trophy' || id.includes('licence-loisirs');
  }

  function essaiCompleteStepsNoticeHtml(compact = false) {
    if (!isPaidSeanceEssai()) return '';
    if (compact) {
      return `<p class="portet-pay-notice essai-pay-reminder" role="note">Après le paiement, terminez le dossier puis la signature. Sinon vous n’êtes <strong>pas enregistré</strong> au club.</p>`;
    }
    return `<div class="notice-important notice-important--alert" role="alert">
      <strong>Vous n’êtes pas encore enregistré</strong>
      <p>Payer les 10&nbsp;€ ne suffit pas. Après le paiement, vous devez terminer le dossier (photo) puis signer. Si vous quittez avant, vous ne serez <strong>pas inscrit</strong> au club.</p>
    </div>`;
  }

  /** Marque l’offre gratuite comme « payée » (free) puis enchaîne vers le dossier. */
  async function ensureFreeOrderMarked() {
    if (!state.orderId || !state.token) return false;
    if (state.order?.payment?.status === 'paid' || state.order?.payment?.status === 'free') {
      return true;
    }
    try {
      const res = await fetch(`/api/orders/${state.orderId}/pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: state.token }),
      });
      const data = await res.json().catch(() => ({}));
      if (!data.ok) return false;
      await loadOrder();
      return true;
    } catch {
      return false;
    }
  }

  function nextStepAfterIdentity() {
    if (!orderRequiresPayment(state.order || { product_snapshot: state.product })) {
      return productRequiresIban(state.order) ? 5 : 6;
    }
    return 4;
  }

  function isComptantLikeProduct(p) {
    return (
      /comptant/i.test(String(p?.name || '')) ||
      p?.subsection === 'comptant' ||
      p?.supports_installment_choice === true ||
      /4\s*[x×]\s*sans\s*frais/i.test(String(p?.badge || p?.name || '')) ||
      /1\s*[x×]\s*ou\s*4\s*[x×]/i.test(String(p?.badge || '')) ||
      /sans\s*frais/i.test(String(p?.badge || ''))
    );
  }

  function isChildOfferProduct(p) {
    if (!p) return false;
    if (p.subsection === 'enfants') return true;
    const id = String(p.id || '');
    const legacy = String(p.legacy_id || '');
    if (id === 'baby-boxe' || legacy === 'baby-boxe' || id === 'dp-93') return true;
    if (id === 'boxe-educative' || legacy === 'boxe-educative' || id === 'dp-45') return true;
    const title = String(p.name || p.display_name || '');
    return /BABY\s*BOXE/i.test(title) || /BOXE\s*[EÉ]DUCATIVE/i.test(title);
  }

  function currentGym() {
    if (isLicenceLoisirsTrophy()) return 'portet';
    return String(state.order?.customer_full?.gym || state.gymDraft || '').trim().toLowerCase();
  }

  function isPortetKidsUi() {
    return currentGym() === 'portet' && isChildOfferProduct(state.product || state.order?.product_snapshot);
  }

  function isCoachingProduct(p) {
    return p?.tab === 'coachings' || p?.subsection === 'coaching';
  }

  function coachingSelectOptions(items, selected, placeholder) {
    return (
      `<option value="">${esc(placeholder)}</option>` +
      (items || [])
        .map(
          (it) =>
            `<option value="${esc(it.id)}" ${selected === it.id ? 'selected' : ''}>${esc(it.label)}</option>`
        )
        .join('')
    );
  }

  function ageFromBirthdate(value) {
    const raw = String(value || '').trim();
    const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const birth = new Date(y, mo - 1, d);
    if (birth.getFullYear() !== y || birth.getMonth() !== mo - 1 || birth.getDate() !== d) return null;
    const at = new Date();
    let age = at.getFullYear() - y;
    if (at.getMonth() < mo - 1 || (at.getMonth() === mo - 1 && at.getDate() < d)) age -= 1;
    return age;
  }

  function adultOfferAgeError(birthdate, product) {
    if (isChildOfferProduct(product)) return null;
    if (product?.allow_minors === true) return null;
    const age = ageFromBirthdate(birthdate);
    if (age == null) return 'Date de naissance requise';
    if (age < 15) {
      return 'Cette offre est réservée aux adultes (15 ans et plus). Pour un enfant, choisissez Baby Boxe ou Boxe éducative.';
    }
    return null;
  }

  function isNoelOffer(p) {
    const ids = [p?.id, p?.legacy_id].map((id) => String(id || '').toLowerCase());
    if (ids.some((id) => /^noel-(3|6)-mois$/.test(id))) return true;
    return /\bno[eë]l\s*(3|6)\s*mois\b/i.test(String(p?.name || p?.display_name || ''));
  }

  function isAdultFixedTermComptant(p) {
    return [p?.id, p?.legacy_id].some((id) => /^comptant-(3|6|12)-mois$/i.test(String(id || ''))) ||
      isNoelOffer(p) ||
      /\bCOMPTANT\s*(3|6|12)\s*MOIS\b/i.test(String(p?.name || p?.display_name || ''));
  }

  function euroFromCents(cents) {
    return (Number(cents) / 100).toFixed(2).replace('.', ',');
  }

  function splitInstallmentCents(totalCents, count) {
    const total = Math.max(0, Math.round(Number(totalCents) || 0));
    const n = Math.max(2, Math.min(12, Math.round(Number(count) || 3)));
    const base = Math.floor(total / n);
    const rem = total - base * n;
    const out = [];
    for (let i = 0; i < n; i++) out.push(base + (i < rem ? 1 : 0));
    return out;
  }

  function supportsInstallmentChoice(p) {
    if (isAdultFixedTermComptant(p)) return true;
    const id = String(p?.id || '');
    const legacy = String(p?.legacy_id || '');
    const title = String(p?.name || p?.display_name || '');
    return (
      p?.supports_installment_choice === true ||
      id === 'offre-saison' ||
      legacy === 'offre-saison' ||
      id === 'baby-boxe' ||
      legacy === 'baby-boxe' ||
      id === 'dp-93' ||
      id === 'boxe-educative' ||
      legacy === 'boxe-educative' ||
      id === 'dp-45' ||
      /BABY\s*BOXE/i.test(title) ||
      /BOXE\s*EDUCATIVE/i.test(title) ||
      /1\s*[x×]\s*ou\s*4\s*[x×]/i.test(String(p?.badge || ''))
    );
  }

  /** Offres éligibles Scalapay : 259 €, 400 €, Boxe éducative, Baby boxe. */
  function supportsScalapay(p) {
    if (!p) return false;
    if (isAdultFixedTermComptant(p)) return true;
    if (p.supports_scalapay === true) return true;
    const id = String(p.id || '').toLowerCase();
    const legacy = String(p.legacy_id || '').toLowerCase();
    const title = String(p.name || p.display_name || '');
    const priceCents = Number(p.price_cents || 0);
    if (
      id === 'offre-saison' ||
      legacy === 'offre-saison' ||
      id === 'dp-100' ||
      /OFFRE\s*PROMO\s*12\s*MOIS/i.test(title) ||
      priceCents === 25900
    ) {
      return true;
    }
    if (
      id === 'comptant-12-mois' ||
      legacy === 'comptant-12-mois' ||
      /COMPTANT\s*12\s*MOIS/i.test(title) ||
      priceCents === 40000
    ) {
      return true;
    }
    if (
      id === 'boxe-educative' ||
      legacy === 'boxe-educative' ||
      id === 'dp-45' ||
      /BOXE\s*[EÉ]DUCATIVE/i.test(title)
    ) {
      return true;
    }
    if (
      id === 'baby-boxe' ||
      legacy === 'baby-boxe' ||
      id === 'dp-93' ||
      /BABY\s*BOXE/i.test(title)
    ) {
      return true;
    }
    return false;
  }

  function supportsPassSport(p) {
    if (!p) return false;
    const id = String(p.id || '').toLowerCase();
    const legacy = String(p.legacy_id || '').toLowerCase();
    const title = String(p.name || p.display_name || '');
    if (id === 'baby-boxe' || legacy === 'baby-boxe' || id === 'dp-93') return true;
    if (id === 'boxe-educative' || legacy === 'boxe-educative' || id === 'dp-45') return true;
    return /BABY\s*BOXE/i.test(title) || /BOXE\s*[EÉ]DUCATIVE/i.test(title);
  }

  function scalapayHelpHtml() {
    return `<div class="scalapay-help" role="note">
      <p class="scalapay-help__mobile">Sur mobile (surtout iPhone), laissez charger 2 à 5&nbsp;s : la page de connexion s’affiche ensuite. Si elle reste blanche, revenez et appuyez sur « Continuer le paiement ».</p>
    </div>`;
  }

  /** Navigation PSP : assign + top frame (évite pages blanches Safari / iframes). */
  function goToPaymentUrl(url) {
    const target = String(url || '').trim();
    if (!target) return;
    try {
      if (window.top && window.top !== window) {
        window.top.location.assign(target);
        return;
      }
    } catch {
      /* cross-origin frame */
    }
    window.location.assign(target);
  }

  function scalapayAddressFieldsHtml(full = {}) {
    return `<div id="scalapayAddress" class="form-grid scalapay-address" style="display:none;margin-top:12px">
      <p class="sub full" style="margin:0 0 8px">Adresse et civilité requises pour le paiement CB en plusieurs fois :</p>
      <div>
        <label>Civilité *</label>
        <select name="gender">
          <option value="">—</option>
          <option value="M" ${full.gender === 'M' ? 'selected' : ''}>Homme</option>
          <option value="F" ${full.gender === 'F' ? 'selected' : ''}>Femme</option>
        </select>
      </div>
      <div class="full"><label>Adresse *</label><input name="address" value="${esc(full.address || '')}" autocomplete="street-address" /></div>
      <div><label>Code postal *</label><input name="postal_code" inputmode="numeric" maxlength="5" pattern="\\d{5}" value="${esc(full.postal_code || '')}" autocomplete="postal-code" /></div>
      <div><label>Ville *</label><input name="city" value="${esc(full.city || '')}" autocomplete="address-level2" /></div>
    </div>`;
  }

  function isCustomOfferFlow() {
    return (
      String(state.order?.source || '').toLowerCase() === 'custom_offer' ||
      state.product?.sale_type === 'custom' ||
      state.order?.product_snapshot?.sale_type === 'custom' ||
      String(state.productId || state.order?.product_id || '').startsWith('custom-')
    );
  }

  function partySize() {
    const n = Number(
      state.order?.party_size ||
        state.product?.party_size ||
        state.order?.product_snapshot?.party_size ||
        1
    );
    if (!Number.isFinite(n) || n < 1) return 1;
    return Math.min(4, Math.round(n));
  }

  function filledVal(value) {
    return String(value || '').trim() !== '';
  }

  function inputOrReadonly(name, label, type, value, extraClass = '') {
    const v = String(value || '');
    const lock = isCustomOfferFlow() && filledVal(v);
    return `<div class="${extraClass}"><label for="${name}">${label}${lock ? '' : ' *'}</label>
      <input id="${name}" name="${name}" type="${type}" ${lock ? 'readonly' : 'required'} value="${esc(v)}" autocomplete="${
        name === 'email' ? 'email' : name === 'phone' ? 'tel' : 'off'
      }" /></div>`;
  }

  function formatFrDate(d) {
    return d.toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' });
  }

  function fourXQuartLabel(product) {
    return ((Number(product?.price_cents || 0) / 100) / 4).toFixed(2).replace('.', ',');
  }

  function buildFourXScheduleHtml(quartLabel, mode = 'card', totalLabel = '', opts = {}) {
    const today = new Date();
    const dates = [0, 30, 60, 90].map((days) => {
      const d = new Date(today);
      d.setDate(d.getDate() + days);
      return formatFrDate(d);
    });
    if (mode === 'payplug_prelevement') {
      return `
      <div class="fourx-schedule__inner">
        <p class="fourx-schedule__title">Pour le 4× sans frais CB</p>
        <p class="fourx-schedule__lead"><strong>Aujourd’hui : ${quartLabel}&nbsp;€ CB</strong></p>
        <p class="fourx-schedule__note">Puis saisissez votre RIB dans le formulaire d’inscription pour les 3 autres paiements de ${quartLabel}&nbsp;€.</p>
        <ul>
          <li><strong>${dates[0]}</strong> — 1) CB : ${quartLabel}&nbsp;€</li>
          <li><strong>${dates[1]}</strong> — 2) Prélèvement sur votre RIB : ${quartLabel}&nbsp;€</li>
          <li><strong>${dates[2]}</strong> — 3) Prélèvement sur votre RIB : ${quartLabel}&nbsp;€</li>
          <li><strong>${dates[3]}</strong> — 4) Prélèvement sur votre RIB : ${quartLabel}&nbsp;€</li>
        </ul>
      </div>`;
    }
    if (mode === 'paypal_prelevement') {
      return `
      <div class="fourx-schedule__inner">
        <p class="fourx-schedule__title">Pour le 4× sans frais PayPal aujourd’hui : <strong>${quartLabel}&nbsp;€</strong></p>
        <ul>
          <li>Aujourd’hui : <strong>${quartLabel}&nbsp;€</strong> par PayPal, puis saisissez votre RIB pour les prélèvements automatiques.</li>
          <li><strong>${dates[1]}</strong> — 2ᵉ échéance ${quartLabel}&nbsp;€</li>
          <li><strong>${dates[2]}</strong> — 3ᵉ échéance ${quartLabel}&nbsp;€</li>
          <li><strong>${dates[3]}</strong> — 4ᵉ échéance ${quartLabel}&nbsp;€</li>
        </ul>
      </div>`;
    }
    if (mode === 'scalapay' || mode === 'paypal') {
      const totalCents = Number(opts.totalCents);
      const counts =
        mode === 'paypal' ? [4] : opts.noel === true ? [3] : [3, 4];
      const blocks = counts
        .map((n) => {
          const parts =
            Number.isFinite(totalCents) && totalCents > 0 ? splitInstallmentCents(totalCents, n) : null;
          const title =
            mode === 'paypal' ? 'PayPal 4× — prochaines échéances' : `Paiement en ${n} fois par CB`;
          const lis = Array.from({ length: n }, (_, i) => {
            const d = new Date(today);
            d.setDate(d.getDate() + i * 30);
            const when = i === 0 ? 'Aujourd’hui' : formatFrDate(d);
            const rank = i === 0 ? '1re' : `${i + 1}e`;
            const amt = parts ? ` : ${euroFromCents(parts[i])}&nbsp;€` : '';
            return `<li><strong>${when}</strong> — ${rank} échéance${amt}</li>`;
          }).join('');
          return `<div class="fourx-schedule__col"><p class="fourx-schedule__title">${title}</p><ul>${lis}</ul></div>`;
        })
        .join('');
      return `
      <div class="fourx-schedule__inner">
        <div class="${counts.length > 1 ? 'fourx-schedule__cols' : ''}">${blocks}</div>
        <p class="fourx-schedule__note">Montant total : ${totalLabel || 'celui de l’offre'}. Dates indicatives, tous les 30 jours.</p>
      </div>`;
    }
    return `
      <div class="fourx-schedule__inner">
        <p class="fourx-schedule__title">Calendrier 4× sans frais</p>
        <ul>
          <li><strong>Aujourd’hui</strong> — paiement immédiat de <strong>${quartLabel}&nbsp;€</strong></li>
          <li><strong>${dates[1]}</strong> — 2ᵉ échéance ${quartLabel}&nbsp;€</li>
          <li><strong>${dates[2]}</strong> — 3ᵉ échéance ${quartLabel}&nbsp;€</li>
          <li><strong>${dates[3]}</strong> — 4ᵉ échéance ${quartLabel}&nbsp;€</li>
        </ul>
        <p class="fourx-schedule__note">Dates indicatives à partir d’aujourd’hui.</p>
      </div>`;
  }

  /** 4× PayPlug : 25 % CB puis RIB (vente Deciplus en prélèvement). */
  function is4xPrelevementOrder(order) {
    return isPayplug4xPrelevementOrder(order);
  }

  /** 4× PayPlug : 25 % CB puis RIB (vente Deciplus en prélèvement). */
  function isPayplug4xPrelevementOrder(order) {
    const pay = order?.payment || {};
    return pay.payment_plan === '4x' && pay.billing_plan === 'rib';
  }

  /** L'offre demande un IBAN (étape visible) — indépendant du fait qu'il soit déjà saisi. */
  function productRequiresIban(order) {
    const p = order?.product_snapshot || state.product;
    const pay = order?.payment || {};
    if (isPayplug4xPrelevementOrder(order)) return true;
    if (supportsInstallmentChoice(p) && pay.payment_plan === '4x' && pay.billing_plan !== 'rib') {
      return false;
    }
    if (isComptantLikeProduct(p) || p?.requires_iban === false) return false;
    const plan = order?.payment?.billing_plan;
    if (plan === 'rib' || plan === 'paypal' || p?.requires_iban) return true;
    if (/4\s*semaines/i.test(String(p?.name || '') + String(p?.duration_label || ''))) return true;
    return false;
  }

  /** IBAN valide (format + clés RIB/IBAN) — pas seulement « quelque chose de saisi ». */
  function orderHasValidIban(order) {
    const iban = order?.payment?.iban || order?.customer_full?.iban;
    if (!iban || String(iban).includes('•')) return false;
    return typeof frenchIbanError === 'function' ? frenchIbanError(iban) == null : false;
  }

  /** IBAN encore manquant ou invalide — pour bloquer l'avancée vers le dossier. */
  function orderNeedsIban(order) {
    return productRequiresIban(order) && !orderHasValidIban(order);
  }

  function paymentLogosHtml(kind) {
    const paypalImg = `<img src="https://up.yimg.com/ib/th/id/OIP.h_nvZo9_TUEbrpVqSdXsGAHaHa?pid=Api&rs=1&c=1&qlt=95&w=122&h=122" alt="PayPal" height="28" />`;
    const cardImgs = `<img src="https://tse1.mm.bing.net/th/id/OIP.i6EmD8Ol2FWxjgKeOSjh1wHaDo?r=0&pid=Api&h=220&P=0" alt="CB Visa Mastercard" height="28" />
      <img src="https://tse2.mm.bing.net/th/id/OIP.aejxZDH8dT3Q7pQ8GBLV_AHaHa?r=0&pid=Api&h=220&P=0" alt="American Express" height="28" />`;
    if (kind === 'paypal') {
      return `<span class="pay-logos" aria-hidden="true">${paypalImg}</span>`;
    }
    if (kind === 'payplug') {
      return `<span class="pay-logos" aria-hidden="true">${cardImgs}</span>`;
    }
    if (kind === 'card-paypal') {
      return `<span class="pay-logos" aria-hidden="true">${cardImgs}${paypalImg}</span>`;
    }
    return `<span class="pay-logos" aria-hidden="true">${cardImgs}</span>`;
  }

  async function loadPayFlags(gym, productId) {
    try {
      const params = new URLSearchParams();
      if (gym) params.set('gym', gym);
      if (productId) params.set('product', productId);
      const qs = params.toString() ? `?${params}` : '';
      const res = await fetch(`/api/payments/config${qs}`);
      const cfg = await res.json().catch(() => ({}));
      return {
        preview: Boolean(cfg.preview),
        showCard: cfg.show_cawl === true || cfg.portet_via_paypal === true || cfg.show_payplug !== false,
        showPaypal: cfg.show_paypal !== false,
        showCawl: cfg.show_cawl === true,
        oney4x: cfg.oney_4x === true,
        oney4xMessage: cfg.oney_4x_message || '',
        payplug4xPrelevement: cfg.payplug_4x_prelevement === true,
        scalapay: cfg.scalapay === true,
        scalapayMinCents: Number(cfg.scalapay_min_cents) || 500,
        scalapayMaxCents: Number(cfg.scalapay_max_cents) || 200000,
        scalapayFeesHint: cfg.scalapay_fees_hint || '',
        scalapayRefusalHelp: cfg.scalapay_refusal_help || '',
        portetViaPaypal: cfg.portet_via_paypal === true,
        portetViaCawl: cfg.portet_via_cawl === true,
        portetPaypal4x: cfg.portet_paypal_4x === true,
        portetPaused: cfg.portet_paused === true,
        portetPausedMessage: cfg.portet_paused_message || '',
      };
    } catch {
      return {
        preview: false,
        showCard: true,
        showPaypal: true,
        showCawl: false,
        oney4x: false,
        payplug4xPrelevement: false,
        scalapay: false,
        scalapayMinCents: 500,
        scalapayMaxCents: 200000,
        scalapayFeesHint: '',
        scalapayRefusalHelp: '',
        portetViaPaypal: false,
        portetViaCawl: false,
        portetPaypal4x: false,
        portetPaused: false,
      };
    }
  }

  function payChoice(name, value, checked, title, small, logoKind) {
    return `<label class="billing-choice">
      <input type="radio" name="${name}" value="${value}" ${checked ? 'checked' : ''} />
      <span class="billing-choice-text">
        <strong>${title}</strong>
        <small>${small}</small>
        ${paymentLogosHtml(logoKind)}
      </span>
    </label>`;
  }

  function payMethodsHtml(opts) {
    const onlyPaypal = opts.showPaypal && !opts.showCard;
    const pickPaypal = onlyPaypal || (opts.preferPaypal && opts.showPaypal);
    let html = '';
    if (opts.showCard) {
      html += payChoice(
        opts.name,
        opts.cardValue,
        !pickPaypal,
        opts.cardTitle,
        opts.cardSmall,
        opts.cardLogo
      );
    }
    if (opts.showPaypal) {
      html += payChoice(
        opts.name,
        opts.paypalValue,
        pickPaypal,
        opts.paypalTitle,
        opts.paypalSmall,
        'paypal'
      );
    }
    return html;
  }

  function firstPaymentCaption(product) {
    const amount = priceLabel(product);
    if (currentGym() === 'portet' && (supportsScalapay(product) || supportsInstallmentChoice(product))) {
      return `Montant total : <strong>${amount}</strong> — une fois, ou <strong>PayPal 4× sans frais</strong> si éligible`;
    }
    if (supportsScalapay(product) || supportsInstallmentChoice(product)) {
      if (isNoelOffer(product)) {
        return `Montant total : <strong>${amount}</strong> — une fois, ou <strong>CB en 3 fois</strong>`;
      }
      if (isAdultFixedTermComptant(product)) {
        return `Montant total : <strong>${amount}</strong> — une fois, <strong>CB en 3× ou 4×</strong>, ou <strong>PayPal 4× sans frais</strong> si éligible`;
      }
      return `Montant total : <strong>${amount}</strong> — une fois, <strong>CB en 3× ou 4×</strong>, ou <strong>4× CB puis RIB</strong>`;
    }
    if (isComptantLikeProduct(product)) {
      return `Paiement de : <strong>${amount}</strong>`;
    }
    if (product?.requires_iban || /4\s*semaines/i.test(String(product?.name || product?.duration_label || ''))) {
      const haystack =
        String(product?.name || '') +
        String(product?.duration_label || '') +
        String(product?.tagline || '') +
        String(product?.id || '');
      const period = /4[\s-]*sem/i.test(haystack)
        ? '4 semaines'
        : String(product?.duration_label || '').replace(/^\//, '').trim() || 'mois';
      return `Paiement de la première échéance de : <strong>${amount} / ${period}</strong>`;
    }
    return `Montant : <strong>${amount}</strong>`;
  }

  function paymentFailureMessage(reason) {
    if (reason === 'cancelled') {
      return 'Paiement annulé — vous n\'avez pas été débité. Vous pouvez réessayer ci-dessous.';
    }
    return 'Le paiement n\'a pas pu être finalisé — vous n\'avez pas été débité. Vous pouvez réessayer.';
  }

  function stepFromOrder(order) {
    if (!order) return state.step;
    const paid = order.payment?.status === 'paid';
    const needsPay = orderRequiresPayment(order);
    const missingIban = orderNeedsIban(order);

    if (order.signature?.signed_at || order.step >= 8) return needsPay && !paid ? 4 : 8;
    if (isBalmaRetour()) {
      if (order.step >= 7 && (paid || !needsPay)) return 7;
      if (order.step >= 6) return 6;
      if (paid || !needsPay) return aventureAfterPayStep();
      if (order.customer_short) return 4;
      return 4;
    }
    if (order.step >= 7) return needsPay && !paid ? 4 : 7;
    if (order.step >= 6) return needsPay && !paid ? 4 : 6;
    if (order.step >= 5) return needsPay && !paid ? 4 : missingIban ? 5 : 6;
    if (paid || !needsPay) return missingIban ? 5 : 6;
    if (order.customer_short) return needsPay ? 4 : missingIban ? 5 : 6;
    if (order.customer_full?.gym) return 3;
    if (order.order_id) return 2;
    return 1;
  }

  function scrollFunnelTop() {
    const el =
      document.getElementById('stepper') ||
      document.querySelector('.checkout-layout') ||
      document.getElementById('stepContent');
    const y = el
      ? el.getBoundingClientRect().top + (window.scrollY || window.pageYOffset || 0) - 12
      : 0;
    window.scrollTo({ top: Math.max(0, y), behavior: 'auto' });
  }

  async function persistAndRender() {
    saveProgress();
    syncUrl();
    await render();
    scrollFunnelTop();
  }

  function goToStep(step) {
    if (isLicenceLoisirsTrophy()) {
      state.gymDraft = 'portet';
      if (Number(step) === 2) step = 3;
    }
    if (isBalmaRetour()) {
      if (Number(step) < 4) step = 4;
    }
    setMsg('');
    state.step = step;
    try {
      window.BCTrack?.track('funnel_step', {
        step,
        order_id: state.orderId || undefined,
        product_id: state.productId || undefined,
      });
    } catch {
      /* ignore */
    }
    void persistAndRender();
  }

  async function ensureProductLoaded() {
    if (state.product?.display_name || state.product?.name) return state.product;
    if (state.order?.product_snapshot) {
      state.product = state.order.product_snapshot;
      if (!state.productId && state.product.id) state.productId = state.product.id;
      return state.product;
    }
    if (!state.productId) return null;
    return loadProduct();
  }

  function backButton(label, targetStep) {
    if (isBalmaRetour()) return '';
    return `<button type="button" class="btn secondary block step-back" data-step="${targetStep}">${label}</button>`;
  }

  function lockAventureBackNav() {
    if (!isBalmaRetour() || window.__bcAventureLock) return;
    window.__bcAventureLock = true;
    history.pushState({ aventureLock: true }, '', location.href);
    window.addEventListener('popstate', () => {
      history.pushState({ aventureLock: true }, '', location.href);
    });
  }

  function bindBackButtons() {
    stepContent.querySelectorAll('.step-back').forEach((btn) => {
      btn.onclick = () => goToStep(Number(btn.dataset.step));
    });
  }

  function updateStepper(step) {
    const orderLike = state.order || { product_snapshot: state.product };
    const hideIban = !productRequiresIban(orderLike);
    const hidePay = !orderRequiresPayment(orderLike);
    const hideGym = isBalmaRetour();
    const hideOffer = isBalmaRetour();
    const hideIdentity = isBalmaRetour();
    const hideDossier = false;
    const visible = [];
    document.querySelectorAll('.stepper-step').forEach((el) => {
      const s = Number(el.dataset.step);
      const hide =
        (s === 5 && hideIban) ||
        (s === 4 && hidePay) ||
        (s === 2 && hideGym) ||
        (s === 1 && hideOffer) ||
        (s === 3 && hideIdentity) ||
        (s === 6 && hideDossier);
      el.hidden = hide;
      el.classList.toggle('stepper-skipped', hide);
      if (!hide) visible.push(el);
      el.classList.toggle('active', s === step);
      el.classList.toggle('done', s < step && !hide);
    });
    // Numérotation continue (1…n) sur les étapes visibles — pas de trou 3→6
    visible.forEach((el, i) => {
      const num = el.querySelector('.stepper-num');
      if (num) num.textContent = String(i + 1);
    });
  }

  function gymsOptions(selected) {
    const gyms = [
      ['minimes', 'Minimes'],
      ['ramonville', 'Ramonville'],
      ['etats-unis', 'États-Unis'],
      ['st-cyprien', 'Saint-Cyprien'],
      ['portet', 'Portet'],
    ];
    return (
      `<option value="">Choisir une salle</option>` +
      gyms
        .map(
          ([v, l]) =>
            `<option value="${v}" ${selected === v ? 'selected' : ''}>${l}</option>`
        )
        .join('')
    );
  }

  async function loadConfig() {
    const res = await fetch('/api/config');
    state.config = await res.json();
  }

  async function loadProduct() {
    if (!state.productId) return null;
    const pid = state.productId;
    const res = await fetch('/api/products');
    const data = await res.json();
    state.product = (data.products || []).find((p) => p.id === pid || p.legacy_id === pid);
    if (!state.product) {
      const one = await fetch(`/api/products/${encodeURIComponent(pid)}`);
      if (one.ok) {
        const body = await one.json();
        state.product = body.product;
      }
    }
    if (state.product?.id && state.product.id !== pid) {
      state.productId = state.product.id;
    }
    return state.product;
  }

  async function loadOrder() {
    if (!state.orderId || !state.token) return false;
    const qs = new URLSearchParams({ token: state.token, bc_token: state.token });
    if (state.sessionId) qs.set('session_id', state.sessionId);
    const res = await fetch(`/api/orders/${state.orderId}?${qs}`);
    if (!res.ok) return false;
    const data = await res.json();
    state.order = data.order;
    state.product = state.order.product_snapshot;
    if (!state.productId && state.product?.id) state.productId = state.product.id;
    if (state.order.documents?.photo || state.order.documents?.photo_url || state.order.documents?.has_photo) {
      state.photoUploaded = true;
    }
    if (
      state.order.documents?.id_document ||
      state.order.documents?.id_document_url ||
      state.order.documents?.has_id_document
    ) {
      state.idDocumentUploaded = true;
    }
    state.step = stepFromOrder(state.order);
    return true;
  }

  async function loadPaypalMessaging(amountEuros) {
    try {
      const gym = state.order?.customer_full?.gym || state.gymDraft || '';
      const qs = gym ? `?gym=${encodeURIComponent(gym)}` : '';
      const res = await fetch(`/api/payments/config${qs}`);
      const cfg = await res.json().catch(() => ({}));
      if (!cfg.ok || !cfg.paypal_client_id) return;
      const renderMsg = () => {
        if (!window.paypal?.Messages || !document.querySelector('[data-pp-message]')) return;
        window.paypal.Messages({ amount: amountEuros, style: { layout: 'text' } }).render('[data-pp-message]');
      };
      if (document.getElementById('paypal-sdk-js')) {
        renderMsg();
        return;
      }
      await new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.id = 'paypal-sdk-js';
        s.src = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(cfg.paypal_client_id)}&currency=EUR&components=messages&enable-funding=paylater`;
        s.onload = resolve;
        s.onerror = reject;
        document.head.appendChild(s);
      });
      renderMsg();
    } catch {
      /* messaging optionnel */
    }
  }

  function orderErrorMessage(data) {
    if (data.message) return data.message;
    if (data.error === 'payment_not_completed' || data.error === 'payment_required') {
      return paymentFailureMessage();
    }
    if (data.code === 'adult_offer_age' || /réservée aux adultes/i.test(String(data.error || ''))) {
      return (
        data.error ||
        'Cette offre est réservée aux adultes (15 ans et plus). Pour un enfant, choisissez Baby Boxe ou Boxe éducative.'
      );
    }
    if (data.code === 'oney_4x_unavailable' || /4× sans frais.*indisponible/i.test(String(data.error || ''))) {
      return (
        data.error ||
        'Le 4× sans frais par carte est momentanément indisponible. Vous pouvez payer en 4× via PayPal, ou régler en une fois par carte ou PayPal.'
      );
    }
    if (data.error === 'payplug_not_configured') {
      return 'Paiement carte temporairement indisponible. Essayez PayPal, ou contactez le club.';
    }
    if (data.error === 'payplug_url_missing') {
      return 'Impossible d\'ouvrir le paiement par carte. Réessayez ou choisissez PayPal.';
    }
    if (data.error === 'portet_payments_paused') {
      return (
        data.message ||
        'Les paiements en ligne pour la salle de Portet sont momentanément indisponibles. Contactez le club ou passez à l’accueil.'
      );
    }
    if (data.error === 'cawl_not_configured') {
      return 'Paiement CAWL temporairement indisponible. Contactez le club.';
    }
    if (data.error === 'cawl_url_missing') {
      return 'Impossible d\'ouvrir le paiement CAWL. Réessayez, ou contactez le club.';
    }
    if (/CAWL Portet est mal configuré/i.test(String(data.error || ''))) {
      return data.error;
    }
    if (data.error === 'paypal_not_configured') {
      return 'PayPal temporairement indisponible. Choisissez la carte, ou contactez le club.';
    }
    if (/PayPal Portet est mal configuré|Client Authentication failed/i.test(String(data.error || ''))) {
      return (
        data.error ||
        'PayPal Portet est mal configuré. Payez par carte, ou réessayez plus tard.'
      );
    }
    if (data.error === 'paypal_url_missing') {
      return 'Impossible d\'ouvrir PayPal. Réessayez ou choisissez la carte.';
    }
    if (data.error === 'stripe_not_configured') {
      return 'Paiement temporairement indisponible. Contactez le club.';
    }
    if (data.error === 'not_found') {
      return 'Dossier introuvable. Revenez à l\'étape identité et recommencez, ou contactez le club.';
    }
    return (data.errors || [data.error]).filter(Boolean).join(', ');
  }

  function readReferralFriend() {
    try {
      const raw = sessionStorage.getItem('boxplus_referral_friend');
      if (!raw) return null;
      const friend = JSON.parse(raw);
      if (!friend || !friend.prenom || !friend.telephone) return null;
      return friend;
    } catch (e) {
      return null;
    }
  }

  function referralFriendPayload() {
    const friend = readReferralFriend();
    return friend ? { referral_friend: friend } : {};
  }

  function payRequestBody(extra = {}) {
    const short = state.order?.customer_short || state.shortDraft;
    const email = isBalmaRetour()
      ? document.getElementById('pay_email')?.value?.trim() || short?.email || ''
      : short?.email;
    const phone = isBalmaRetour() ? '' : short?.phone;
    return {
      token: state.token,
      product_id: state.productId,
      gym: state.order?.customer_full?.gym || state.gymDraft || 'minimes',
      email,
      phone,
      customer_short: short
        ? {
            first_name: short.first_name,
            last_name: short.last_name,
            email,
            phone,
            birthdate: short.birthdate,
          }
        : undefined,
      product_snapshot: state.product || state.order?.product_snapshot,
      session_id: state.sessionId || undefined,
      ...extra,
    };
  }

  function bindShortDraftAutosave(form) {
    let timer;
    const capture = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        state.shortDraft = Object.fromEntries(new FormData(form).entries());
        saveProgress();
      }, 400);
    };
    form.querySelectorAll('input').forEach((el) => {
      el.addEventListener('input', capture);
      el.addEventListener('change', capture);
    });
  }

  function priceLabel(product) {
    return product?.stripe_price_label || product?.price_label || '—';
  }

  function esc(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  async function ensureProductForPayment() {
    if (!state.productId) return;
    const hasLabel = state.product?.stripe_price_label || state.product?.price_label;
    if (hasLabel) return;
    await loadProduct();
    if (!state.product) return;
    const snap = state.order?.product_snapshot;
    if (snap) state.product = { ...snap, ...state.product };
  }

  function bindBillingPlanForm() {
    const payBtn = document.getElementById('payBtn');
    const radios = document.querySelectorAll('input[name="billing_plan"]');
    if (!radios.length || !payBtn) return;
    const refresh = () => {
      const plan = document.querySelector('input[name="billing_plan"]:checked')?.value || 'rib';
      payBtn.textContent = plan === 'cb' ? 'Payer par carte' : 'Payer';
    };
    radios.forEach((r) => r.addEventListener('change', refresh));
    refresh();
  }

  async function renderStep4() {
    // Offre gratuite → pas d’écran paiement
    if (!orderRequiresPayment(state.order || { product_snapshot: state.product })) {
      await ensureFreeOrderMarked();
      state.step = nextStepAfterIdentity();
      if (state.step === 4) state.step = 6;
      persistAndRender();
      return;
    }
    if (state.order?.payment?.status === 'paid') {
      state.step = stepFromOrder(state.order);
      if (state.step !== 4) {
        persistAndRender();
        return;
      }
    }
    if (params.get('payplug_return') === '1') {
      await confirmPayplugReturn();
      if (state.order?.payment?.status === 'paid') {
        persistAndRender();
        return;
      }
    }
    if (params.get('cawl_return') === '1') {
      await confirmCawlReturn();
      if (state.order?.payment?.status === 'paid') {
        persistAndRender();
        return;
      }
    }
    if (params.get('paypal_return') === '1') {
      await confirmPaypalReturn();
      if (state.order?.payment?.status === 'paid') {
        persistAndRender();
        return;
      }
    }
    if (state.sessionId) {
      await confirmStripeReturn();
      if (state.order?.payment?.status === 'paid') {
        persistAndRender();
        return;
      }
    }
    await ensureProductForPayment();
    const p = state.product;
    const installmentChoice = supportsInstallmentChoice(p);
    const isComptantLike = isComptantLikeProduct(p) && !installmentChoice;
    const isPrelevement =
      !isComptantLike &&
      !installmentChoice &&
      (Boolean(p?.requires_iban) || Boolean(p?.supports_billing_choice));
    /* Essai / coaching / carte (et tout one-shot payant hors prélèvement / 4×) */
    const isOneShotPaid =
      !installmentChoice &&
      !isPrelevement &&
      orderRequiresPayment({ product_snapshot: p });
    const savedPlan = state.order?.payment?.billing_plan === 'paypal' ? 'paypal' : 'rib';
    const full = state.order?.customer_full || {};
    const payFlags = await loadPayFlags(full.gym, state.productId || p?.id || p?.legacy_id);
    const portetPaused = payFlags.portetPaused === true && !payFlags.preview;
    const portetViaCawl = !portetPaused && payFlags.portetViaCawl === true;
    const portetPaypal4x = !portetPaused && payFlags.portetPaypal4x === true;
    const showCard = portetViaCawl || payFlags.showCard;
    const priceCents = Number(p?.price_cents || 0);
    const scalapayAvailable =
      !portetPaused &&
      currentGym() !== 'portet' &&
      payFlags.scalapay === true &&
      supportsScalapay(p) &&
      priceCents >= payFlags.scalapayMinCents &&
      priceCents <= payFlags.scalapayMaxCents;
    const payplug4xPrelev =
      installmentChoice &&
      !isAdultFixedTermComptant(p) &&
      !portetViaCawl &&
      !portetPaypal4x &&
      currentGym() !== 'portet' &&
      payFlags.payplug4xPrelevement === true &&
      showCard;
    const savedPlanRaw = String(state.order?.payment?.payment_plan || '').toLowerCase();
    const savedBillingRaw = String(state.order?.payment?.billing_plan || '').toLowerCase();
    const savedInstallment =
      savedPlanRaw === 'scalapay'
        ? 'scalapay'
        : savedPlanRaw === '4x' && savedBillingRaw === 'rib'
          ? '4x-rib'
          : savedPlanRaw === '4x'
            ? '4x'
            : 'once';
    const showPaypalOnce = portetViaCawl ? false : payFlags.showPaypal;
    const showPaypalFour = isNoelOffer(p)
      ? false
      : portetViaCawl
        ? portetPaypal4x
        : payFlags.showPaypal;
    const showPaypal = showPaypalOnce || showPaypalFour;
    const portetViaPaypal = !portetViaCawl && payFlags.portetViaPaypal === true && showPaypal;
    const cardLogoKind = portetViaPaypal ? 'card-paypal' : 'card';
    const cardSmallOnce = portetViaPaypal
      ? 'Carte via PayPal'
      : portetViaCawl
        ? 'Paiement sécurisé CAWL'
        : 'Paiement sécurisé';
    const quart = fourXQuartLabel(p);
    const paypalMsgHtml = showPaypal
      ? `<div class="full" style="margin-top:8px">
              <div data-pp-message data-pp-style-layout="text" data-pp-style-logo-type="inline" data-pp-amount="${(Number(p.price_cents || 0) / 100).toFixed(2)}"></div>
            </div>`
      : '';
    const emptyPayHtml = `<p class="portet-pay-notice">${esc(
      portetPaused
        ? payFlags.portetPausedMessage ||
            'Les paiements en ligne pour la salle de Portet sont momentanément indisponibles. Contactez le club ou passez à l’accueil.'
        : 'Paiement temporairement indisponible. Contactez le club.'
    )}</p>`;
    const balmaBadgeNotice =
      isBalmaRetour() && (state.productId === 'offre-duo' || /29/.test(String(state.productId || '')))
        ? `<p class="portet-pay-notice">Badge d’accès : ton ancien badge est réactivé. Il n’est <strong>pas prélevé</strong> (offert, déjà réglé).</p>`
        : '';
    const previewNotice = payFlags.preview
      ? isBalmaRetour()
        ? '<p class="portet-pay-notice">Studio : paiement sandbox. Email obligatoire ici pour la confirmation — pas recopié sur la fiche Minimes.</p>'
        : '<p class="portet-pay-notice">Studio : tous les moyens branchés s’affichent. Les visiteurs verront les cases enregistrées après déconnexion.</p>'
      : '';
    const multiChoice =
      installmentChoice ||
      (scalapayAvailable && (isComptantLike || isOneShotPaid)) ||
      payplug4xPrelev;

    let billingHtml = '';
    if (portetPaused) {
      billingHtml = `
        <div class="full billing-plan-block">
          ${previewNotice}
          ${emptyPayHtml}
        </div>`;
    } else if (multiChoice) {
      const savedMethod = state.order?.payment?.preferred_checkout || 'card';
      const onceMethods = payMethodsHtml({
        name: 'pay_method_once',
        cardValue: 'card',
        paypalValue: 'paypal',
        showCard,
        showPaypal: showPaypalOnce,
        preferPaypal: savedMethod === 'paypal',
        cardTitle: 'Carte bancaire',
        cardSmall: cardSmallOnce,
        paypalTitle: 'PayPal',
        paypalSmall: 'Paiement en une fois',
        cardLogo: cardLogoKind,
      });
      const defaultPlan =
        savedInstallment === 'scalapay' && scalapayAvailable
          ? 'scalapay'
          : savedInstallment === '4x-rib' && payplug4xPrelev
            ? '4x-rib'
            : savedInstallment === '4x' && showPaypalFour
              ? '4x'
              : 'once';
      const bothInstallments = scalapayAvailable && (showPaypalFour || payplug4xPrelev);
      const compareNote = bothInstallments
        ? `<p class="pay-compare-note" role="note">Plusieurs façons de payer en plusieurs fois&nbsp;:
            <strong>CB en plusieurs fois</strong> (Scalapay)${payplug4xPrelev ? ', <strong>4× CB puis RIB</strong>' : ''}${
              showPaypalFour ? ', et <strong>PayPal 4× sans frais</strong>' : ''
            }.</p>`
        : portetPaypal4x || currentGym() === 'portet'
          ? `<p class="pay-compare-note" role="note">Le paiement en plusieurs fois se fait via <strong>PayPal 4× sans frais</strong> (Pay Later, si votre compte est éligible).</p>`
          : '';
      billingHtml = `
        <div class="full billing-plan-block">
          ${previewNotice}
          ${compareNote}
          <p class="sub" style="margin-top:0">Étape 1 — Choisissez votre mode de règlement</p>
          <div class="billing-choice-row" role="radiogroup" aria-label="Type de paiement">
            <label class="billing-choice">
              <input type="radio" name="payment_plan" value="once" ${defaultPlan === 'once' ? 'checked' : ''} />
              <span class="billing-choice-text">
                <strong>En une seule fois</strong>
                <small id="oncePriceSmall">${priceLabel(p)} · carte${showPaypalOnce ? ' ou PayPal' : ''}</small>
              </span>
            </label>
            ${
              scalapayAvailable
                ? `<label class="billing-choice">
              <input type="radio" name="payment_plan" value="scalapay" ${defaultPlan === 'scalapay' ? 'checked' : ''} />
              <span class="billing-choice-text">
                <strong>CB en plusieurs fois</strong>
                <small>${isNoelOffer(p) ? '3 échéances CB' : '3× ou 4× — dates ci-dessous'}</small>
              </span>
            </label>`
                : ''
            }
            ${
              payplug4xPrelev
                ? `<label class="billing-choice">
              <input type="radio" name="payment_plan" value="4x-rib" ${defaultPlan === '4x-rib' ? 'checked' : ''} />
              <span class="billing-choice-text">
                <strong>4× sans frais CB puis RIB</strong>
                <small id="ribQuartSmall">${quart}&nbsp;€ aujourd’hui · 3 prochains paiements sur votre RIB</small>
              </span>
            </label>`
                : ''
            }
            ${
              showPaypalFour
                ? `<label class="billing-choice">
              <input type="radio" name="payment_plan" value="4x" ${defaultPlan === '4x' ? 'checked' : ''} />
              <span class="billing-choice-text">
                <strong>PayPal 4× sans frais</strong>
                <small>Pay Later · aucun frais si éligible</small>
              </span>
            </label>`
                : ''
            }
          </div>
          <div id="fourXSchedule" class="fourx-schedule" style="display:none" aria-live="polite"></div>
          <div id="scalapayHelpBox" style="display:none;margin-top:12px">${scalapayHelpHtml()}</div>
          <div id="paypalFourHelp" class="paypal-four-help" style="display:none;margin-top:12px" role="note">
            <p><strong>PayPal 4× sans frais</strong> — distinct du paiement CB en plusieurs fois${payplug4xPrelev ? ' et du 4× CB puis RIB' : ''}. Aucun frais ajouté si Pay Later est proposé sur votre compte.</p>
          </div>
          <p class="sub" id="payStep2Label" style="margin:16px 0 8px">Étape 2 — Moyen de paiement</p>
          <div id="onceMethods" class="billing-choice-row">${onceMethods || emptyPayHtml}</div>
          ${scalapayAddressFieldsHtml(full)}
          <div id="paypalFourMsg" class="billing-choice-row" style="display:none">${
            showPaypalFour ? paypalMsgHtml : ''
          }</div>
        </div>`;
    } else if (isPrelevement) {
      const methods = payMethodsHtml({
        name: 'billing_plan',
        cardValue: 'rib',
        paypalValue: 'paypal',
        showCard,
        showPaypal: showPaypalOnce,
        preferPaypal: savedPlan === 'paypal',
        cardTitle: 'Carte bancaire',
        cardSmall: portetViaCawl
          ? '1ʳᵉ échéance par carte, puis prélèvement sans engagement'
          : portetViaPaypal
            ? '1ʳᵉ échéance via PayPal, puis prélèvement sans engagement'
            : '1ʳᵉ échéance par carte, puis prélèvement sans engagement',
        paypalTitle: 'PayPal',
        paypalSmall: '1ʳᵉ échéance PayPal, puis prélèvement sans engagement',
        cardLogo: cardLogoKind,
      });
      billingHtml = `
        <div class="full billing-plan-block">
          ${previewNotice}
          <div class="billing-choice-row" role="radiogroup" aria-label="Mode de paiement">
            ${methods || emptyPayHtml}
          </div>
        </div>`;
    } else if (isComptantLike || isOneShotPaid) {
      const savedOneShot =
        state.order?.payment?.preferred_checkout === 'paypal' ||
        state.order?.payment?.billing_plan === 'paypal'
          ? 'paypal'
          : 'card';
      const methods = payMethodsHtml({
        name: 'billing_plan',
        cardValue: 'card',
        paypalValue: 'paypal',
        showCard,
        showPaypal: showPaypalOnce,
        preferPaypal: savedOneShot === 'paypal',
        cardTitle: 'Carte bancaire',
        cardSmall: portetViaCawl
          ? 'Paiement sécurisé CAWL'
          : portetViaPaypal
            ? 'Carte via PayPal'
            : 'En une seule fois',
        paypalTitle: 'PayPal',
        paypalSmall: 'En une seule fois',
        cardLogo: cardLogoKind,
      });
      billingHtml = `
        <div class="full billing-plan-block">
          ${previewNotice}
          ${essaiCompleteStepsNoticeHtml()}
          <p class="sub" style="margin:12px 0 8px">Choisissez votre moyen de paiement</p>
          <div class="billing-choice-row" role="radiogroup" aria-label="Mode de paiement">
            ${methods || emptyPayHtml}
          </div>
        </div>`;
    }

    const shortPay = state.order?.customer_short || state.shortDraft || {};
    const aventureEmailHtml = isBalmaRetour()
      ? `<div class="form-grid" style="margin-bottom:16px">
          <div class="full"><label for="pay_email">Email</label>
            <input id="pay_email" name="email" type="email" value="${esc(shortPay.email || '')}" autocomplete="email" />
            <p class="sub" style="margin:6px 0 0">À remplir seulement s’il y a plusieurs fiches au même nom.</p>
          </div>
        </div>`
      : '';
    const recapKids = isPortetKidsUi()
      ? (() => {
          const g = state.order?.customer_full?.guardian || {};
          const addr = [state.order?.customer_full?.address, state.order?.customer_full?.postal_code, state.order?.customer_full?.city]
            .filter(Boolean)
            .join(', ');
          return `<div class="portet-recap" aria-label="Récapitulatif avant paiement">
            <p class="portet-recap__title">Récapitulatif</p>
            <ul>
              <li><strong>Adhérent</strong> — ${esc(shortPay.first_name || '')} ${esc(shortPay.last_name || '')}</li>
              <li><strong>Né(e) le</strong> — ${esc(shortPay.birthdate || '—')}</li>
              ${addr ? `<li><strong>Adresse</strong> — ${esc(addr)}</li>` : ''}
              <li><strong>Responsable légal</strong> — ${esc(g.first_name || '')} ${esc(g.last_name || '')}</li>
              <li><strong>Offre</strong> — ${esc(p.display_name || p.name || '')} · ${esc(priceLabel(p))}</li>
            </ul>
            <p class="sub" style="margin:8px 0 0">Une fois ou PayPal 4× sans frais.</p>
          </div>`;
        })()
      : '';
    stepContent.innerHTML = `
      <h1>Paiement</h1>
      ${essaiCompleteStepsNoticeHtml()}
      ${recapKids}
      ${
        isBalmaRetour() && (state.aventureDossierSaved || state.order?.customer_full?.address)
          ? `<div class="notice-important" style="margin:0 0 16px"><strong>Dossier enregistré</strong><p>Pas de téléphone ni d’e-mail sur la fiche Minimes — on ajoute « Balma » à ton prénom. Le club te recontacte. Tu peux aussi payer maintenant.</p></div>`
          : ''
      }
      <p class="sub" id="payCaption">${firstPaymentCaption(p)}</p>
      ${balmaBadgeNotice}
      <form id="payForm">
        ${aventureEmailHtml}
        ${
          supportsPassSport(p)
            ? `<div class="pass-sport-block full">
          <label class="pass-sport-check" for="passSport">
            <input type="checkbox" id="passSport" name="pass_sport" ${
              state.order?.payment?.pass_sport ? 'checked' : ''
            } />
            <span>J’ai un <strong>Pass sportif (Pass Sport)</strong> — aide de l’État de 50&nbsp;€ — et je souhaite le déduire</span>
          </label>
          <div id="passSportUpload" class="pass-sport-upload" ${
            state.order?.payment?.pass_sport ? '' : 'hidden'
          }>
            <p class="pass-sport-explain">
              Le <strong>Pass sportif</strong> (officiellement <strong>Pass Sport</strong>) est une <strong>aide de l’État de 50&nbsp;€</strong> pour l’inscription sportive des enfants et jeunes (ministère des Sports).
              Ce n’est <strong>pas un passeport</strong> et ce n’est <strong>pas</strong> une carte d’identité.
            </p>
            <p class="pass-sport-explain">
              Exemple et explications&nbsp;:
              <a href="https://www.ac-nantes.fr/pass-sport-124640" target="_blank" rel="noopener noreferrer">voir un exemple de Pass Sport (Académie de Nantes)</a>.
              Site officiel&nbsp;: <a href="https://www.pass.sports.gouv.fr/" target="_blank" rel="noopener noreferrer">pass.sports.gouv.fr</a>.
            </p>
            <label for="passSportFile">Photo du Pass sportif / Pass Sport (code reçu par e-mail ou SMS) — pas de passeport</label>
            <input id="passSportFile" type="file" accept="image/jpeg,image/png,image/webp,image/*" />
            <p class="sub">Photo obligatoire du <strong>Pass Sport</strong> uniquement. 50&nbsp;€ sont déduits, puis vous payez le reste en une fois ou en 4 fois. N’envoyez <strong>pas</strong> de passeport ni de pièce d’identité ici.</p>
            <p class="pass-sport-due" id="passSportDue"></p>
          </div>
        </div>`
            : ''
        }
        ${billingHtml}
        ${
          portetPaused
            ? ''
            : `${essaiCompleteStepsNoticeHtml(true)}<button type="submit" class="btn stripe block" id="payBtn">${
                p?.requires_payment === false ? 'Continuer' : 'Payer'
              }</button>`
        }
        ${
          isBalmaRetour()
            ? `<button type="button" class="btn secondary block" id="aventureDossierBtn" style="margin-top:12px">Continuer le dossier sans payer maintenant</button>`
            : ''
        }
        ${backButton('← Retour', 3)}
      </form>`;
    const passSportOn = () => Boolean(document.getElementById('passSport')?.checked);
    const dueCentsNow = () => {
      const list = Number(p?.price_cents || 0);
      return passSportOn() && supportsPassSport(p) ? Math.max(0, list - 5000) : list;
    };
    const moneyFromCents = (cents) => `${(Number(cents) / 100).toFixed(2).replace('.', ',')} €`;
    const quartNow = () => ((dueCentsNow() / 100) / 4).toFixed(2).replace('.', ',');
    const dueLabelNow = () => moneyFromCents(dueCentsNow());
    const syncPassSportPrices = () => {
      if (!supportsPassSport(p)) return;
      const on = passSportOn();
      const upload = document.getElementById('passSportUpload');
      if (upload) upload.hidden = !on;
      const fileInput = document.getElementById('passSportFile');
      if (fileInput) fileInput.required = false;
      const due = document.getElementById('passSportDue');
      if (due) due.textContent = on ? `Reste à payer : ${dueLabelNow()}` : '';
      const once = document.getElementById('oncePriceSmall');
      if (once) {
        const withPaypal = /PayPal/i.test(once.textContent);
        once.textContent = `${dueLabelNow()} · carte${withPaypal ? ' ou PayPal' : ''}`;
      }
      const rib = document.getElementById('ribQuartSmall');
      if (rib) {
        rib.innerHTML = `${quartNow()}&nbsp;€ aujourd'hui · 3 prochains paiements sur votre RIB`;
      }
      const cap = document.getElementById('payCaption');
      if (cap) {
        cap.innerHTML = on
          ? `Montant restant : <strong>${dueLabelNow()}</strong> après Pass Sport de 50&nbsp;€ — une fois ou 4 fois`
          : firstPaymentCaption(p);
      }
    };
    bindBillingPlanForm();
    if (multiChoice && !portetPaused) {
      const syncInstallmentUi = () => {
        const plan = document.querySelector('input[name="payment_plan"]:checked')?.value || 'once';
        const onceBox = document.getElementById('onceMethods');
        const addrBox = document.getElementById('scalapayAddress');
        const helpBox = document.getElementById('scalapayHelpBox');
        const paypalHelp = document.getElementById('paypalFourHelp');
        const paypalMsg = document.getElementById('paypalFourMsg');
        const schedule = document.getElementById('fourXSchedule');
        const step2 = document.getElementById('payStep2Label');
        const payBtn = document.getElementById('payBtn');
        const isOnce = plan === 'once';
        const isScalapay = plan === 'scalapay';
        const isRibFour = plan === '4x-rib';
        const isPaypalFour = plan === '4x';

        if (onceBox) onceBox.style.display = isOnce ? '' : 'none';
        if (step2) {
          step2.style.display = isOnce ? '' : 'none';
          step2.textContent = 'Étape 2 — Moyen de paiement (carte ou PayPal en une fois)';
        }
        if (helpBox) helpBox.style.display = isScalapay ? '' : 'none';
        if (paypalHelp) paypalHelp.style.display = isPaypalFour ? '' : 'none';
        if (paypalMsg) paypalMsg.style.display = isPaypalFour ? '' : 'none';
        if (schedule) {
          schedule.style.display = isScalapay || isPaypalFour || isRibFour ? '' : 'none';
          if (isScalapay) {
            schedule.innerHTML = buildFourXScheduleHtml(quartNow(), 'scalapay', dueLabelNow(), {
              noel: isNoelOffer(p),
              totalCents: dueCentsNow(),
            });
          } else if (isRibFour) {
            schedule.innerHTML = buildFourXScheduleHtml(quartNow(), 'payplug_prelevement', dueLabelNow());
          } else if (isPaypalFour) {
            schedule.innerHTML = buildFourXScheduleHtml(quartNow(), 'paypal', dueLabelNow(), {
              count: 4,
              totalCents: dueCentsNow(),
            });
          }
        }
        if (addrBox) {
          addrBox.style.display = isScalapay ? '' : 'none';
          addrBox.querySelectorAll('input, select').forEach((input) => {
            input.required = isScalapay;
          });
        }
        if (payBtn) {
          payBtn.classList.remove('pay-btn--4x-cb');
          if (isScalapay) {
            payBtn.textContent = 'Continuer vers le paiement CB';
          } else if (isRibFour) {
            payBtn.classList.add('pay-btn--4x-cb');
            payBtn.innerHTML = `${quartNow()}&nbsp;€ aujourd'hui<br><span class="pay-btn-sub">3 prochains paiements sur votre RIB</span>`;
          } else if (isPaypalFour) {
            payBtn.textContent = 'Payer via PayPal 4× sans frais';
          } else {
            payBtn.textContent = 'Payer en une fois';
          }
        }
      };
      document.querySelectorAll('input[name="payment_plan"]').forEach((el) => {
        el.addEventListener('change', syncInstallmentUi);
      });
      syncPassSportPrices();
      syncInstallmentUi();
      const passSportBox = document.getElementById('passSport');
      if (passSportBox) {
        passSportBox.addEventListener('change', () => {
          syncPassSportPrices();
          syncInstallmentUi();
        });
      }
      if (showPaypalFour) {
        loadPaypalMessaging((Number(p.price_cents || 0) / 100).toFixed(2)).catch(() => {});
      }
    } else if (showPaypalOnce) {
      loadPaypalMessaging((Number(p?.price_cents || 0) / 100).toFixed(2)).catch(() => {});
      syncPassSportPrices();
      const passSportBox = document.getElementById('passSport');
      if (passSportBox) passSportBox.addEventListener('change', syncPassSportPrices);
    } else {
      syncPassSportPrices();
      const passSportBox = document.getElementById('passSport');
      if (passSportBox) passSportBox.addEventListener('change', syncPassSportPrices);
    }
    const payBtnEl = document.getElementById('payBtn');
    if (payBtnEl && !showCard && !showPaypalOnce && !showPaypalFour && !scalapayAvailable && !payplug4xPrelev) {
      payBtnEl.disabled = true;
    }
    document.getElementById('payForm').onsubmit = async (e) => {
      e.preventDefault();
      if (portetPaused) {
        setMsg(
          payFlags.portetPausedMessage ||
            'Les paiements en ligne pour la salle de Portet sont momentanément indisponibles. Contactez le club ou passez à l’accueil.',
          'err'
        );
        return;
      }
      setMsg('Redirection…');
      saveProgress();
      const body = payRequestBody();
      const planInput = document.querySelector('input[name="billing_plan"]:checked');
      const installmentInput = document.querySelector('input[name="payment_plan"]:checked');
      if (multiChoice) {
        const plan = installmentInput?.value || 'once';
        if (plan === 'scalapay') {
          body.payment_plan = 'scalapay';
          body.pay_method = 'scalapay';
          body.billing_plan = null;
          body.address = document.querySelector('#scalapayAddress input[name="address"]')?.value?.trim();
          body.postal_code = document
            .querySelector('#scalapayAddress input[name="postal_code"]')
            ?.value?.trim();
          body.city = document.querySelector('#scalapayAddress input[name="city"]')?.value?.trim();
          body.gender = document.querySelector('#scalapayAddress select[name="gender"]')?.value;
          if (!body.gender) {
            setMsg('Civilité requise pour le paiement CB en plusieurs fois.', 'err');
            return;
          }
          if (!body.address || !body.city || !/^\d{5}$/.test(body.postal_code || '')) {
            setMsg('Adresse complète et code postal à 5 chiffres requis pour le paiement CB en plusieurs fois.', 'err');
            return;
          }
        } else if (plan === '4x-rib') {
          body.payment_plan = '4x';
          body.pay_method = 'payplug';
          body.billing_plan = 'rib';
        } else if (plan === '4x') {
          body.payment_plan = '4x';
          body.pay_method = 'paypal';
          body.billing_plan = 'paypal';
        } else {
          const onceMethod =
            document.querySelector('input[name="pay_method_once"]:checked')?.value || 'card';
          body.payment_plan = 'once';
          body.pay_method = onceMethod;
          body.billing_plan = onceMethod === 'paypal' ? 'paypal' : null;
        }
      } else if (isComptantLike || isOneShotPaid) {
        const method = planInput?.value === 'paypal' ? 'paypal' : 'card';
        body.billing_plan = method === 'paypal' ? 'paypal' : null;
        body.pay_method = method;
      } else if (planInput) {
        body.billing_plan = planInput.value;
      } else if (isPrelevement) {
        body.billing_plan = 'rib';
      }
      if (body.pay_method === 'scalapay') {
        /* Scalapay via PayPlug — ne pas forcer CAWL / PayPal Portet */
      } else if (portetViaCawl && body.pay_method !== 'paypal') {
        body.pay_method = 'cawl';
        if (body.payment_plan === '4x') {
          setMsg(
            'Pour payer en plusieurs fois, choisissez « PayPal 4× sans frais », ou réglez en une fois.',
            'err'
          );
          return;
        }
        if (body.billing_plan === 'paypal') {
          body.billing_plan = isPrelevement ? 'rib' : null;
        }
      } else if (portetViaPaypal) {
        const wasPaypalTile = body.pay_method === 'paypal';
        body.pay_method = 'paypal';
        body.billing_plan = 'paypal';
        body.paypal_landing = wasPaypalTile ? 'login' : 'billing';
        body.paypal_guest_card = !wasPaypalTile && body.payment_plan !== '4x';
      }
      if (isBalmaRetour() && (state.productId === 'offre-duo' || /29/.test(state.productId || ''))) {
        body.badge_timing = 'immediate';
        body.badge_method = 'comptant';
      } else {
        body.badge_timing = 'deferred';
        body.badge_method = 'iban';
      }
      const passSportBox = document.getElementById('passSport');
      if (passSportBox) {
        if (passSportBox.checked) {
          const file = document.getElementById('passSportFile')?.files?.[0];
          const already = Boolean(
            state.passSportUploaded ||
              state.order?.documents?.pass_sport ||
              state.order?.documents?.pass_sport_url
          );
          if (!file && !already) {
            setMsg(
              'Ajoutez la photo du Pass sportif (Pass Sport), pas un passeport, pour déduire 50 €.',
              'err'
            );
            return;
          }
          if (file) {
            setMsg('Envoi de la photo du Pass Sport…');
            const fd = new FormData();
            fd.append('pass_sport', file);
            fd.append('token', state.token);
            const upRes = await fetch(`/api/orders/${state.orderId}/pass-sport`, { method: 'POST', body: fd });
            const upData = await upRes.json().catch(() => ({}));
            if (!upRes.ok || !upData.ok) {
              setMsg(upData.message || 'Impossible d\'enregistrer la photo du Pass Sport.', 'err');
              return;
            }
            state.passSportUploaded = true;
            state.order = state.order || {};
            state.order.documents = { ...(state.order.documents || {}), pass_sport: true };
          }
          body.pass_sport = true;
        } else {
          body.pass_sport = false;
        }
      }
      const res = await fetch(`/api/orders/${state.orderId}/pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!data.ok) {
        setMsg(orderErrorMessage(data), 'err');
        return;
      }
      if (data.redirect) {
        goToPaymentUrl(data.redirect);
        return;
      }
      if (data.url) goToPaymentUrl(data.url);
    };
    bindBackButtons();
    const skipPayBtn = document.getElementById('aventureDossierBtn');
    if (skipPayBtn) {
      skipPayBtn.onclick = () => {
        setMsg('');
        goToStep(6);
      };
    }
  }

  function guardPaidStep() {
    if (isBalmaRetour() && (state.step === 5 || state.step === 6)) return false;
    if (!orderRequiresPayment(state.order) || state.order?.payment?.status === 'paid') return false;
    state.step = 4;
    setMsg(paymentFailureMessage(), 'err');
    persistAndRender();
    return true;
  }

  function roundClockHtml() {
    if (state.order?.payment?.status !== 'paid') return '';
    const paidAt = Date.parse(state.order?.payment?.paid_at || '');
    const deadlineAt = Date.parse(state.order?.funnel?.complete_deadline_at || '');
    const start = Number.isFinite(deadlineAt)
      ? deadlineAt - 30 * 60 * 1000
      : paidAt;
    if (!Number.isFinite(start)) return '';
    return `<aside class="round-clock" id="roundClock" data-paid-at="${start}" role="timer" aria-live="polite">
      <span class="round-clock__kicker">Round de 30 min</span>
      <span class="round-clock__time" id="roundClockTime">30:00</span>
      <p class="round-clock__copy" id="roundClockCopy">Le gong a sonné : tu as payé, mais tu n’es pas encore sur le ring. Finis dossier + signature avant la fin du round — sinon le club ne te verra pas inscrit.</p>
    </aside>`;
  }

  function bindRoundClock() {
    const root = document.getElementById('roundClock');
    const timeEl = document.getElementById('roundClockTime');
    const copyEl = document.getElementById('roundClockCopy');
    if (!root || !timeEl) return;
    const paidAt = Number(root.getAttribute('data-paid-at') || 0);
    const limitMs = 30 * 60 * 1000;
    let nudgeTries = 0;
    const fireNudge = () => {
      if (!state.orderId || !state.token || nudgeTries >= 6) return;
      nudgeTries += 1;
      fetch(`/api/orders/${encodeURIComponent(state.orderId)}/nudge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: state.token,
          bc_token: state.token,
          session_id: state.sessionId || undefined,
        }),
      })
        .then((res) => res.json().catch(() => ({})))
        .then((data) => {
          if (data?.complete || data?.skipped) return;
          window.setTimeout(fireNudge, 8000);
        })
        .catch(() => {
          window.setTimeout(fireNudge, 8000);
        });
    };
    const tick = () => {
      const left = Math.max(0, paidAt + limitMs - Date.now());
      const totalSec = Math.floor(left / 1000);
      const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
      const ss = String(totalSec % 60).padStart(2, '0');
      timeEl.textContent = `${mm}:${ss}`;
      root.classList.toggle('is-urgent', left > 0 && left <= 5 * 60 * 1000);
      root.classList.toggle('is-over', left <= 0);
      if (left <= 0) {
        if (copyEl) {
          copyEl.textContent =
            'Gong ! Le round est clos. On t’envoie un rappel — reviens signer pour être sur la feuille. Sans ça, tu n’es pas inscrit en salle.';
        }
        if (nudgeTries === 0) fireNudge();
      }
    };
    tick();
    if (root._roundTimer) clearInterval(root._roundTimer);
    root._roundTimer = setInterval(tick, 1000);
  }

  /* ——— Steps ——— */

  function renderStep1() {
    const p = state.product;
    if (!p) {
      stepContent.innerHTML = `
        <h1>Votre offre</h1>
        <p class="sub">Cette offre est introuvable ou n'est plus disponible.</p>
        <a href="/abonnements" class="btn block" id="seeOffers">Voir les offres disponibles</a>`;
      document.getElementById('seeOffers').onclick = leaveToChooseAnotherOffer;
      return;
    }
    const desc =
      (window.BCOffers && typeof window.BCOffers.offerDescription === 'function'
        ? window.BCOffers.offerDescription(p)
        : null) ||
      p.description ||
      '';
    const payMode =
      window.BCOffers && typeof window.BCOffers.formatPaymentMode === 'function'
        ? window.BCOffers.formatPaymentMode(p)
        : p.installments_note || '';
    const duration =
      window.BCOffers && typeof window.BCOffers.formatDuration === 'function'
        ? window.BCOffers.formatDuration(p)
        : p.duration_label || '';
    const benefits = Array.isArray(p.benefits) && p.benefits.length
      ? p.benefits
      : isLicenceLoisirsTrophy()
        ? [
            '50 € pour la saison 2026-2027',
            'Valable pour l\'ensemble des événements Boxing Center Trophy',
            'Après le paiement : discipline et catégorie de poids sur le Trophy',
            'Enregistré sur ton compte',
          ]
        : [
            'Accès aux 5 salles',
            'Cours illimités + accès libre',
            'Encadrement coach professionnel',
            'Accès libre inclus de 10h à 21h30',
          ];
    stepContent.innerHTML = `
      <h1>Votre offre</h1>
      <div class="offer-card" style="margin-bottom:24px">
        ${p.badge ? `<span class="offer-tag">${esc(p.badge)}</span>` : ''}
        <h3>${esc(p.display_name || p.name)}</h3>
        <div class="offer-price${p.price_was_label ? ' offer-price--promo' : ''}">
          ${p.price_was_label ? `<span class="offer-price-was">${esc(p.price_was_label)}</span>` : ''}
          <span class="offer-price-now">${esc(p.stripe_price_label || p.price_label)}</span>
        </div>
        ${p.installments_note ? `<p class="offer-price-sub">${esc(p.installments_note)}</p>` : ''}
        ${
          desc
            ? `<div class="offer-selection-description"><strong>À retenir</strong><p>${esc(desc)}</p></div>`
            : ''
        }
        <ul class="offer-benefits" style="margin-top:12px">
          ${benefits.map((b) => `<li>${esc(b)}</li>`).join('')}
        </ul>
        <div class="offer-meta" style="margin-top:12px">
          ${duration ? `<div><strong>Durée :</strong> ${esc(duration)}</div>` : ''}
          ${payMode ? `<div><strong>Paiement :</strong> ${esc(payMode)}</div>` : ''}
      </div>
      </div>
      <button type="button" class="btn block" id="toStep2">Continuer</button>`;
    document.getElementById('toStep2').onclick = () => {
      if (isBalmaRetour()) {
        state.gymDraft = 'minimes';
        goToStep(4);
        return;
      }
      if (isLicenceLoisirsTrophy()) {
        state.gymDraft = 'portet';
        goToStep(3);
        return;
      }
      goToStep(2);
    };
  }

  async function renderStep2() {
    const selected = state.order?.customer_full?.gym || state.gymDraft || '';
    const isCoaching = isCoachingProduct(state.product || state.order?.product_snapshot);
    if (isCoaching && !state.coachingOptions) {
      try {
        const res = await fetch('/api/coachings/options');
        const data = await res.json();
        if (data.ok) state.coachingOptions = data;
      } catch {
        /* options chargées plus tard */
      }
    }
    const coachingOpts = state.coachingOptions || {};
    const bookingDraft = state.coachingBookingDraft || {
      activity: state.order?.activity || '',
      slot: state.order?.slot || '',
      date: state.order?.booking_date || coachingOpts.min_date || '',
    };
    stepContent.innerHTML = `
      <h1>${isCoaching ? 'Votre créneau coaching' : 'Votre salle'}</h1>
      ${
        isCoaching
          ? `<p class="form-hint">Choisissez votre salle, votre activité et un créneau d’1&nbsp;heure. Réservation possible à partir de <strong>4&nbsp;jours</strong> après aujourd’hui.</p>`
          : ''
      }
      <form id="gymForm" class="form-grid">
        <div class="full"><label for="gym">${isCoaching ? 'Salle' : 'Salle principale'} *</label>
          <select id="gym" name="gym" required>${gymsOptions(selected)}</select>
        </div>
        ${
          isCoaching
            ? `
        <div><label for="cb_activity">Activité *</label>
          <select id="cb_activity" name="activity" required>${coachingSelectOptions(coachingOpts.activities, bookingDraft.activity, 'Choisir une activité')}</select>
        </div>
        <div><label for="cb_date">Date *</label>
          <input id="cb_date" name="date" type="date" required min="${esc(coachingOpts.min_date || '')}" value="${esc(bookingDraft.date || '')}" />
        </div>
        <div class="full"><label for="cb_slot">Créneau (1&nbsp;h) *</label>
          <select id="cb_slot" name="slot" required>${coachingSelectOptions(coachingOpts.slots, bookingDraft.slot, 'Choisir un créneau')}</select>
        </div>`
            : ''
        }
        <p id="portetPayPause" class="portet-pay-notice" hidden></p>
        <div class="full"><button type="submit" class="btn block">Continuer</button></div>
        <div class="full">${backButton('← Retour à l\'offre', 1)}</div>
      </form>`;
    bindBackButtons();
    const gymSelect = document.getElementById('gym');
    const pauseEl = document.getElementById('portetPayPause');
    const syncPortetPause = (flags) => {
      if (!pauseEl || !gymSelect) return;
      const show = flags?.portetPaused === true && gymSelect.value === 'portet';
      pauseEl.hidden = !show;
      pauseEl.textContent = show
        ? flags.portetPausedMessage ||
          'Les paiements en ligne pour la salle de Portet sont momentanément indisponibles. Contactez le club ou passez à l’accueil.'
        : '';
    };
    loadPayFlags('portet')
      .then((flags) => {
        syncPortetPause(flags);
        gymSelect?.addEventListener('change', () => syncPortetPause(flags));
      })
      .catch(() => {});
    document.getElementById('gymForm').onsubmit = async (e) => {
      e.preventDefault();
      const gym = document.getElementById('gym').value;
      if (!gym) {
        setMsg('Choisissez une salle', 'err');
        return;
      }
      const coachingBody = isCoaching
        ? {
            activity: document.getElementById('cb_activity')?.value || '',
            date: document.getElementById('cb_date')?.value || '',
            slot: document.getElementById('cb_slot')?.value || '',
          }
        : {};
      if (isCoaching && (!coachingBody.activity || !coachingBody.date || !coachingBody.slot)) {
        setMsg('Complétez activité, date et créneau', 'err');
        return;
      }
      setMsg('Enregistrement…');
      state.gymDraft = gym;
      if (isCoaching) state.coachingBookingDraft = { gym, ...coachingBody };
      saveProgress();

      async function patchGym(orderId, token) {
        const res = await fetch(`/api/orders/${orderId}/gym`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            token,
            gym,
            product_id: state.productId,
            source: params.get('source') || undefined,
            ...coachingBody,
          }),
        });
        return { res, data: await res.json() };
      }

      if (!state.orderId) {
        const res = await fetch('/api/orders/draft', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            product_id: state.productId,
            gym,
            source: params.get('source') || undefined,
          }),
        });
        const data = await res.json();
        if (!data.ok) {
          setMsg((data.errors || [data.error]).join(', '), 'err');
          return;
        }
        state.orderId = data.order_id;
        state.token = data.access_token;
        state.order = {
          order_id: data.order_id,
          customer_full: { gym },
          product_snapshot: state.product,
        };
        if (isCoaching) {
          const patched = await patchGym(data.order_id, data.access_token);
          if (!patched.data.ok) {
            setMsg((patched.data.errors || [patched.data.error]).join(', '), 'err');
            return;
          }
          adoptCheckoutIds(patched.data);
        }
      } else {
        const { res, data } = await patchGym(state.orderId, state.token);
        if (!data.ok && (data.error === 'not_found' || res.status === 404)) {
          const retry = await fetch('/api/orders/draft', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              product_id: state.productId,
              gym,
              source: params.get('source') || undefined,
            }),
          });
          const created = await retry.json();
          if (!created.ok) {
            setMsg(orderErrorMessage(created), 'err');
            return;
          }
          adoptCheckoutIds(created);
          if (isCoaching) {
            const patched = await patchGym(created.order_id, created.access_token);
            if (!patched.data.ok) {
              setMsg((patched.data.errors || [patched.data.error]).join(', '), 'err');
              return;
            }
            adoptCheckoutIds(patched.data);
          }
        } else if (!data.ok) {
          setMsg(orderErrorMessage(data) || (data.errors || []).join(', '), 'err');
          return;
        } else {
          adoptCheckoutIds(data);
        }
      }
      setMsg('');
      await loadOrder();
      goToStep(3);
    };
  }

  function renderStep3() {
    // coordonnées déjà données à l'assistant d'un site du club → préremplies ;
    // ce que l'utilisateur a saisi ICI (brouillon/commande) garde la priorité.
    let bcpPrefill = {};
    try { bcpPrefill = JSON.parse(sessionStorage.getItem('bcp_prefill') || '{}'); } catch (e) { /* vide */ }
    const fromTunnel = {
      first_name: params.get('prenom') || params.get('first_name') || '',
      last_name: params.get('nom') || params.get('last_name') || '',
      email: params.get('email') || '',
      phone: params.get('phone') || params.get('telephone') || '',
      birthdate: params.get('birthdate') || params.get('naissance') || '',
    };
    Object.keys(fromTunnel).forEach((k) => {
      if (!fromTunnel[k]) delete fromTunnel[k];
    });
    const short = {
      ...bcpPrefill,
      ...fromTunnel,
      ...(state.order?.customer_short || state.shortDraft || {}),
    };
    const fullDraft = state.order?.customer_full || {};
    const guardianDraft = fullDraft.guardian || {};
    const birthMax = new Date().toISOString().slice(0, 10);
    const portetKids = isPortetKidsUi();
    stepContent.innerHTML = portetKids
      ? `
      <h1>Inscription enfant</h1>
      <p class="form-hint">Parcours Baby / Enfants / Ados — salle de Portet. Optimisé pour téléphone.</p>
      <form id="shortForm" class="form-grid">
        <p class="sub full" style="margin:0">Enfant / adolescent</p>
        ${inputOrReadonly('first_name', 'Prénom de l’enfant', 'text', short.first_name)}
        ${inputOrReadonly('last_name', 'Nom de l’enfant', 'text', short.last_name)}
        <div class="full"><label for="birthdate">Date de naissance *</label>
          <input id="birthdate" name="birthdate" type="date" required
            min="1900-01-01" max="${birthMax}"
            value="${esc(short.birthdate || '')}" /></div>
        <div class="full"><label for="address">Adresse *</label>
          <input id="address" name="address" required autocomplete="street-address" value="${esc(fullDraft.address || '')}" /></div>
        <div><label for="postal_code">Code postal *</label>
          <input id="postal_code" name="postal_code" required inputmode="numeric" maxlength="5" pattern="\\d{5}" value="${esc(fullDraft.postal_code || '')}" /></div>
        <div><label for="city">Ville *</label>
          <input id="city" name="city" required value="${esc(fullDraft.city || '')}" /></div>
        <p class="sub full" style="margin:12px 0 0">Responsable légal / tuteur</p>
        <div><label for="guardian_first_name">Prénom *</label>
          <input id="guardian_first_name" name="guardian_first_name" required value="${esc(guardianDraft.first_name || '')}" /></div>
        <div><label for="guardian_last_name">Nom *</label>
          <input id="guardian_last_name" name="guardian_last_name" required value="${esc(guardianDraft.last_name || '')}" /></div>
        <div class="full"><label for="guardian_phone">Téléphone *</label>
          <input id="guardian_phone" name="guardian_phone" type="tel" required value="${esc(guardianDraft.phone || short.phone || '')}" /></div>
        <div class="full"><label for="guardian_email">E-mail *</label>
          <input id="guardian_email" name="guardian_email" type="email" required value="${esc(guardianDraft.email || short.email || '')}" /></div>
        <div class="full"><button type="submit" class="btn block">Continuer</button></div>
        <div class="full">${backButton('← Retour à la salle', 2)}</div>
      </form>`
      : `
      <h1>Vos coordonnées</h1>
      ${
        isCustomOfferFlow()
          ? `<p class="form-hint">Les infos déjà connues sont préremplies. Complétez seulement ce qui manque.</p>`
          : ''
      }
      <form id="shortForm" class="form-grid">
        ${inputOrReadonly('first_name', 'Prénom', 'text', short.first_name)}
        ${inputOrReadonly('last_name', 'Nom', 'text', short.last_name)}
        ${inputOrReadonly('email', 'Email', 'email', short.email, 'full')}
        ${inputOrReadonly('phone', 'Téléphone mobile', 'tel', short.phone, 'full')}
        <div class="full"><label for="birthdate">Date de naissance *</label>
          <input id="birthdate" name="birthdate" type="date" required
            min="1900-01-01" max="${birthMax}"
            value="${esc(short.birthdate || '')}" /></div>
        <div class="full"><button type="submit" class="btn block">Continuer</button></div>
        <div class="full">${backButton('← Retour à la salle', 2)}</div>
      </form>`;
    const form = document.getElementById('shortForm');
    bindShortDraftAutosave(form);
    bindBackButtons();
    form.onsubmit = async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target).entries());
      // Conserver une date déjà en dossier / préremplie
      if (!body.birthdate && short.birthdate) body.birthdate = short.birthdate;
      if (portetKids) {
        body.email = String(body.guardian_email || '').trim();
        body.phone = String(body.guardian_phone || '').trim();
        if (!body.address || !body.city || !/^\d{5}$/.test(String(body.postal_code || '').trim())) {
          setMsg('Adresse complète et code postal à 5 chiffres requis.', 'err');
          return;
        }
        if (!body.guardian_first_name || !body.guardian_last_name) {
          setMsg('Nom et prénom du responsable légal requis.', 'err');
          return;
        }
      }
      const phoneDigits = String(body.phone || '').replace(/\D/g, '');
      const phoneOk =
        /^0[67]\d{8}$/.test(phoneDigits) ||
        /^33[67]\d{8}$/.test(phoneDigits) ||
        /^[67]\d{8}$/.test(phoneDigits);
      if (!phoneOk) {
        setMsg('Téléphone mobile FR requis (ex. 06 12 34 56 78).', 'err');
        return;
      }
      const birthErr = validateBirthdateClient(body.birthdate);
      if (birthErr) {
        setMsg(birthErr, 'err');
        return;
      }
      const ageErr = adultOfferAgeError(body.birthdate, state.product);
      if (ageErr) {
        setMsg(ageErr, 'err');
        return;
      }
      setMsg('Envoi…');
      body.token = state.token;
      body.gym = isLicenceLoisirsTrophy()
        ? 'portet'
        : state.order?.customer_full?.gym || state.gymDraft || (isBalmaRetour() ? 'minimes' : undefined);
      state.shortDraft = body;
      saveProgress();

      if (!state.orderId) {
      const res = await fetch('/api/orders/draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...body,
            product_id: state.productId,
            source: params.get('source') || undefined,
            ...referralFriendPayload(),
          }),
      });
      const data = await res.json();
      if (!data.ok) {
        setMsg((data.errors || [data.error]).join(', '), 'err');
        return;
      }
      adoptCheckoutIds(data);
      if (portetKids && state.orderId) {
        const idRes = await fetch(`/api/orders/${state.orderId}/identity`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...body,
            product_id: state.productId,
            product_snapshot: state.product || state.order?.product_snapshot,
            ...referralFriendPayload(),
          }),
        });
        const idData = await idRes.json();
        if (!idData.ok) {
          setMsg(orderErrorMessage(idData) || (idData.errors || []).join(', '), 'err');
          return;
        }
      }
      } else {
        const res = await fetch(`/api/orders/${state.orderId}/identity`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...body,
            product_id: state.productId,
            product_snapshot: state.product || state.order?.product_snapshot,
            ...referralFriendPayload(),
          }),
        });
        const data = await res.json();
        if (!data.ok && (data.error === 'not_found' || res.status === 404)) {
          const retry = await fetch('/api/orders/draft', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ...body,
              product_id: state.productId,
              source: params.get('source') || undefined,
              ...referralFriendPayload(),
            }),
          });
          const created = await retry.json();
          if (!created.ok) {
            setMsg((created.errors || [created.error]).join(', '), 'err');
            return;
          }
          adoptCheckoutIds(created);
        } else if (!data.ok) {
          setMsg(orderErrorMessage(data), 'err');
          return;
        } else {
          adoptCheckoutIds(data);
        }
      }

      state.shortDraft = null;
      state.order = {
        ...(state.order || {}),
        order_id: state.orderId,
        customer_short: {
          first_name: body.first_name,
          last_name: body.last_name,
          email: body.email,
          phone: body.phone,
          birthdate: body.birthdate,
        },
        customer_full: {
          ...(state.order?.customer_full || {}),
          gym: body.gym,
          address: body.address || state.order?.customer_full?.address,
          postal_code: body.postal_code || state.order?.customer_full?.postal_code,
          city: body.city || state.order?.customer_full?.city,
          guardian: portetKids
            ? {
                first_name: body.guardian_first_name,
                last_name: body.guardian_last_name,
                phone: body.guardian_phone,
                email: body.guardian_email,
              }
            : state.order?.customer_full?.guardian,
        },
        product_snapshot: state.product,
      };
      setMsg('');
      await loadOrder();
      if (!orderRequiresPayment(state.order || { product_snapshot: state.product })) {
        await ensureFreeOrderMarked();
        goToStep(nextStepAfterIdentity());
        return;
      }
      goToStep(4);
    };
  }

  function validateBirthdateClient(value) {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(String(value))) {
      return 'Date de naissance invalide';
    }
    const [y, m, d] = String(value).split('-').map(Number);
    if (y < 1900 || y > new Date().getFullYear()) {
      return 'Année de naissance invalide';
    }
    const dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) {
      return 'Date de naissance invalide';
    }
    if (dt > new Date()) return 'Date de naissance invalide';
    const age = ageFromBirthdate(value);
    if (age != null && age < 3) return 'L’adhérent doit avoir au moins 3 ans';
    return null;
  }

  function renderStep5() {
    if (guardPaidStep()) return;
    // Offre sans IBAN → passer. Sinon toujours afficher (même si déjà saisi) pour pouvoir modifier.
    if (!productRequiresIban(state.order)) {
      goToStep(6);
      return;
    }
    const existingIban = state.order?.payment?.iban || '';
    const ibanMasked = state.order?.payment?.iban_masked || '';
    const hasIban = Boolean(existingIban || state.order?.payment?.has_iban);
    const ibanFrMessage =
      'Seuls les IBAN français commençant par FR sont acceptés. Si vous n’en avez pas, rapprochez-vous du manager de votre salle.';
    stepContent.innerHTML = `
      ${roundClockHtml()}
      <h1>Coordonnées bancaires</h1>
      <p class="sub">Indiquez votre IBAN pour les prochaines échéances — prélèvement sans engagement, sans surprise.</p>
      <div class="notice-important" style="margin-bottom:20px">
        <strong>IBAN français uniquement</strong>
        <p>Seuls les IBAN commençant par FR sont acceptés. Si vous n’avez pas de compte bancaire français, rapprochez-vous du manager de votre salle.</p>
      </div>
      <form id="ibanForm" class="form-grid">
        <div class="full">
          <label for="iban">IBAN français (commence par FR) ${hasIban ? '' : '*'}</label>
          <input id="iban" name="iban" ${hasIban ? '' : 'required'} placeholder="${hasIban ? ibanMasked : 'FR76 3000 6000 0112 3456 7890 189'}" autocomplete="off" spellcheck="false" maxlength="42" inputmode="text" value="${esc(existingIban)}" />
          <p class="iban-fr-hint">Exemple : FR76 … — les IBAN étrangers (DE, ES, BE…) ne passent pas.</p>
        </div>
        <div class="full"><button type="submit" class="btn block">Continuer</button></div>
        <div class="full">${backButton('← Retour au paiement', 4)}</div>
      </form>`;
    bindBackButtons();
    document.getElementById('ibanForm').onsubmit = async (e) => {
      e.preventDefault();
      const iban = document.getElementById('iban').value;
      const ibanErr =
        typeof frenchIbanError === 'function'
          ? frenchIbanError(iban)
          : !String(iban || '')
              .replace(/\s+/g, '')
              .toUpperCase()
              .startsWith('FR')
            ? ibanFrMessage
            : String(iban || '').replace(/\s+/g, '').length !== 27
              ? 'Un IBAN français compte 27 caractères (ex. FR76 3000 6000 0112 3456 7890 189).'
              : null;
      if (ibanErr) {
        setMsg(ibanErr, 'err');
        return;
      }
      setMsg('Enregistrement…');
      const res = await fetch(`/api/orders/${state.orderId}/iban`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: state.token,
          session_id: state.sessionId || undefined,
          iban,
        }),
      });
      const data = await res.json();
      if (!data.ok) {
        setMsg(orderErrorMessage(data), 'err');
        return;
      }
      // Garde l'IBAN en local même si le rechargement serveur est en retard
      state.order = state.order || {};
      state.order.payment = { ...(state.order.payment || {}), iban: String(iban || '').replace(/\s+/g, '').toUpperCase() };
      state.order.customer_full = { ...(state.order.customer_full || {}), iban: state.order.payment.iban };
      setMsg('');
      await loadOrder();
      if (!state.order?.payment?.iban) {
        state.order.payment = { ...(state.order.payment || {}), iban: String(iban || '').replace(/\s+/g, '').toUpperCase() };
      }
      goToStep(6);
    };
    bindRoundClock();
  }

  function renderStep6() {
    if (guardPaidStep()) return;
    if (!isBalmaRetour() && orderNeedsIban(state.order)) {
      goToStep(5);
      return;
    }
    const full = state.order?.customer_full || {};
    const short = state.order?.customer_short || state.shortDraft || {};
    const birthMax = new Date().toISOString().slice(0, 10);
    const photoOk = state.photoUploaded || Boolean(state.order?.documents?.photo) || Boolean(state.order?.documents?.photo_base64) || Boolean(state.order?.documents?.photo_url) || Boolean(state.order?.documents?.has_photo);
    const idOk =
      state.idDocumentUploaded ||
      Boolean(state.order?.documents?.id_document) ||
      Boolean(state.order?.documents?.id_document_url) ||
      Boolean(state.order?.documents?.has_id_document);
    const portetKidsDossier = isPortetKidsUi();
    const needsIdDocumentUi =
      portetKidsDossier ||
      Boolean((state.product || state.order?.product_snapshot || {}).requires_id_document);
    const size = partySize();
    const extraPeople = isCustomOfferFlow() ? Math.max(0, size - 1) : 0;
    const savedCompanions = Array.isArray(state.order?.companions) ? state.order.companions : [];
    let missingIdentityHtml = '';
    if (isCustomOfferFlow()) {
      const bits = [];
      if (!filledVal(short.first_name)) bits.push(inputOrReadonly('first_name', 'Prénom', 'text', short.first_name));
      if (!filledVal(short.last_name)) bits.push(inputOrReadonly('last_name', 'Nom', 'text', short.last_name));
      if (!filledVal(short.email)) bits.push(inputOrReadonly('email', 'Email', 'email', short.email, 'full'));
      if (!filledVal(short.phone)) bits.push(inputOrReadonly('phone', 'Téléphone mobile', 'tel', short.phone, 'full'));
      if (bits.length) {
        missingIdentityHtml = `<div class="full"><p class="form-hint">Infos encore manquantes pour la personne 1 (payeur)</p></div>${bits.join('')}`;
      }
    }
    let companionsHtml = '';
    if (extraPeople > 0) {
      companionsHtml = `<div class="full notice-important" style="margin:16px 0 8px">
        <strong>Cette offre est pour ${size} personnes</strong>
        <p>Complétez les infos de chaque personne. L’adresse du payeur sera réutilisée pour le club.</p>
      </div>`;
      for (let i = 0; i < extraPeople; i++) {
        const p = savedCompanions[i] || {};
        companionsHtml += `<fieldset class="full" style="border:1px solid #dbe3ea;border-radius:12px;padding:14px;margin:8px 0">
          <legend style="font-weight:700">Personne ${i + 2}</legend>
          <div class="form-grid">
            <div><label for="c${i}_first">Prénom *</label><input id="c${i}_first" name="companion_${i}_first_name" required value="${esc(p.first_name || '')}" /></div>
            <div><label for="c${i}_last">Nom *</label><input id="c${i}_last" name="companion_${i}_last_name" required value="${esc(p.last_name || '')}" /></div>
            <div><label for="c${i}_gender">Sexe</label>
              <select id="c${i}_gender" name="companion_${i}_gender">
                <option value="">—</option>
                <option value="M" ${p.gender === 'M' ? 'selected' : ''}>Homme</option>
                <option value="F" ${p.gender === 'F' ? 'selected' : ''}>Femme</option>
              </select></div>
            <div><label for="c${i}_birth">Date de naissance *</label>
              <input id="c${i}_birth" name="companion_${i}_birthdate" type="date" required min="1900-01-01" max="${birthMax}" value="${esc(p.birthdate || '')}" /></div>
            <div class="full"><label for="c${i}_email">Email</label><input id="c${i}_email" name="companion_${i}_email" type="email" value="${esc(p.email || '')}" /></div>
            <div class="full"><label for="c${i}_phone">Téléphone</label><input id="c${i}_phone" name="companion_${i}_phone" type="tel" inputmode="tel" placeholder="06 12 34 56 78" value="${esc(p.phone || '')}" /></div>
          </div>
        </fieldset>`;
      }
    }
    stepContent.innerHTML = `
      ${roundClockHtml()}
      <h1>Votre dossier</h1>
      ${
        isBalmaRetour()
          ? `<div class="notice-important" style="margin:0 0 20px">
        <strong>Fiche Boxing Center Minimes</strong>
        <p>Pas de téléphone ni d’e-mail sur cette fiche : on recopie tes infos Balma et on ajoute « Balma » à ton prénom. Même si le paiement n’est pas passé, complète ce dossier pour que le club puisse te recontacter.</p>
      </div>`
          : isCustomOfferFlow()
            ? `<div class="notice-important" style="margin:0 0 20px">
        <strong>${size > 1 ? `Offre pour ${size} personnes` : 'Offre personnalisée'}</strong>
        <p>${
          size > 1
            ? 'Indiquez les infos manquantes pour chaque personne. À la confirmation, Boxing Center reçoit le récapitulatif.'
            : 'Complétez uniquement les infos encore manquantes. À la confirmation, Boxing Center reçoit le récapitulatif.'
        }</p>
      </div>`
          : isLicenceLoisirsTrophy()
            ? `<div class="notice-important" style="margin:0 0 20px">
        <strong>Frais de participation Trophy</strong>
        <p>Après le paiement, tu reviens sur le Trophy pour choisir ta discipline et ton poids. 50 €, saison 2026-2027, pour l'ensemble des événements Boxing Center Trophy.</p>
      </div>`
          : isPaidSeanceEssai()
            ? `<div class="notice-important" style="margin:0 0 20px">
        <strong>Séance d’essai — terminez les étapes</strong>
        <p>Le paiement de 10 € ne suffit pas. Complétez ce dossier puis signez. Tant que ce n’est pas fait, vous n’êtes pas enregistré au club et votre séance n’est pas validée.</p>
      </div>`
          : `<div class="notice-important" style="margin:0 0 20px">
        <strong>Anciens et nouveaux adhérents</strong>
        <p>Allez jusqu’au bout des étapes : ce dossier, puis la signature. Tant que ce n’est pas terminé, votre abonnement ne prend pas effet — que vous soyez déjà membre ou que vous rejoigniez Boxing Center.</p>
      </div>`
      }
      <form id="fullForm" class="form-grid">
        <input type="hidden" name="token" value="${state.token}" />
        ${state.sessionId ? `<input type="hidden" name="session_id" value="${state.sessionId}" />` : ''}
        ${missingIdentityHtml}
        <div><label for="gender">Sexe *</label>
          <select id="gender" name="gender" required>
            <option value="">—</option>
            <option value="M" ${full.gender === 'M' ? 'selected' : ''}>Homme</option>
            <option value="F" ${full.gender === 'F' ? 'selected' : ''}>Femme</option>
          </select></div>
        <div><label for="birthdate">Date de naissance *</label>
          <input id="birthdate" name="birthdate" type="date" required
            min="1900-01-01" max="${birthMax}"
            value="${short.birthdate || full.birthdate || ''}" /></div>
        <div class="full"><label for="address">Adresse *</label><input id="address" name="address" required value="${full.address || ''}" /></div>
        <div><label for="postal_code">Code postal *</label><input id="postal_code" name="postal_code" required value="${full.postal_code || ''}" /></div>
        <div><label for="city">Ville *</label><input id="city" name="city" required value="${full.city || ''}" /></div>
        <div class="full photo-capture-block">
          <label>Photo${isBalmaRetour() ? '' : ' *'}</label>
          <p class="field-hint">${
            isBalmaRetour()
              ? 'Optionnel : la photo de ta fiche Balma sera recopiée si tu n’en envoies pas.'
              : 'Importez une photo depuis votre téléphone ou votre ordinateur, ou prenez-en une avec la caméra. Elle sera collée à votre dossier adhérent (badge / fiche club).'
          }</p>
          ${photoOk ? '<p class="photo-already-ok">Photo déjà enregistrée — vous pouvez en choisir une autre ci-dessous.</p>' : ''}
          <div class="photo-capture-actions">
            <label class="btn secondary photo-file-label" for="photoFile">Importer une photo</label>
            <input id="photoFile" type="file" accept="image/jpeg,image/png,image/webp,image/*" hidden />
            <label class="btn secondary photo-file-label" for="photoCapture">Prendre une photo</label>
            <input id="photoCapture" type="file" accept="image/*" capture="user" hidden />
            <button type="button" class="btn secondary" id="webcamBtn">Ouvrir la caméra</button>
          </div>
          <p class="field-hint" id="photoFileName" hidden></p>
          <video id="webcamPreview" playsinline muted hidden style="width:100%;max-width:320px;border-radius:8px;margin-top:10px;background:#111"></video>
          <canvas id="webcamCanvas" hidden></canvas>
          <img id="webcamSnap" alt="Aperçu photo" hidden style="width:100%;max-width:320px;border-radius:8px;margin-top:10px" />
          <button type="button" class="btn secondary" id="webcamCaptureBtn" hidden style="margin-top:8px">Capturer</button>
          <button type="button" class="btn secondary" id="webcamStopBtn" hidden style="margin-top:8px">Arrêter la caméra</button>
        </div>
        ${
          needsIdDocumentUi
            ? `<div class="full photo-capture-block" id="idDocumentBlock">
          <label>Pièce d’identité *</label>
          <p class="field-hint">${
            isLicenceLoisirsTrophy()
              ? 'Obligatoire pour enregistrer la licence : copie de carte d’identité, passeport ou autre pièce officielle (JPEG, PNG, WebP ou PDF).'
              : 'Ajouter une copie de la pièce d’identité : photo depuis le téléphone ou import d’un fichier (JPEG, PNG, WebP ou PDF).'
          }</p>
          ${idOk ? '<p class="photo-already-ok">Pièce d’identité déjà enregistrée — vous pouvez en choisir une autre ci-dessous.</p>' : ''}
          <div class="photo-capture-actions">
            <label class="btn secondary photo-file-label" for="idFile">Ajouter une copie de la pièce d’identité</label>
            <input id="idFile" type="file" accept="image/jpeg,image/png,image/webp,image/*,application/pdf" hidden />
            <label class="btn secondary photo-file-label" for="idCapture">Photographier la pièce</label>
            <input id="idCapture" type="file" accept="image/*" capture="environment" hidden />
          </div>
          <p class="field-hint" id="idFileName" hidden></p>
        </div>${
          portetKidsDossier
            ? `<div class="full portet-docs-download">
          <p class="sub" style="margin:0 0 8px">Documents à télécharger</p>
          <a class="btn secondary block" href="${LEGAL.ffboxe}" target="_blank" rel="noopener">Télécharger le certificat FFBoxe</a>
          <p class="field-hint">À compléter et à remettre directement au club.</p>
          <a class="btn secondary block" href="${LEGAL.reglement}" target="_blank" rel="noopener">Télécharger le règlement intérieur</a>
          <p class="field-hint">À signer et à remettre directement au club.</p>
        </div>`
            : ''
        }`
            : ''
        }
        ${companionsHtml}
        <div class="full"><button type="submit" class="btn block">Continuer</button></div>
        <div class="full">${backButton(
          productRequiresIban(state.order)
            ? '← Retour à l\'IBAN'
            : orderRequiresPayment(state.order)
              ? '← Retour au paiement'
              : '← Retour à l\'identité',
          productRequiresIban(state.order) ? 5 : orderRequiresPayment(state.order) ? 4 : 3
        )}</div>
      </form>`;

    let webcamStream = null;
    let photoBlob = null;
    const video = document.getElementById('webcamPreview');
    const canvas = document.getElementById('webcamCanvas');
    const snap = document.getElementById('webcamSnap');
    const fileInput = document.getElementById('photoFile');
    const photoCapture = document.getElementById('photoCapture');
    const fileNameHint = document.getElementById('photoFileName');
    const idFile = document.getElementById('idFile');
    const idCapture = document.getElementById('idCapture');
    const idFileName = document.getElementById('idFileName');
    let idBlob = null;

    function showPhotoPreview(blob, label) {
      if (!blob) return;
      photoBlob = blob;
      if (snap.src && snap.src.startsWith('blob:')) URL.revokeObjectURL(snap.src);
      snap.src = URL.createObjectURL(blob);
      snap.hidden = false;
      if (fileNameHint) {
        fileNameHint.hidden = !label;
        fileNameHint.textContent = label || '';
      }
    }

    async function stopWebcam() {
      if (webcamStream) {
        webcamStream.getTracks().forEach((t) => t.stop());
        webcamStream = null;
      }
      video.hidden = true;
      document.getElementById('webcamCaptureBtn').hidden = true;
      document.getElementById('webcamStopBtn').hidden = true;
    }

    document.getElementById('webcamBtn').onclick = async () => {
      try {
        webcamStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: 720 }, height: { ideal: 720 } },
          audio: false,
        });
        video.srcObject = webcamStream;
        await video.play();
        video.hidden = false;
        document.getElementById('webcamCaptureBtn').hidden = false;
        document.getElementById('webcamStopBtn').hidden = true;
        setMsg('');
      } catch (err) {
        setMsg('Caméra inaccessible. Autorisez la caméra dans votre navigateur puis réessayez.', 'err');
      }
    };

    document.getElementById('webcamCaptureBtn').onclick = () => {
      const w = video.videoWidth || 640;
      const h = video.videoHeight || 480;
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d').drawImage(video, 0, 0, w, h);
      canvas.toBlob(
        async (blob) => {
          if (!blob) return;
          if (fileInput) fileInput.value = '';
          showPhotoPreview(blob, '');
          await stopWebcam();
          setMsg('Photo capturée — vous pouvez continuer.');
        },
        'image/jpeg',
        0.92
      );
    };

    fileInput.onchange = async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      if (!file.type || !file.type.startsWith('image/')) {
        setMsg('Choisissez une image JPEG, PNG ou WebP.', 'err');
        fileInput.value = '';
        return;
      }
      await stopWebcam();
      showPhotoPreview(file, file.name);
      setMsg('Photo importée — vous pouvez continuer.');
    };
    if (photoCapture) {
      photoCapture.onchange = async () => {
        const file = photoCapture.files && photoCapture.files[0];
        if (!file) return;
        await stopWebcam();
        showPhotoPreview(file, file.name || 'Photo');
        setMsg('Photo capturée — vous pouvez continuer.');
      };
    }

    function showIdPicked(file) {
      idBlob = file;
      if (idFileName) {
        idFileName.hidden = false;
        idFileName.textContent = file.name || 'Document sélectionné';
      }
    }
    if (idFile) {
      idFile.onchange = () => {
        const file = idFile.files && idFile.files[0];
        if (!file) return;
        const okType =
          file.type.startsWith('image/') || file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
        if (!okType) {
          setMsg('Pièce d’identité : image ou PDF.', 'err');
          idFile.value = '';
          return;
        }
        showIdPicked(file);
        setMsg('Pièce d’identité importée — vous pouvez continuer.');
      };
    }
    if (idCapture) {
      idCapture.onchange = () => {
        const file = idCapture.files && idCapture.files[0];
        if (!file) return;
        showIdPicked(file);
        setMsg('Pièce d’identité photographiée — vous pouvez continuer.');
      };
    }

    document.getElementById('webcamStopBtn').onclick = () => stopWebcam();
    // Bouton stop masqué — la caméra s'arrête automatiquement après capture
    document.getElementById('webcamStopBtn').hidden = true;

    document.getElementById('fullForm').onsubmit = async (e) => {
      e.preventDefault();
      setMsg('Enregistrement…');
      const source = photoBlob;
      if (source) {
        const prepared = await prepareMemberPhoto(source);
        const fd = new FormData();
        fd.append('photo', prepared);
        fd.append('token', state.token);
        const photoRes = await fetch(`/api/orders/${state.orderId}/photo`, {
          method: 'POST',
          body: fd,
        });
        const photoData = await photoRes.json();
        if (!photoData.ok) {
          setMsg(orderErrorMessage(photoData) || 'Échec upload photo', 'err');
          return;
        }
        state.photoUploaded = true;
      } else if (!photoOk && !isBalmaRetour()) {
        setMsg('Importez une photo ou prenez-en une avec la caméra avant de continuer.', 'err');
        return;
      }

      if (needsIdDocumentUi) {
        if (idBlob) {
          const fdId = new FormData();
          fdId.append('id_document', idBlob, idBlob.name || 'piece-identite.jpg');
          fdId.append('token', state.token);
          const idRes = await fetch(`/api/orders/${state.orderId}/id-document`, {
            method: 'POST',
            body: fdId,
          });
          const idData = await idRes.json();
          if (!idData.ok) {
            setMsg(orderErrorMessage(idData) || 'Échec envoi de la pièce d’identité', 'err');
            return;
          }
          state.idDocumentUploaded = true;
        } else if (!idOk) {
          setMsg('Ajoutez une copie de la pièce d’identité avant de continuer.', 'err');
          return;
        }
      }

      await stopWebcam();
      const fd = new FormData(e.target);
      const body = Object.fromEntries(fd.entries());
      if (extraPeople > 0) {
        const companions = [];
        for (let i = 0; i < extraPeople; i++) {
          const person = {
            first_name: String(body[`companion_${i}_first_name`] || '').trim(),
            last_name: String(body[`companion_${i}_last_name`] || '').trim(),
            gender: String(body[`companion_${i}_gender`] || '').trim(),
            birthdate: String(body[`companion_${i}_birthdate`] || '').trim(),
            email: String(body[`companion_${i}_email`] || '').trim(),
            phone: String(body[`companion_${i}_phone`] || '').trim(),
          };
          delete body[`companion_${i}_first_name`];
          delete body[`companion_${i}_last_name`];
          delete body[`companion_${i}_gender`];
          delete body[`companion_${i}_birthdate`];
          delete body[`companion_${i}_email`];
          delete body[`companion_${i}_phone`];
          if (!person.email && !person.phone) {
            setMsg(`Personne ${i + 2} : indiquez un email ou un téléphone.`, 'err');
            return;
          }
          const birthErrC = validateBirthdateClient(person.birthdate);
          if (birthErrC) {
            setMsg(`Personne ${i + 2} : ${birthErrC}`, 'err');
            return;
          }
          const ageErrC = adultOfferAgeError(person.birthdate, state.product || state.order?.product_snapshot);
          if (ageErrC) {
            setMsg(`Personne ${i + 2} : ${ageErrC}`, 'err');
            return;
          }
          companions.push(person);
        }
        body.companions = companions;
      }
      const birthErr = validateBirthdateClient(body.birthdate);
      if (birthErr) {
        setMsg(birthErr, 'err');
        return;
      }
      const ageErr = adultOfferAgeError(body.birthdate, state.product || state.order?.product_snapshot);
      if (ageErr) {
        setMsg(ageErr, 'err');
        return;
      }
      // Renvoie l'IBAN déjà saisi — évite le faux « IBAN requis » si le store
      // distant n'a pas encore propagé payment.iban sur cette instance.
      if (!body.iban) {
        const stored = state.order?.payment?.iban || state.order?.customer_full?.iban;
        if (stored && !String(stored).includes('•')) body.iban = stored;
      }
      const res = await fetch(`/api/orders/${state.orderId}/profile`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!data.ok) {
        if (data.error === 'iban_required' || data.error === 'iban_invalid') {
          setMsg(orderErrorMessage(data), 'err');
          goToStep(5);
          return;
        }
        setMsg(orderErrorMessage(data), 'err');
        return;
      }
      setMsg('');
      await loadOrder();
      if (
        isBalmaRetour() &&
        !['paid', 'free'].includes(String(state.order?.payment?.status || ''))
      ) {
        state.aventureDossierSaved = true;
        goToStep(4);
        return;
      }
      goToStep(7);
    };
    bindBackButtons();
    bindRoundClock();
  }

  const LEGAL = {
    cgv: '/cgv',
    reglement: '/reglement-interieur',
    medical: '/attestation-medicale',
    ffboxe: '/certificat-ffboxe',
  };

  function initSignaturePad(canvas) {
    const ctx = canvas.getContext('2d');
    const ratio = Math.max(window.devicePixelRatio || 1, 1);
    const cssW = canvas.clientWidth || 640;
    const cssH = 180;
    canvas.width = Math.floor(cssW * ratio);
    canvas.height = Math.floor(cssH * ratio);
    canvas.style.height = `${cssH}px`;
    ctx.scale(ratio, ratio);
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#0B1F3A';

    let drawing = false;
    let strokes = 0;

    function pos(ev) {
      const rect = canvas.getBoundingClientRect();
      const src = ev.touches ? ev.touches[0] : ev;
      return { x: src.clientX - rect.left, y: src.clientY - rect.top };
    }

    function start(ev) {
      ev.preventDefault();
      drawing = true;
      const p = pos(ev);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
    }

    function move(ev) {
      if (!drawing) return;
      ev.preventDefault();
      const p = pos(ev);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      strokes += 1;
    }

    function end(ev) {
      if (!drawing) return;
      ev.preventDefault();
      drawing = false;
    }

    canvas.addEventListener('mousedown', start);
    canvas.addEventListener('mousemove', move);
    canvas.addEventListener('mouseup', end);
    canvas.addEventListener('mouseleave', end);
    canvas.addEventListener('touchstart', start, { passive: false });
    canvas.addEventListener('touchmove', move, { passive: false });
    canvas.addEventListener('touchend', end);

    return {
      clear() {
        ctx.clearRect(0, 0, cssW, cssH);
        strokes = 0;
      },
      hasInk() {
        return strokes > 8;
      },
      toDataURL() {
        return canvas.toDataURL('image/png');
      },
    };
  }

  function renderStep7() {
    if (guardPaidStep()) return;
    stepContent.innerHTML = `
      ${roundClockHtml()}
      <h1>Signature</h1>
      ${
        isPaidSeanceEssai()
          ? `<div class="notice-important" style="margin:0 0 16px">
        <strong>Dernière étape pour être enregistré</strong>
        <p>Sans cette signature, le paiement de 10 € ne vous inscrit pas au club. Signez pour valider votre séance d’essai.</p>
      </div>`
          : ''
      }
      <canvas id="sigPad" class="signature-pad" width="640" height="180" style="width:100%;display:block;cursor:crosshair"></canvas>
      <div class="signature-actions">
        <button type="button" class="btn secondary" id="clearSig">Effacer</button>
      </div>
      <div class="consent-box">
        <label><input type="checkbox" id="consent_cgv" required />
          <span class="consent-text">J'accepte les <a class="legal-link" href="${LEGAL.cgv}" target="_blank" rel="noopener">conditions générales de vente</a> *</span></label>
      </div>
      <div class="consent-box">
        <label><input type="checkbox" id="consent_reglement" required />
          <span class="consent-text">J'accepte le <a class="legal-link" href="${LEGAL.reglement}" target="_blank" rel="noopener">règlement intérieur du club</a> *</span></label>
      </div>
      <div class="consent-box">
        <label><input type="checkbox" id="consent_medical" required />
          <span class="consent-text">J'atteste sur l'honneur l'absence de contre-indication à la pratique sportive et j'ai pris connaissance de la <a class="legal-link" href="${LEGAL.medical}" target="_blank" rel="noopener">déclaration médicale</a> *</span></label>
      </div>
      <button type="button" class="btn block" id="signBtn">Valider</button>
      <button type="button" class="btn secondary block" id="previewContractBtn" style="margin-top:12px">Prévisualiser la facture</button>
      ${backButton('← Retour', 6)}`;

    const pad = initSignaturePad(document.getElementById('sigPad'));
    document.getElementById('clearSig').onclick = () => pad.clear();
    document.getElementById('previewContractBtn').onclick = () => {
      window.BCContract.openView(state.orderId, {
        token: state.token,
        sessionId: state.sessionId,
        returnStep: 7,
      });
    };
    document.getElementById('signBtn').onclick = async () => {
      if (
        !document.getElementById('consent_cgv').checked ||
        !document.getElementById('consent_reglement').checked ||
        !document.getElementById('consent_medical').checked
      ) {
        setMsg('Veuillez accepter les conditions et la déclaration médicale.', 'err');
        return;
      }
      if (!pad.hasInk()) {
        setMsg('Signez dans le cadre avant de valider.', 'err');
        return;
      }
      const birthdate =
        state.order?.customer_short?.birthdate ||
        state.order?.customer_full?.birthdate ||
        state.shortDraft?.birthdate;
      const ageErr = adultOfferAgeError(birthdate, state.product || state.order?.product_snapshot);
      if (ageErr) {
        setMsg(ageErr, 'err');
        return;
      }
      setMsg('Finalisation…');
      const signBody = JSON.stringify({
          token: state.token,
          session_id: state.sessionId || undefined,
          consent_cgv: true,
          consent_reglement: true,
        consent_medical: true,
        signature_image: pad.toDataURL(),
      });
      const doSign = async () => {
        const res = await fetch(`/api/orders/${state.orderId}/sign`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: signBody,
        });
        return res.json();
      };
      let data = await doSign();
      if (!data.ok && data.error === 'payment_required') {
        // Le paiement peut être confirmé côté Stripe mais pas encore synchronisé :
        // on resynchronise puis on retente automatiquement une fois.
        setMsg('Vérification du paiement…');
        if (state.sessionId) {
          await fetch('/api/checkout/confirm-session', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ session_id: state.sessionId }),
          }).catch(() => {});
        }
        await loadOrder();
        data = await doSign();
      }
      if (!data.ok) {
        setMsg(orderErrorMessage(data) || 'Erreur', 'err');
        return;
      }
      state.step = 8;
      state.emailWarning = data.email_warning || null;
      state.dispatchError = data.dispatch_error || null;
      clearCacheAfterConfirm();
      setMsg('');
      syncUrl();
      await render();
    };
    bindBackButtons();
    bindRoundClock();
  }

  function renderStep8() {
    if (guardPaidStep()) return;
    // Garantit le cache vide même si on arrive ici via refresh / already_signed
    clearCacheAfterConfirm();
    const p = state.product;
    const emailNote = state.emailWarning
      ? `<div class="notice-important" style="margin-top:16px;text-align:left"><strong>Email non envoyé</strong><p>Votre inscription est bien enregistrée. L'email de confirmation n'a pas pu être envoyé (${esc(state.emailWarning)}). Téléchargez votre facture ou votre dossier ci-dessous, ou contactez le club.</p></div>`
      : '';
    const dispatchNote = state.dispatchError
      ? `<div class="notice-important" style="margin-top:12px;text-align:left"><strong>Traitement club en attente</strong><p>Votre paiement est OK. L'enregistrement automatique au club a échoué (${esc(state.dispatchError)}). Le club va finaliser votre dossier — gardez votre référence.</p></div>`
      : '';
    const homeHref =
      (window.BCPaths && typeof window.BCPaths.link === 'function'
        ? window.BCPaths.link('/')
        : null) || '/';
    if (isLicenceLoisirsTrophy()) {
      const trophyReturn =
        'https://boxing-trophy-20.vercel.app/?paid=1' +
        (state.orderId ? '&order=' + encodeURIComponent(state.orderId) : '');
      stepContent.innerHTML = `
      <div class="success-page success-page--celebrate" style="margin:20px auto">
        <div class="success-icon-wrap" aria-hidden="true">
          <span class="success-ring"></span>
          <span class="success-burst">${Array.from({ length: 8 }, () => '<i></i>').join('')}</span>
          <div class="success-icon"></div>
        </div>
        <h1>Frais payés</h1>
        <p class="sub" style="margin-top:-4px">Merci — 50 €, frais de participation saison 2026-2027. Tu reviens sur le Trophy pour choisir ton poids.</p>
        ${emailNote}
        <div class="info-box" style="text-align:left">
          <strong>Référence :</strong> ${state.orderId}<br />
          <strong>Offre :</strong> Frais de participation Trophy, saison 2026-2027 — 50,00 €
        </div>
        <div class="info-box" style="text-align:left;margin-top:16px">
          <strong>Ensuite</strong>
          <ol style="margin:10px 0 0 18px;padding:0;line-height:1.55">
            <li>Revenir sur le Trophy (le bouton ci-dessous, ou la redirection automatique).</li>
            <li>Choisir ta discipline et ta catégorie de poids.</li>
            <li>Ces infos sont enregistrées sur ton compte.</li>
          </ol>
        </div>
        <div class="success-actions" style="display:flex;flex-direction:column;gap:12px;margin-top:24px">
          <a class="btn block" id="trophyContinueBtn" href="${trophyReturn}">Choisir mon poids sur le Trophy</a>
          <button type="button" class="btn secondary block" id="downloadContractBtn">Télécharger ma facture 50 €</button>
          <a href="${homeHref}" class="btn secondary block" id="confirmHomeBtn">Retour à l'accueil boutique</a>
        </div>
      </div>`;
      document.getElementById('confirmHomeBtn')?.addEventListener('click', () => {
        clearCacheAfterConfirm();
      });
      document.getElementById('trophyContinueBtn')?.addEventListener('click', () => {
        clearCacheAfterConfirm();
      });
      document.getElementById('downloadContractBtn').onclick = () => {
        window.BCContract.openView(state.orderId, { token: state.token });
      };
      window.setTimeout(() => {
        window.location.href = trophyReturn;
      }, 2500);
      return;
    }
    stepContent.innerHTML = `
      <div class="success-page success-page--celebrate" style="margin:20px auto">
        <div class="success-icon-wrap" aria-hidden="true">
          <span class="success-ring"></span>
          <span class="success-burst">${Array.from({ length: 8 }, () => '<i></i>').join('')}</span>
          <div class="success-icon"></div>
        </div>
        <h1>Inscription confirmée</h1>
        <p class="sub" style="margin-top:-4px">${
          orderRequiresPayment(state.order)
            ? 'Merci — votre paiement est enregistré.'
            : 'Merci — votre inscription gratuite est enregistrée.'
        }</p>
        ${emailNote}
        ${dispatchNote}
        <div class="info-box" style="text-align:left">
          <strong>Référence :</strong> ${state.orderId}<br />
          <strong>Offre :</strong> ${p?.display_name || p?.name || '—'}
          ${
            state.order?.addons?.blade?.status === 'paid'
              ? `<br /><strong>Gants Blade ${esc(state.order.addons.blade.color_label || '')} ${esc(state.order.addons.blade.size || '')} :</strong> 17,90 € — possibilité de retrait dès le jour même à ${esc(/cyprien/i.test(state.order.addons.blade.pickup_gym || '') ? 'Saint-Cyprien' : 'Minimes')}`
              : ''
          }
        </div>
        <div class="success-actions" style="display:flex;flex-direction:column;gap:12px;margin-top:24px">
          <a href="${homeHref}" class="btn block" id="confirmHomeBtn">Retour à l'accueil</a>
          <button type="button" class="btn secondary block" id="downloadContractBtn">Télécharger ma facture</button>
          <button type="button" class="btn secondary block" id="downloadDossierBtn">Télécharger mon dossier</button>
        </div>
      </div>`;
    document.getElementById('confirmHomeBtn')?.addEventListener('click', () => {
      clearCacheAfterConfirm();
    });
    document.getElementById('downloadContractBtn').onclick = () => {
      window.BCContract.openView(state.orderId, { token: state.token });
    };
    document.getElementById('downloadDossierBtn').onclick = () => {
      window.BCContract.openDossier(state.orderId, {
        token: state.token,
        sessionId: state.sessionId,
      });
    };
  }

  let stripeConfirmDone = false;
  let payplugConfirmDone = false;
  let paypalConfirmDone = false;
  let cawlConfirmDone = false;
  let upsellConfirmDone = false;

  function renderUpsell() {
    const u = state.order?.upsell?.product || {};
    const sizes = u.sizes && u.sizes.length ? u.sizes : ['10oz', '12oz', '14oz'];
    const colors = u.colors && u.colors.length
      ? u.colors
      : [{ id: 'noir-blanc', label: 'Noir / Blanc' }];
    const defSize = u.default_size || '12oz';
    const defColor = u.default_color || colors[0]?.id || 'noir-blanc';
    const pickupGyms = u.pickup_gyms && u.pickup_gyms.length
      ? u.pickup_gyms
      : ['Barrière de Paris - Minimes', 'Toulouse St-Cyprien'];
    const gymSlug = state.order?.customer_full?.gym || '';
    const defPickup = gymSlug === 'st-cyprien'
      ? (pickupGyms.find((g) => /cyprien/i.test(g)) || pickupGyms[1] || pickupGyms[0])
      : (pickupGyms.find((g) => /minimes/i.test(g)) || pickupGyms[0]);
    const showColor = colors.length > 1;
    const img = u.image
      ? `<img src="${u.image}" alt="" class="blade-upsell__img" id="bladeUpsellImg" />`
      : '';
    stepContent.innerHTML = `
      <div class="blade-upsell">
        <p class="eyebrow" style="color:var(--bc-gold);margin-bottom:8px">Destockage rentrée</p>
        <h1>Gants Blade 10 / 12 / 14oz à 17,90&nbsp;€</h1>
        <p class="sub">Au lieu de 40&nbsp;€ — coloris Noir et Blanc. Paiement carte ou PayPal, sans quitter votre inscription.</p>
        <article class="blade-upsell__card">
          ${img}
          <div>
            <h2>${esc(u.name || 'Gants de boxe Blade Noir et Blanc')}</h2>
            <p class="blade-upsell__price"><strong>17,90&nbsp;€</strong> <s>40,00&nbsp;€</s></p>
            <p class="blade-upsell__pickup"><strong>Retrait :</strong> Boxing Center Toulouse Minimes ou Saint-Cyprien. Possibilité de retrait dès le jour même.<br />Lun–ven 12h–14h et 17h–21h · samedi 15h–18h.</p>
            ${showColor ? `<label for="bladeColor">Couleur</label>
            <select id="bladeColor">${colors.map((c) => `<option value="${esc(c.id)}" ${c.id === defColor ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}</select>` : ''}
            <label for="bladeSize">Taille</label>
            <select id="bladeSize">${sizes.map((s) => `<option value="${esc(s)}" ${s === defSize ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
            <label for="bladePickup">Salle de retrait</label>
            <select id="bladePickup">${pickupGyms.map((g) => `<option value="${esc(g)}" ${g === defPickup ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select>
          </div>
        </article>
        <div class="blade-upsell__actions">
          <button type="button" class="btn block" id="bladePayCard">Payer 17,90&nbsp;€ par carte</button>
          <button type="button" class="btn secondary block" id="bladePayPaypal">Payer avec PayPal</button>
          <button type="button" class="btn secondary block" id="bladeSkip">Passer et continuer l’inscription</button>
        </div>
      </div>`;

    function selectedChoice() {
      return {
        color: document.getElementById('bladeColor')?.value || defColor,
        size: document.getElementById('bladeSize')?.value || defSize,
        pickup_gym: document.getElementById('bladePickup')?.value || defPickup,
      };
    }

    document.getElementById('bladeColor')?.addEventListener('change', () => {
      const color = colors.find((c) => c.id === selectedChoice().color);
      const imgEl = document.getElementById('bladeUpsellImg');
      if (imgEl && color?.image) imgEl.src = color.image;
    });

    async function checkoutBlade(payMethod) {
      setMsg('Ouverture du paiement…');
      const choice = selectedChoice();
      try {
        const res = await fetch(`/api/orders/${state.orderId}/upsell/checkout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            token: state.token,
            bc_token: state.token,
            pay_method: payMethod,
            size: choice.size,
            color: choice.color,
            pickup_gym: choice.pickup_gym,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (data.mode === 'demo' || data.already_paid) {
          await loadOrder();
          setMsg('');
          await persistAndRender();
          return;
        }
        if (data.url) {
          window.location.href = data.url;
          return;
        }
        setMsg(orderErrorMessage(data) || 'Paiement indisponible pour le moment.', 'err');
      } catch {
        setMsg('Paiement indisponible pour le moment.', 'err');
      }
    }

    document.getElementById('bladePayCard').onclick = () => checkoutBlade('card');
    document.getElementById('bladePayPaypal').onclick = () => checkoutBlade('paypal');
    document.getElementById('bladeSkip').onclick = async () => {
      setMsg('Suite de l’inscription…');
      try {
        await fetch(`/api/orders/${state.orderId}/upsell/skip`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: state.token, bc_token: state.token }),
        });
      } catch {
        /* continue anyway */
      }
      await loadOrder();
      setMsg('');
      await persistAndRender();
    };
  }

  async function confirmUpsellReturn() {
    const kind = params.get('upsell_return');
    if (!kind || upsellConfirmDone) return false;
    if (!state.orderId || !state.token) return false;
    upsellConfirmDone = true;
    setMsg('Vérification du paiement des gants…');
    try {
      const res = await fetch(`/api/orders/${state.orderId}/upsell/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: state.token,
          bc_token: state.token,
          payment_id: params.get('payment_id'),
          paypal_order_id: pickPaypalOrderIdFromUrl(params),
        }),
      });
      const data = await res.json().catch(() => ({}));
      await loadOrder();
      if (data.ok && (data.paid || data.already_paid)) {
        setMsg('Gants ajoutés — poursuivez votre inscription.', 'ok');
        params.delete('upsell_return');
        syncUrl();
        return true;
      }
      if (data.pending) {
        setMsg(data.message || 'Paiement des gants en cours…');
        return true;
      }
      setMsg(orderErrorMessage(data) || 'Le paiement des gants n’a pas été confirmé. Vous pouvez réessayer ou passer.', 'err');
      return false;
    } catch {
      setMsg('Le paiement des gants n’a pas été confirmé. Vous pouvez réessayer ou passer.', 'err');
      return false;
    }
  }

  async function confirmPayplugReturn() {
    if (params.get('payplug_return') !== '1' || payplugConfirmDone) return false;
    if (!state.orderId || !state.token) return false;
    payplugConfirmDone = true;
    setMsg('Vérification du paiement…');
    try {
      const res = await fetch('/api/checkout/confirm-payplug', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          order_id: state.orderId,
          token: state.token,
          bc_token: state.token,
          payment_id: state.order?.payment?.payplug_payment_id,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.ok && (data.paid || data.already_paid)) {
        await loadOrder();
        if (data.redirect) {
          window.location.href = data.redirect;
          return true;
        }
        state.step = stepFromOrder(state.order);
        setMsg('');
        return true;
      }
      if (data.pending) {
        setMsg(
          data.message ||
            'Votre paiement est en cours de validation. Cette page se mettra à jour automatiquement.',
          ''
        );
        window.setTimeout(async () => {
          payplugConfirmDone = false;
          await confirmPayplugReturn();
          if (state.order?.payment?.status === 'paid') persistAndRender();
        }, 4000);
        return false;
      }
      setMsg(data.message || data.error || 'Paiement non confirmé', 'err');
    } catch {
      setMsg('Impossible de vérifier le paiement pour le moment.', 'err');
    }
    return false;
  }

  async function confirmCawlReturn() {
    if (params.get('cawl_return') !== '1' || cawlConfirmDone) return false;
    if (!state.orderId || !state.token) return false;
    cawlConfirmDone = true;
    setMsg('Vérification du paiement…');
    try {
      const hostedId =
        String(params.get('hostedCheckoutId') || params.get('hosted_checkout_id') || '').trim() ||
        state.order?.payment?.cawl_hosted_checkout_id ||
        '';
      const res = await fetch('/api/checkout/confirm-cawl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          order_id: state.orderId,
          token: state.token,
          bc_token: state.token,
          hosted_checkout_id: hostedId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.ok && (data.paid || data.already_paid)) {
        await loadOrder();
        if (data.redirect) {
          window.location.href = data.redirect;
          return true;
        }
        state.step = stepFromOrder(state.order);
        setMsg('');
        return true;
      }
      setMsg(data.message || data.error || 'Paiement non confirmé', 'err');
    } catch {
      setMsg('Impossible de vérifier le paiement pour le moment.', 'err');
    }
    return false;
  }

  async function confirmPaypalReturn() {
    if (params.get('paypal_return') !== '1' || paypalConfirmDone) return false;
    if (!state.orderId || !state.token) return false;
    paypalConfirmDone = true;
    setMsg('Vérification du paiement PayPal…');
    try {
      const res = await fetch('/api/checkout/confirm-paypal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          order_id: state.orderId,
          token: state.token,
          bc_token: state.token,
          paypal_order_id:
            pickPaypalOrderIdFromUrl(params) || state.order?.payment?.paypal_order_id,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.ok && (data.paid || data.already_paid)) {
        await loadOrder();
        if (data.redirect) {
          window.location.href = data.redirect;
          return true;
        }
        state.step = stepFromOrder(state.order);
        setMsg('');
        return true;
      }
      setMsg(data.message || data.error || 'Paiement PayPal non confirmé', 'err');
    } catch {
      setMsg('Impossible de vérifier le paiement PayPal pour le moment.', 'err');
    }
    return false;
  }

  async function confirmStripeReturn() {
    if (isPspReturn(params)) return false;
    const sessionId = params.get('session_id') || state.sessionId;
    if (!sessionId || stripeConfirmDone) return false;
    stripeConfirmDone = true;
    state.sessionId = sessionId;

    let data = {};
    const res = await fetch('/api/checkout/confirm-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: sessionId }),
    });
    try {
      data = await res.json();
    } catch {
      data = {};
    }
    await loadOrder();

    if (state.order?.payment?.status === 'paid') {
      state.step = stepFromOrder(state.order);
      setMsg('');
      return true;
    }

    state.step = isBalmaRetour() ? 6 : 4;
    state.sessionId = null;
    setMsg(paymentFailureMessage(), 'err');
    syncUrl();
    return false;
  }

  async function render() {
    const showUpsell =
      Boolean(state.order?.upsell?.show) &&
      state.step >= 6 &&
      state.step < 8 &&
      !orderNeedsIban(state.order);
    updateStepper(state.step);
    if (showUpsell) {
      renderUpsell();
      saveProgress();
      return;
    }
    if (state.step === 1) {
      await ensureProductLoaded();
      renderStep1();
    } else if (state.step === 2) await renderStep2();
    else if (state.step === 3) renderStep3();
    else if (state.step === 4) await renderStep4();
    else if (state.step === 5) renderStep5();
    else if (state.step === 6) renderStep6();
    else if (state.step === 7) renderStep7();
    else renderStep8();
    saveProgress();
  }

  async function init() {
    const orderHint = params.get('order') || '';
    if (
      params.get('type') === 'materiel' ||
      /^MAT-/i.test(orderHint)
    ) {
      location.replace(`/success.html${location.search || ''}`);
      return;
    }

    restoreProgress();
    if (isBalmaRetour() && state.step < 4) {
      state.gymDraft = 'minimes';
      state.step = 4;
    }
    lockAventureBackNav();
    await loadConfig();

    if (state.orderId && state.token && !params.get('order')) {
      syncUrl();
    }

    if (params.get('cancelled')) {
      state.step = isBalmaRetour() ? 6 : 4;
      state.sessionId = null;
      setMsg(paymentFailureMessage('cancelled'), 'err');
      params.delete('cancelled');
      syncUrl();
    }

    if (params.get('upsell_cancelled') === '1') {
      setMsg('Paiement des gants annulé — vous pouvez réessayer ou continuer sans les gants.');
      params.delete('upsell_cancelled');
      syncUrl();
    }

    if (state.orderId && state.token) {
      await confirmUpsellReturn();
      await confirmPayplugReturn();
      await confirmCawlReturn();
      await confirmPaypalReturn();
      await confirmStripeReturn();
      const loaded = await loadOrder();
      if (state.order?.payment?.status === 'paid') {
        state.step = Math.max(state.step, stepFromOrder(state.order));
      } else if (loaded && orderRequiresPayment(state.order) && state.step > 4 && !isBalmaRetour()) {
        state.step = 4;
      } else if (!loaded && state.step >= 4 && !isPspReturn(params)) {
        setMsg(
          'Impossible de recharger votre dossier — vous pouvez tout de même payer si vos coordonnées sont enregistrées.',
          'err'
        );
      }
      if (
        params.get('pay') === '1' &&
        state.order &&
        orderRequiresPayment(state.order) &&
        state.order.payment?.status !== 'paid' &&
        state.order.payment?.status !== 'free' &&
        state.order.customer_short
      ) {
        state.step = 4;
      }
    }

    await ensureProductLoaded();

    if (!state.productId && !state.product) {
      state.step = 1;
    }

    if (!state.productId && state.product) state.productId = state.product.id;

    // Ne pas forcer le paiement si l'utilisateur est explicitement sur l'étape offre
    // (ex. retour pour changer d'offre). Sinon reprendre le tunnel en cours.
    const explicitStep1 = Number(params.get('step') || 0) === 1;
    const orderProductId =
      state.order?.product_id || state.order?.product_snapshot?.id || state.order?.product_snapshot?.legacy_id;
    const productMismatch =
      state.productId &&
      orderProductId &&
      state.productId !== orderProductId &&
      state.productId !== state.order?.product_snapshot?.legacy_id;

    if (productMismatch && !params.get('order')) {
      // URL = nouvelle offre, dossier local = ancienne → repartir à zéro
      clearProgress();
      state.orderId = null;
      state.token = null;
      state.sessionId = null;
      state.order = null;
      state.step = 1;
    } else if (state.step === 1 && state.orderId && state.order && !explicitStep1) {
      state.step = stepFromOrder(state.order);
    }

    if (state.step >= 8 || state.order?.signature?.signed_at) {
      state.step = 8;
      clearCacheAfterConfirm();
    }

    syncUrl();
    await render();
  }

  window.addEventListener('beforeunload', saveProgress);
  window.addEventListener('pagehide', saveProgress);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveProgress();
  });

  init();
})();
