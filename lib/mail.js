// Mailversand für Login-Links.
// Lokal (oder ohne RESEND_API_KEY): kein Versand, der Link steht im Terminal bzw. im Server-Log.
// Online mit RESEND_API_KEY: Versand über Resend (resend.com, kostenlos bis 3.000 Mails/Monat).
//   MAIL_FROM: Absender, z. B. "Hostjam <login@hostjam.io>". Ohne eigene, bei Resend bestätigte
//   Domain geht nur der Test-Absender onboarding@resend.dev, und der darf nur an die eigene Resend-Adresse schicken.
"use strict";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function createResendMailer({ apiKey, from, siteName, fetchImpl = fetch }) {
  return {
    kind: "resend",
    async send({ to, subject, link, purpose }) {
      const change = purpose === "email-change";
      const what = change ? `confirm this as your new email address for ${siteName}` : `sign in to ${siteName}`;
      const text = `Hi!\n\nClick this link to ${what}:\n${link}\n\nThe link works once and for 15 minutes. If you didn't ask for it, just ignore this email.`;
      const html = `<div style="font:16px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif;color:#1c2420;max-width:480px">
<p>Hi!</p><p>Click the button to ${esc(what)}.</p>
<p><a href="${esc(link)}" style="display:inline-block;background:#1c2420;color:#fff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:10px">${change ? "Confirm new email" : "Sign in"}</a></p>
<p style="color:#5f6a63;font-size:14px">The link works once and for 15 minutes. If you didn't ask for it, just ignore this email.</p></div>`;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      try {
        const r = await fetchImpl("https://api.resend.com/emails", {
          method: "POST", signal: ctrl.signal,
          headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
          body: JSON.stringify({ from, to: [to], subject, text, html }),
        });
        if (!r.ok) {
          const detail = await r.text().catch(() => "");
          throw Object.assign(new Error(`Resend ${r.status}: ${detail.slice(0, 300)}`), { mail: true });
        }
      } finally { clearTimeout(timer); }
    },
  };
}

function createMailer({ devMailer, siteName, devMode, log = console.log, env = process.env }) {
  if (env.RESEND_API_KEY) {
    return createResendMailer({ apiKey: env.RESEND_API_KEY, from: env.MAIL_FROM || `${siteName} <onboarding@resend.dev>`, siteName });
  }
  if (!devMode) log("Hinweis: RESEND_API_KEY fehlt. Login-Links werden nicht verschickt, sondern stehen nur im Server-Log.");
  return devMailer;
}

// ---------- Mails vom Admin: an einzelne Nutzer, Newsletter, Service-Hinweise ----------
// send({ to, subject, text, html, headers }) und sendBatch([...]) (Resend: bis 100 Mails pro Aufruf).
// Ohne RESEND_API_KEY: nichts verschicken, nur ins Terminal schreiben (lokal) und als "logged" melden.
function createSender({ env = process.env, siteName, log = console.log, fetchImpl = fetch }) {
  const apiKey = env.RESEND_API_KEY;
  // Absender für Newsletter/Updates; eigene Adresse möglich (z. B. "Hostjam <news@hostjam.io>"), sonst die Login-Adresse
  const from = env.MAIL_FROM_NEWS || env.MAIL_FROM || `${siteName} <onboarding@resend.dev>`;
  const replyTo = env.MAIL_REPLY_TO || undefined;
  async function call(pathname, body) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
      const r = await fetchImpl("https://api.resend.com" + pathname, {
        method: "POST", signal: ctrl.signal,
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error(`Resend ${r.status}: ${(await r.text().catch(() => "")).slice(0, 300)}`);
      return r.json().catch(() => ({}));
    } finally { clearTimeout(timer); }
  }
  const shape = (m) => ({ from, to: [m.to], subject: m.subject, text: m.text, html: m.html, ...(replyTo ? { reply_to: replyTo } : {}), ...(m.headers ? { headers: m.headers } : {}) });
  return {
    kind: apiKey ? "resend" : "log",
    async send(m) {
      if (!apiKey) { log(`\n✉  Mail an ${m.to}: ${m.subject}\n${m.text.slice(0, 600)}\n`); return { delivered: false }; }
      await call("/emails", shape(m));
      return { delivered: true };
    },
    // Liefert pro Mail { ok, error }; Fehler eines Pakets brechen die anderen nicht ab
    async sendBatch(list) {
      const results = [];
      for (let i = 0; i < list.length; i += 100) {
        const chunk = list.slice(i, i + 100);
        if (!apiKey) { for (const m of chunk) log(`✉  Mail an ${m.to}: ${m.subject}${m.headers && m.headers["List-Unsubscribe"] ? " · abmelden: " + m.headers["List-Unsubscribe"] : ""}`); results.push(...chunk.map(() => ({ ok: true, delivered: false }))); continue; }
        try { await call("/emails/batch", chunk.map(shape)); results.push(...chunk.map(() => ({ ok: true, delivered: true }))); }
        catch (e) { results.push(...chunk.map(() => ({ ok: false, error: e.message }))); }
      }
      return results;
    },
  };
}

module.exports = { createMailer, createResendMailer, createSender };
