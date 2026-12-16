/**
 * Envoi Brevo — API REST en priorité (pas de blocage IP Vercel).
 */
const fs = require('fs');
const nodemailer = require('nodemailer');

const DEFAULT_SENDER_EMAIL = 'contact@boxingcenter.fr';
const DEFAULT_SENDER_NAME = 'Boxing Center';

function readApiKey() {
  return (process.env.BREVO_API_KEY || '').trim().replace(/^["']|["']$/g, '');
}

function apiKeyConfigured() {
  return readApiKey().startsWith('xkeysib-');
}

function smtpConfigured() {
  const user = process.env.SMTP_USER || process.env.BREVO_SMTP_LOGIN;
  const pass = process.env.SMTP_PASS || process.env.BREVO_SMTP_KEY;
  return Boolean(user && pass);
}

function senderEmail() {
  const configured = process.env.BREVO_SENDER_EMAIL || '';
  if (smtpLogin().startsWith('c8c262001@')) {
    if (configured && !configured.includes('contact@boxingcenter.fr')) return configured;
    return 'david@toulouse-minimes-boxing-club.fr';
  }
  return configured || DEFAULT_SENDER_EMAIL;
}

function senderName() {
  return process.env.BREVO_SENDER_NAME || 'Boxing Center';
}

function defaultReplyTo() {
  return (
    process.env.BREVO_REPLY_TO ||
    process.env.MAIL_REPLY_TO ||
    'boxingcenter31@gmail.com'
  );
}

function onVercel() {
  return Boolean(process.env.VERCEL);
}

function smtpLogin() {
  const smtpUser = String(process.env.SMTP_USER || '').trim();
  const brevoLogin = String(process.env.BREVO_SMTP_LOGIN || '').trim();
  const pass = process.env.SMTP_PASS || process.env.BREVO_SMTP_KEY;
  // Vercel peut encore avoir SMTP_USER=ae591b… alors que la cle xsmtpsib est pour c8c262001
  if (
    pass &&
    smtpUser.startsWith('ae591b') &&
    brevoLogin.startsWith('c8c262001@')
  ) {
    return brevoLogin;
  }
  return smtpUser || brevoLogin;
}

function preferSmtp() {
  if (String(process.env.BREVO_PREFER_SMTP || '').trim() === '1') return true;
  // Repli Brevo TMBC (c8c262001) : forcer SMTP sans variable Vercel oubliee
  if (smtpLogin().startsWith('c8c262001@') && smtpConfigured()) return true;
  return false;
}

function apiLooksBlocked(msg) {
  const m = String(msg || '').toLowerCase();
  return (
    /not yet activated|smtp account|suspend|disabled|blocked|invalid.*key|unauthorized|forbidden/.test(
      m
    )
  );
}

function normalizeAttachments(attachments = []) {
  const out = [];
  for (const att of attachments) {
    const name = att.filename || att.name || 'piece-jointe.pdf';
    if (att.content != null) {
      let buf;
      if (Buffer.isBuffer(att.content)) buf = att.content;
      else if (typeof att.content === 'string') buf = Buffer.from(att.content, 'utf8');
      else buf = Buffer.from(att.content);
      if (buf.length >= 500) out.push({ name, content: buf });
      continue;
    }
    if (att.path && fs.existsSync(att.path)) {
      const buf = fs.readFileSync(att.path);
      if (buf.length >= 500) out.push({ name, content: buf });
    }
  }
  return out;
}

let smtpTransport = null;

function getSmtpTransport() {
  if (!smtpTransport) {
    const host = process.env.SMTP_HOST || process.env.BREVO_SMTP_HOST || 'smtp-relay.brevo.com';
    const user = smtpLogin();
    const pass = process.env.SMTP_PASS || process.env.BREVO_SMTP_KEY;
    const port = Number(process.env.SMTP_PORT || process.env.BREVO_SMTP_PORT || 587);
    smtpTransport = nodemailer.createTransport({
      host,
      port,
      secure: port === 465 || process.env.SMTP_SECURE === 'true',
      auth: { user, pass },
    });
  }
  return smtpTransport;
}

async function sendViaRestApi({ to, subject, html, text, replyTo, attachments, cc, fromName, fromEmail, headers }) {
  const apiKey = readApiKey();
  const files = normalizeAttachments(attachments);
  const body = {
    sender: {
      name: fromName || senderName(),
      email: fromEmail || senderEmail(),
    },
    to: [{ email: to }],
    replyTo: { email: replyTo || defaultReplyTo(), name: senderName() },
    subject: subject || 'Message Boxing Center',
    htmlContent: html || undefined,
    textContent: text || undefined,
  };
  const ccList = (Array.isArray(cc) ? cc : [cc]).map((e) => String(e || '').trim()).filter(Boolean);
  if (ccList.length) body.cc = ccList.map((email) => ({ email }));
  if (headers && typeof headers === 'object' && Object.keys(headers).length) {
    body.headers = headers;
  }
  if (files.length) {
    body.attachment = files.map((f) => ({
      name: f.name,
      content: f.content.toString('base64'),
    }));
  }

  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': apiKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
  });

  const raw = await res.text();
  let data = {};
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    data = { message: raw.slice(0, 200) };
  }
  if (!res.ok) {
    throw new Error(data.message || data.error || `Brevo API HTTP ${res.status}`);
  }
  return { sent: true, messageId: data.messageId, via: 'brevo-api', sender: senderEmail() };
}

async function sendViaSmtp({ to, subject, html, text, replyTo, attachments, cc, fromName, fromEmail }) {
  const name = fromName || senderName();
  const email = fromEmail || senderEmail();
  const info = await getSmtpTransport().sendMail({
    from: `"${name}" <${email}>`,
    to,
    cc: (Array.isArray(cc) ? cc : [cc]).filter(Boolean).join(',') || undefined,
    replyTo: replyTo || defaultReplyTo(),
    subject: subject || 'Message Boxing Center',
    text: text || '',
    html: html || undefined,
    attachments: attachments || [],
  });
  return { sent: true, messageId: info.messageId, via: 'brevo-smtp' };
}

async function sendEmailViaBrevo({ to, subject, html, text, replyTo, attachments, cc, fromName, fromEmail, headers }) {
  if (!to) throw new Error('Destinataire email manquant');
  if (!apiKeyConfigured() && !smtpConfigured()) return null;

  const smtpOpts = { to, subject, html, text, replyTo, attachments, cc, fromName, fromEmail };

  if (smtpConfigured() && (preferSmtp() || !apiKeyConfigured())) {
    return sendViaSmtp(smtpOpts);
  }

  if (apiKeyConfigured()) {
    try {
      return await sendViaRestApi({
        to,
        subject,
        html,
        text,
        replyTo,
        attachments,
        cc,
        fromName,
        fromEmail,
        headers,
      });
    } catch (err) {
      if (smtpConfigured() && apiLooksBlocked(err.message)) {
        return sendViaSmtp(smtpOpts);
      }
      throw err;
    }
  }

  if (onVercel() && !smtpConfigured()) {
    return null;
  }

  return sendViaSmtp(smtpOpts);
}

function isConfigured() {
  if (preferSmtp() && smtpConfigured()) return true;
  if (onVercel()) return apiKeyConfigured() || smtpConfigured();
  return apiKeyConfigured() || smtpConfigured();
}

module.exports = {
  DEFAULT_SENDER_EMAIL,
  DEFAULT_SENDER_NAME,
  senderEmail,
  senderName,
  defaultReplyTo,
  smtpLogin,
  apiKeyConfigured,
  isConfigured,
  sendEmailViaBrevo,
};
