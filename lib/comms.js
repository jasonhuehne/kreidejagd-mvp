// Kommunikation aus dem Admin-Bereich: Mails an einzelne Nutzer, Newsletter/Service-Hinweise und Blog.
//
// Rechtliches (EU/DE, auch für USA unschädlich):
// - Newsletter (Werbung, Produkt-News) nur an Accounts mit Zustimmung (user.newsletter === true),
//   jede Mail mit Abmeldelink und List-Unsubscribe-Kopfzeilen (Ein-Klick-Abmeldung, RFC 8058).
// - Service-Hinweise (Ausfälle, AGB-Änderungen, Sicherheit) dürfen an alle Accounts gehen, aber nur dafür.
// - Gesperrte Accounts bekommen keine Rundmails.
"use strict";
const crypto = require("crypto");
const md = require("./markdown");
const blog = require("./blog");

const SEGMENTS = { all: "Everyone", free: require("./beta").on() ? "Beta testers (free plan)" : "Free plan", pro: "Pro plan", active30: "Active in the last 30 days" };
const KINDS = { newsletter: "Newsletter (opt-in only)", notice: "Service notice (all accounts)" };
const DAY = 24 * 3600 * 1000;
const id = (p) => p + crypto.randomBytes(6).toString("hex");

function slugify(s) {
  return String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "post";
}

