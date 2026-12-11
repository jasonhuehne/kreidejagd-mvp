// Mailversand für Login-Links.
// Lokal (oder ohne RESEND_API_KEY): kein Versand, der Link steht im Terminal bzw. im Server-Log.
// Online mit RESEND_API_KEY: Versand über Resend (resend.com, kostenlos bis 3.000 Mails/Monat).
//   MAIL_FROM: Absender, z. B. "Spielhafen <login@deine-domain.com>". Ohne eigene, bei Resend bestätigte
//   Domain geht nur der Test-Absender onboarding@resend.dev, und der darf nur an die eigene Resend-Adresse schicken.
"use strict";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function createResendMailer({ apiKey, from, siteName, fetchImpl = fetch }) {
  return {
    kind: "resend",
    async send({ to, subject, link }) {
      const text = `Hi!\n\nClick this link to sign in to ${siteName}:\n${link}\n\nThe link works once and for 15 minutes. If you didn't ask for it, just ignore this email.`;
      const html = `<div style="font:16px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif;color:#1c2420;max-width:480px">
<p>Hi!</p><p>Click the button to sign in to ${esc(siteName)}.</p>
<p><a href="${esc(link)}" style="display:inline-block;background:#1c2420;color:#fff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:10px">Sign in</a></p>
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

module.exports = { createMailer, createResendMailer };