function createComms({ store, sender, siteName, audit, log = () => {} }) {
  const secret = store.meta("mailSecret", crypto.randomBytes(32).toString("hex"));
  const unsubToken = (userId) => crypto.createHmac("sha256", secret).update("unsub:" + userId).digest("base64url").slice(0, 32);
  const checkToken = (userId, t) => {
    const want = Buffer.from(unsubToken(userId)), got = Buffer.from(String(t || ""));
    return want.length === got.length && crypto.timingSafeEqual(want, got);
  };
  const unsubscribeUrl = (base, user) => `${base}/unsubscribe?u=${encodeURIComponent(user.id)}&t=${unsubToken(user.id)}`;

  function setNewsletter(user, on, via) {
    if (!!user.newsletter === !!on) return user;
    store.updateUser(user.id, { newsletter: !!on, newsletterAt: Date.now(), newsletterVia: via });
    audit(user.email, on ? "subscribe" : "unsubscribe", user.email, via, { userId: user.id });
    return store.userById(user.id);
  }

  // ---------- Mail-Vorlage ----------
  function emailHtml({ body, base, footer }) {
    const content = md.render(body, { base, linkStyle: "color:#3b7a2c" });
    return `<!doctype html><html><body style="margin:0;background:#f6f5f0;padding:24px 12px">
<div style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #e2e1d8;border-radius:12px;padding:28px;font:16px/1.6 system-ui,-apple-system,'Segoe UI',sans-serif;color:#1c2420">
<div style="font-weight:700;font-size:18px;margin-bottom:18px"><a href="${md.esc(base)}/" style="color:#1c2420;text-decoration:none">${md.esc(siteName)}</a></div>
${content}
</div>
<div style="max-width:560px;margin:14px auto 0;font:13px/1.5 system-ui,sans-serif;color:#8a938c;text-align:center">${footer}</div>
</body></html>`;
  }
  function footerFor(kind, base, user) {
    if (kind === "newsletter") {
      const u = unsubscribeUrl(base, user);
      return {
        html: `You get this email because you signed up for updates from ${md.esc(siteName)}. <a href="${md.esc(u)}" style="color:#5f6a63">Unsubscribe</a>`,
        text: `You get this email because you signed up for updates from ${siteName}. Unsubscribe: ${u}`,
        headers: { "List-Unsubscribe": `<${u}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
      };
    }
    if (kind === "notice") return {
      html: `Important service message about your ${md.esc(siteName)} account. Manage email updates in your <a href="${md.esc(base)}/account#email" style="color:#5f6a63">account settings</a>.`,
      text: `Important service message about your ${siteName} account. Manage email updates in your account settings: ${base}/account#email`,
    };
    return { html: `Sent by the ${md.esc(siteName)} team. Just reply to this email if you have questions.`, text: `Sent by the ${siteName} team. Just reply to this email if you have questions.` };
  }
  function compose(kind, user, { subject, body }, base) {
    const f = footerFor(kind, base, user);
    return { to: user.email, subject, text: `${md.toText(body)}\n\n--\n${f.text}\n`, html: emailHtml({ body, base, footer: f.html }), headers: f.headers };
  }
  function preview(kind, { subject, body }, base) {
    const fake = { id: "u_preview", email: "someone@example.com" };
    return compose(kind, fake, { subject, body }, base);
  }

  function record(m, extra) {
    return store.addMail({ id: id("m_"), at: Date.now(), to: m.to, subject: m.subject, ...extra });
  }

  // ---------- Empfänger ----------
  const lastActive = (u) => Math.max(u.lastLoginAt || 0, u.createdAt || 0, ...store.gamesByOwner(u.id).map(g => g.updatedAt || 0));
  function audience(kind, segment) {
    const now = Date.now();
    return store.allUsers().filter(u => !u.blocked && !u.test && u.email
      && (kind !== "newsletter" || u.newsletter === true)
      && (segment === "free" ? (u.plan || "free") === "free" : segment === "pro" ? u.plan === "pro" : segment === "active30" ? now - lastActive(u) < 30 * DAY : true));
  }
  function audienceCounts() {
    const out = {};
    for (const k of Object.keys(KINDS)) { out[k] = {}; for (const s of Object.keys(SEGMENTS)) out[k][s] = audience(k, s).length; }
    return out;
  }

  // ---------- Automatische Mails (Moderation: Ersteller informieren, Admins alarmieren) ----------
  // Wirft nie: eine fehlgeschlagene Mail darf eine Moderationsentscheidung nicht aufhalten.
  async function sendSystem(user, { subject, body }, base, kind = "system") {
    if (!user || !user.email || user.test) return null;
    const m = compose("direct", user, { subject, body }, base);
    let status = "sent", error;
    try { status = (await sender.send(m)).delivered ? "sent" : "logged"; }
    catch (e) { status = "failed"; error = e.message; log(`Mail an ${user.email} fehlgeschlagen: ${e.message}`); }
    return record(m, { kind, userId: user.id, by: "system", status, error, body });
  }

  // ---------- Mail an einen Nutzer ----------
  async function sendDirect(admin, user, { subject, body }, base) {
    subject = String(subject || "").trim().slice(0, 200); body = String(body || "").trim().slice(0, 20000);
    if (!subject || !body) throw Object.assign(new Error("Subject and text are required."), { status: 400 });
    if (user.test) throw Object.assign(new Error("Test accounts have no real email address."), { status: 400 });
    const m = compose("direct", user, { subject, body }, base);
    let status = "sent", error;
    try { status = (await sender.send(m)).delivered ? "sent" : "logged"; }
    catch (e) { status = "failed"; error = e.message; }
    const rec = record(m, { kind: "direct", userId: user.id, by: admin.email, status, error, body });
    audit(admin.email, "mail-direct", user.email, subject + (status === "failed" ? " · FAILED" : ""), { userId: user.id });
    if (status === "failed") throw Object.assign(new Error("Sending failed: " + error), { status: 502 });
    return rec;
  }

  // ---------- Rundmails (Kampagnen) ----------
  function cleanCampaign(b, prev = {}) {
    const c = { ...prev };
    if (b.subject !== undefined) c.subject = String(b.subject).trim().slice(0, 200);
    if (b.body !== undefined) c.body = String(b.body).slice(0, 50000);
    if (b.kind !== undefined) { if (!KINDS[b.kind]) throw Object.assign(new Error("Unknown kind."), { status: 400 }); c.kind = b.kind; }
    if (b.segment !== undefined) { if (!SEGMENTS[b.segment]) throw Object.assign(new Error("Unknown audience."), { status: 400 }); c.segment = b.segment; }
    return c;
  }
  function saveCampaign(admin, b, existing) {
    if (existing && existing.status !== "draft") throw Object.assign(new Error("This mail was already sent."), { status: 409 });
    const c = cleanCampaign(b, existing || { id: id("c_"), kind: "newsletter", segment: "all", subject: "", body: "", status: "draft", createdAt: Date.now(), createdBy: admin.email });
    c.updatedAt = Date.now();
    store.putCampaign(c);
    if (!existing) audit(admin.email, "mail-draft", c.id, c.subject);
    return c;
  }
  async function testCampaign(admin, c, base) {
    if (!c.subject || !c.body) throw Object.assign(new Error("Add a subject and text first."), { status: 400 });
    const m = compose(c.kind, admin, { subject: "[Test] " + c.subject, body: c.body }, base);
    let status = "sent";
    try { status = (await sender.send(m)).delivered ? "sent" : "logged"; } catch (e) { throw Object.assign(new Error("Sending failed: " + e.message), { status: 502 }); }
    record(m, { kind: "test", userId: admin.id, campaignId: c.id, by: admin.email, status });
    return { to: admin.email, status };
  }
  async function sendCampaign(admin, c, base) {
    if (c.status !== "draft") throw Object.assign(new Error("This mail was already sent."), { status: 409 });
    if (!c.subject || !c.body) throw Object.assign(new Error("Add a subject and text first."), { status: 400 });
    const users = audience(c.kind, c.segment);
    if (!users.length) throw Object.assign(new Error("Nobody in this audience yet."), { status: 400 });
    Object.assign(c, { status: "sending", sentAt: Date.now(), sentBy: admin.email, recipients: users.length, failed: 0 });
    store.putCampaign(c);
    audit(admin.email, c.kind === "newsletter" ? "newsletter-send" : "mail-notice", c.id, `${c.subject} · ${users.length} recipients · ${SEGMENTS[c.segment]}`);
    // Im Hintergrund verschicken; der Admin sieht den Fortschritt in der Liste
    (async () => {
      const mails = users.map(u => compose(c.kind, u, c, base));
      const results = await sender.sendBatch(mails);
      results.forEach((r, i) => record(mails[i], { kind: c.kind, userId: users[i].id, campaignId: c.id, by: admin.email, status: r.ok ? (r.delivered ? "sent" : "logged") : "failed", error: r.error }));
      const failed = results.filter(r => !r.ok).length;
      store.putCampaign({ ...store.campaignById(c.id), status: failed === results.length ? "failed" : "sent", failed, doneAt: Date.now() });
      if (failed) log(`Rundmail ${c.id}: ${failed} von ${results.length} fehlgeschlagen`);
    })().catch((e) => { store.putCampaign({ ...store.campaignById(c.id), status: "failed", error: e.message }); });
    return c;
  }

  // ---------- Blog ----------
  function uniqueSlug(want, selfId) {
    let s = slugify(want), n = 2;
    const base = s;
    while (true) { const other = store.postBySlug(s); if (!other || other.id === selfId) return s; s = `${base}-${n++}`; }
  }
  function savePost(admin, b, existing) {
    const p = existing ? { ...existing } : { id: id("p_"), title: "", slug: "", body: "", excerpt: "", status: "draft", createdAt: Date.now(), author: admin.email };
    if (b.title !== undefined) p.title = String(b.title).trim().slice(0, 160);
    if (b.body !== undefined) p.body = String(b.body).slice(0, 100000);
    if (b.excerpt !== undefined) p.excerpt = String(b.excerpt).trim().slice(0, 300);
    if (b.cover !== undefined) p.cover = /^https?:\/\/|^\/(?!\/)/.test(String(b.cover || "").trim()) ? String(b.cover).trim().slice(0, 500) : "";
    if (b.coverAlt !== undefined) p.coverAlt = String(b.coverAlt || "").trim().slice(0, 200);
    if (b.seoTitle !== undefined) p.seoTitle = String(b.seoTitle || "").trim().slice(0, 90);
    if (b.tags !== undefined) p.tags = blog.normalizeTags(b.tags);
    if (!p.title) throw Object.assign(new Error("The post needs a title."), { status: 400 });
    if (b.slug !== undefined || !p.slug) p.slug = uniqueSlug(b.slug || p.title, p.id);
    let action = existing ? "post-edit" : "post-create";
    if (b.status === "published" && p.status !== "published") { p.status = "published"; p.publishedAt = p.publishedAt || Date.now(); action = "post-publish"; }
    if (b.status === "draft" && p.status !== "draft") { p.status = "draft"; action = "post-unpublish"; }
    p.updatedAt = Date.now();
    store.putPost(p);
    audit(admin.email, action, p.slug, p.title);
    return p;
  }
  function deletePost(admin, p) { store.deletePost(p.id); audit(admin.email, "post-delete", p.slug, p.title); }
  const published = () => store.allPosts().filter(p => p.status === "published");
  const postExcerpt = (p) => p.excerpt || md.excerpt(p.body, 220);

  // Blog-Artikel als Newsletter-Entwurf übernehmen
  function campaignFromPost(admin, p, base) {
    const body = `# ${p.title}\n\n${postExcerpt(p)}\n\n[Read the full post](${base}/blog/${p.slug})`;
    const c = saveCampaign(admin, { kind: "newsletter", segment: "all", subject: p.title, body });
    store.putCampaign({ ...c, fromPost: p.id });
    return store.campaignById(c.id);
  }

  return {
    SEGMENTS, KINDS, unsubscribeUrl, checkToken, setNewsletter, preview, audience, audienceCounts, sendDirect, sendSystem,
    saveCampaign, testCampaign, sendCampaign, savePost, deletePost, published, postExcerpt, campaignFromPost, lastActive,
  };
}

module.exports = { createComms, slugify, SEGMENTS, KINDS };
