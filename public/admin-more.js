/* Admin: Verlauf je Account/Spiel, Mail an einzelne Nutzer, Rundmails (Newsletter/Service) und Blog.
   Nutzt die Helfer aus admin.html (api, post, h, when, day, pill, ACTIONS, auditRow, loaders, UI). */
"use strict";
(function () {
  const dlgClose = (d) => d.addEventListener("click", (e) => { if (e.target === d || e.target.closest("[data-close]")) d.close(); });
  const frame = (iframe, html) => { iframe.hidden = false; iframe.srcdoc = html; };

  // ---------- Verlauf ----------
  const hd = $("#historyDlg"); dlgClose(hd);
  window.openHistory = async (kind, id) => {
    try {
      const d = await api(`/api/admin/${kind === "user" ? "users" : "games"}/${encodeURIComponent(id)}/history`);
      const body = [];
      if (kind === "user") {
        const u = d.user;
        $("#histTitle").textContent = u.email;
        $("#histMeta").replaceChildren(`${u.plan === "pro" ? "Pro" : "Free"}${u.paid ? ` (paid ${u.paid.interval}, ${u.paid.status}${u.paid.ends ? ", ends " + day(u.paid.ends) : ""})` : ""} · since ${day(u.createdAt)} · last sign-in ${when(u.lastLoginAt)} · newsletter ${u.newsletter ? "on" : "off"}${u.blocked ? " · BLOCKED" : ""} `,
          h("button", { class: "btn small", type: "button", onclick: () => { hd.close(); window.openMail(u); } }, "Email"));
        body.push(h("h3", {}, `Games (${d.games.length})`), d.games.length ? h("table", {}, h("tbody", {}, ...d.games.map(g => h("tr", {},
          h("td", {}, h("button", { class: "linkish", onclick: () => window.openHistory("game", g.id) }, g.title)), h("td", {}, pill(g.status)), h("td", { class: "small" }, "created " + day(g.createdAt)), h("td", { class: "small" }, "updated " + day(g.updatedAt)))))) : h("p", { class: "muted" }, "None."));
        body.push(h("h3", {}, `Emails (${d.mails.length})`), d.mails.length ? h("table", {}, h("tbody", {}, ...d.mails.map(m => h("tr", {},
          h("td", { class: "small" }, when(m.at)), h("td", {}, m.subject), h("td", { class: "small" }, m.kind), h("td", { class: "small" }, m.status))))) : h("p", { class: "muted" }, "None."));
      } else {
        const g = d.game;
        $("#histTitle").textContent = g.title;
        $("#histMeta").replaceChildren(`${g.id} · `, pill(g.status), g.ownerId ? h("span", {}, " · owner ", h("button", { class: "linkish", onclick: () => window.openHistory("user", g.ownerId) }, g.ownerEmail)) : "",
          g.url ? h("span", {}, " · ", h("a", { href: g.url, target: "_blank", rel: "noopener" }, "open")) : "");
      }
      body.push(h("h3", {}, `Audit log (${d.audit.length})`), d.audit.length ? h("table", {}, h("tbody", {}, ...d.audit.map(auditRow))) : h("p", { class: "muted" }, "No entries."));
      $("#histBody").replaceChildren(...body);
      if (!hd.open) hd.showModal();
    } catch (e) { UI.fail(null, e.message); }
  };

  // ---------- Mail an eine Person ----------
  const md = $("#mailDlg"); dlgClose(md);
  let mailUser = null;
  window.openMail = (u) => {
    mailUser = u; $("#mailTo").textContent = u.email; $("#dmSubject").value = ""; $("#dmBody").value = ""; $("#dmPrev").hidden = true;
    md.showModal(); $("#dmSubject").focus();
  };
  $("#dmPreview").addEventListener("click", async () => {
    const d = await post("/api/admin/mail/preview", { kind: "direct", subject: $("#dmSubject").value, body: $("#dmBody").value });
    frame($("#dmPrev"), d.html);
  });
  $("#dmSend").addEventListener("click", async (e) => {
    const b = e.currentTarget;
    try {
      UI.busy(b, true);
      const d = await post(`/api/admin/users/${mailUser.id}/mail`, { subject: $("#dmSubject").value, body: $("#dmBody").value });
      UI.busy(b, false); md.close();
      UI.toast(d.mail.status === "logged" ? `Email to ${mailUser.email} logged (no mail service set up locally)` : `Email sent to ${mailUser.email}`);
    } catch (err) { UI.busy(b, false); UI.fail(b, err.message); }
  });

  // ---------- Rundmails ----------
  let camp = null, meta = null;
  const sel = (el, obj, val) => { el.replaceChildren(...Object.entries(obj).map(([k, v]) => h("option", { value: k }, v))); if (val) el.value = val; };
  function countLine() {
    if (!meta) return;
    const n = meta.audience[$("#campKind").value][$("#campSeg").value];
    $("#campCount").textContent = `${n} recipient${n === 1 ? "" : "s"}` + ($("#campKind").value === "newsletter" ? " (only accounts that said yes to updates)" : " (every active account, only for important service messages)");
  }
  function fill(c) {
    camp = c;
    $("#campTitle").textContent = c ? (c.status === "draft" ? "Edit draft" : "Sent mail") : "New mail";
    $("#campKind").value = c ? c.kind : "newsletter"; $("#campSeg").value = c ? c.segment : "all";
    $("#campSubject").value = c ? c.subject : ""; $("#campBody").value = c ? c.body : "";
    const locked = !!(c && c.status !== "draft");
    for (const el of ["#campKind", "#campSeg", "#campSubject", "#campBody", "#campSave", "#campTest", "#campSend"]) $(el).disabled = locked;
    countLine(); preview();
  }
  let pt;
  async function preview() {
    clearTimeout(pt);
    pt = setTimeout(async () => {
      const d = await post("/api/admin/mail/preview", { kind: $("#campKind").value, subject: $("#campSubject").value, body: $("#campBody").value }).catch(() => null);
      if (d) $("#campPreview").srcdoc = d.html;
    }, 250);
  }
  const form = () => ({ kind: $("#campKind").value, segment: $("#campSeg").value, subject: $("#campSubject").value, body: $("#campBody").value });
  async function saveDraft() {
    const d = camp ? await post(`/api/admin/campaigns/${camp.id}`, form(), "PUT") : await post("/api/admin/campaigns", form());
    camp = d.campaign; return camp;
  }
  const STATUS_TEXT = { draft: "Draft", sending: "Sending …", sent: "Sent", failed: "Failed" };
  async function loadMail() {
    meta = await api("/api/admin/campaigns");
    if (!$("#campKind").options.length) { sel($("#campKind"), meta.kinds); sel($("#campSeg"), meta.segments); fill(null); }
    countLine();
    $("#senderInfo").textContent = meta.sender === "resend" ? "Mails go out through Resend." : "No mail service set up (RESEND_API_KEY): mails are only written to the server log.";
    $("#campaigns").replaceChildren(...(meta.campaigns.length ? meta.campaigns.map(c => h("tr", { "data-camp": c.id },
      h("td", { class: "small" }, when(c.createdAt)), h("td", { class: "small" }, c.kind === "newsletter" ? "Newsletter" : "Service notice"),
      h("td", {}, h("strong", {}, c.subject || "(no subject)")),
      h("td", { class: "small" }, meta.segments[c.segment], c.recipients ? ` · ${c.recipients}` : "", c.failed ? ` · ${c.failed} failed` : ""),
      h("td", {}, pill(c.status === "sent" ? "resolved" : c.status === "failed" ? "blocked" : "open", STATUS_TEXT[c.status]), c.sentAt ? h("div", { class: "muted small" }, when(c.sentAt)) : null),
      h("td", {}, h("button", { class: "btn small", onclick: () => { fill(c); scrollTo({ top: 0, behavior: "smooth" }); } }, c.status === "draft" ? "Edit" : "View"),
        c.status === "draft" ? h("button", { class: "btn small ghost", onclick: async () => {
          if (!await UI.confirm(`Delete the draft “${c.subject || "(no subject)"}”?`, { ok: "Delete draft", danger: true })) return;
          act(async () => { await api(`/api/admin/campaigns/${c.id}`, { method: "DELETE" }); if (camp && camp.id === c.id) fill(null); }, "Draft deleted");
        } }, "Delete") : null),
    )) : [h("tr", {}, h("td", { colspan: 6, class: "muted" }, "No mails yet."))]));
    const { mails } = await api("/api/admin/mails" + ($("#mailKind").value ? "?kind=" + $("#mailKind").value : ""));
    $("#mails").replaceChildren(...(mails.length ? mails.map(m => h("tr", {},
      h("td", { class: "small" }, when(m.at)), h("td", { class: "small" }, m.userId ? h("button", { class: "linkish", onclick: () => window.openHistory("user", m.userId) }, m.to) : m.to),
      h("td", { class: "small" }, m.kind), h("td", {}, m.subject), h("td", { class: "small" }, m.by || ""), h("td", { class: "small" }, m.status))) : [h("tr", {}, h("td", { colspan: 6, class: "muted" }, "No mails yet."))]));
  }
  for (const id of ["#campKind", "#campSeg"]) $(id).addEventListener("change", () => { countLine(); preview(); });
  for (const id of ["#campSubject", "#campBody"]) $(id).addEventListener("input", preview);
  $("#mailKind").addEventListener("change", loadMail);
  $("#campNew").addEventListener("click", () => fill(null));
  $("#campSave").addEventListener("click", (e) => { const b = e.currentTarget; act(async () => { await saveDraft(); UI.done(b); fill(camp); }, "Draft saved"); });
  $("#campTest").addEventListener("click", async (e) => {
    const b = e.currentTarget;
    try { await saveDraft(); const d = await post(`/api/admin/campaigns/${camp.id}/test`, {}); UI.toast(d.status === "logged" ? `Test logged for ${d.to} (no mail service locally)` : `Test sent to ${d.to}`); loadMail(); }
    catch (err) { UI.fail(b, err.message); }
  });
  $("#campSend").addEventListener("click", async (e) => {
    const b = e.currentTarget;
    try {
      const n = meta.audience[$("#campKind").value][$("#campSeg").value];
      if (!await UI.confirm(`Send “${$("#campSubject").value}” to ${n} ${n === 1 ? "person" : "people"} now? This can't be undone.`, { ok: `Send to ${n}` })) return;
      await saveDraft();
      await post(`/api/admin/campaigns/${camp.id}/send`, {});
      UI.toast(`Sending to ${n} ${n === 1 ? "person" : "people"}`);
      fill(null); setTimeout(loadMail, 600); loadMail();
    } catch (err) { UI.fail(b, err.message); }
  });

  // ---------- Blog ----------
  let post_ = null;
  async function loadBlog() {
    const { posts } = await api("/api/admin/posts");
    $("#posts").replaceChildren(...(posts.length ? posts.map(p => h("tr", { "data-post": p.slug },
      h("td", {}, h("strong", {}, p.title), h("div", { class: "muted small mono" }, "/blog/" + p.slug)),
      h("td", {}, p.status === "published" ? pill("active", "Published") : pill("open", "Draft")),
      h("td", { class: "small" }, p.publishedAt ? day(p.publishedAt) : "–"), h("td", { class: "small" }, when(p.updatedAt)),
      h("td", {}, h("button", { class: "btn small act-edit", onclick: () => edit(p) }, "Edit"),
        p.status === "published" ? h("a", { class: "btn small", href: "/blog/" + p.slug, target: "_blank" }, "View") : null,
        h("button", { class: "btn small ghost", onclick: async () => {
          if (!await UI.confirm(`Delete “${p.title}” for good?`, { ok: "Delete post", danger: true })) return;
          act(async () => { await api(`/api/admin/posts/${p.id}`, { method: "DELETE" }); if (post_ && post_.id === p.id) $("#postEditor").hidden = true; }, "Post deleted");
        } }, "Delete")),
    )) : [h("tr", {}, h("td", { colspan: 5, class: "muted" }, "No posts yet. Write the first one."))]));
  }
  function edit(p) {
    post_ = p || null;
    $("#postEditor").hidden = false;
    $("#postTitleH").textContent = p ? (p.status === "published" ? "Edit published post" : "Edit draft") : "New post";
    $("#postTitle").value = p ? p.title : ""; $("#postSlug").value = p ? p.slug : ""; $("#postExcerpt").value = p ? p.excerpt || "" : "";
    $("#postCover").value = p ? p.cover || "" : ""; $("#postBody").value = p ? p.body : "";
    $("#postSlugHint").textContent = p ? p.slug : "…";
    $("#postPublish").textContent = p && p.status === "published" ? "Update" : "Publish";
    $("#postToMail").hidden = !(p && p.status === "published");
    postPreview(); $("#postTitle").focus();
  }
  let ppt;
  function postPreview() {
    clearTimeout(ppt);
    ppt = setTimeout(async () => {
      const d = await post("/api/admin/markdown", { body: $("#postBody").value }).catch(() => null);
      if (d) $("#postPreview").innerHTML = `<h1 style="font:800 32px/1.1 var(--display);margin:0 0 12px">${$("#postTitle").value.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]))}</h1>` + d.html;
    }, 250);
  }
  for (const id of ["#postBody", "#postTitle"]) $(id).addEventListener("input", postPreview);
  const postForm = (status) => ({ title: $("#postTitle").value, slug: $("#postSlug").value || undefined, excerpt: $("#postExcerpt").value, cover: $("#postCover").value, body: $("#postBody").value, ...(status ? { status } : {}) });
  async function savePost(status) {
    const d = post_ ? await post(`/api/admin/posts/${post_.id}`, postForm(status), "PUT") : await post("/api/admin/posts", postForm(status));
    edit(d.post); loadBlog(); return d.post;
  }
  $("#postNew").addEventListener("click", () => edit(null));
  $("#postClose").addEventListener("click", () => { $("#postEditor").hidden = true; post_ = null; });
  $("#postSave").addEventListener("click", async (e) => { const b = e.currentTarget; try { await savePost(post_ && post_.status === "published" ? undefined : "draft"); UI.done(b); UI.toast("Post saved"); } catch (err) { UI.fail(b, err.message); } });
  $("#postPublish").addEventListener("click", async (e) => {
    const b = e.currentTarget;
    try { const p = await savePost("published"); UI.toast(`“${p.title}” is live on /blog/${p.slug}`); } catch (err) { UI.fail(b, err.message); }
  });
  $("#postToMail").addEventListener("click", async (e) => {
    const b = e.currentTarget;
    try {
      const d = await post(`/api/admin/posts/${post_.id}/newsletter`, {});
      await loadMail(); fill(d.campaign);
      document.querySelector('#tabs button[data-tab="mail"]').click();
      UI.toast("Newsletter draft created from the post");
    } catch (err) { UI.fail(b, err.message); }
  });

  // ---------- Game Jams und Ankündigungsleiste ----------
  let jam_ = null;
  const PHASE = { open: ["active", "Open"], upcoming: ["open", "Upcoming"], ended: ["closed", "Ended"] };
  const localInput = (t) => { if (!t) return ""; const d = new Date(t); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
  async function loadJams() {
    const d = await api("/api/admin/jams");
    const a = d.announcement || {};
    if (!$("#annText").closest(".form").contains(document.activeElement)) {
      $("#annOn").checked = !!a.on; $("#annText").value = a.text || ""; $("#annLink").value = a.link || ""; $("#annLinkText").value = a.linkText || "";
    }
    $("#annNow").textContent = (d.banner ? `Bar shows: “${d.banner.text}”.` : "The bar is off.") + (d.current ? ` Menu highlights the jam “${d.current.title}”.` : " No jam in the menu right now.");
    $("#jamRows").replaceChildren(...(d.jams.length ? d.jams.map(j => h("tr", { "data-jam": j.slug },
      h("td", {}, h("strong", {}, j.title), h("div", { class: "muted small mono" }, "/jams/" + j.slug)),
      h("td", { class: "mono" }, j.tag),
      h("td", { class: "small" }, when(j.startsAt), " – ", when(j.endsAt)),
      h("td", {}, j.status === "published" ? pill(PHASE[j.phase][0], PHASE[j.phase][1]) : pill("open", "Draft")),
      h("td", {}, String(j.entries), j.joined > j.entries ? h("span", { class: "muted small", title: "Joined but hidden right now (private, offline or blocked)" }, ` (+${j.joined - j.entries})`) : null),
      h("td", {}, h("button", { class: "btn small act-edit", onclick: () => editJam(j) }, "Edit"),
        j.status === "published" ? h("a", { class: "btn small", href: "/jams/" + j.slug, target: "_blank" }, "View") : null,
        h("button", { class: "btn small ghost", onclick: async () => {
          if (!await UI.confirm(`Delete the jam “${j.title}”? Games keep their tag, but the jam page is gone.`, { ok: "Delete jam", danger: true })) return;
          act(async () => { await api(`/api/admin/jams/${j.id}`, { method: "DELETE" }); if (jam_ && jam_.id === j.id) $("#jamEditor").hidden = true; }, "Jam deleted");
        } }, "Delete")),
    )) : [h("tr", {}, h("td", { colspan: 6, class: "muted" }, "No jams yet. Create the first one."))]));
  }
  function editJam(j) {
    jam_ = j || null;
    $("#jamEditor").hidden = false;
    $("#jamTitleH").textContent = j ? (j.status === "published" ? "Edit published jam" : "Edit draft jam") : "New jam";
    $("#jamTitle").value = j ? j.title : ""; $("#jamTag").value = j ? j.tag : ""; $("#jamSlug").value = j ? j.slug : "";
    $("#jamSlugHint").textContent = j ? j.slug : "…";
    $("#jamStart").value = localInput(j && j.startsAt); $("#jamEnd").value = localInput(j && j.endsAt);
    $("#jamSummary").value = j ? j.summary || "" : ""; $("#jamBody").value = j ? j.body || "" : ""; $("#jamBanner").checked = j ? j.banner !== false : true;
    const pub = !!(j && j.status === "published");
    $("#jamPublish").textContent = pub ? "Update" : "Publish"; $("#jamUnpublish").hidden = !pub; $("#jamPost").hidden = !j;
    $("#jamView").hidden = !pub; if (pub) $("#jamView").href = "/jams/" + j.slug;
    $("#jamTitle").focus();
  }
  const jamForm = (status) => ({ title: $("#jamTitle").value, tag: $("#jamTag").value, slug: $("#jamSlug").value || undefined,
    startsAt: $("#jamStart").value ? new Date($("#jamStart").value).getTime() : null, endsAt: $("#jamEnd").value ? new Date($("#jamEnd").value).getTime() : null,
    summary: $("#jamSummary").value, body: $("#jamBody").value, banner: $("#jamBanner").checked, ...(status ? { status } : {}) });
  async function saveJam(status) {
    const d = jam_ ? await post(`/api/admin/jams/${jam_.id}`, jamForm(status), "PUT") : await post("/api/admin/jams", jamForm(status));
    editJam(d.jam); loadJams(); return d.jam;
  }
  $("#jamNew").addEventListener("click", () => editJam(null));
  $("#jamClose").addEventListener("click", () => { $("#jamEditor").hidden = true; jam_ = null; });
  $("#jamSave").addEventListener("click", async (e) => { const b = e.currentTarget; try { await saveJam(); UI.done(b); UI.toast("Jam saved"); } catch (err) { UI.fail(b, err.message); } });
  $("#jamPublish").addEventListener("click", async (e) => { const b = e.currentTarget; try { const j = await saveJam("published"); UI.toast(`“${j.title}” is live on /jams/${j.slug}`); } catch (err) { UI.fail(b, err.message); } });
  $("#jamUnpublish").addEventListener("click", async (e) => { const b = e.currentTarget; try { await saveJam("draft"); UI.toast("Jam is a draft again. Its page is offline."); } catch (err) { UI.fail(b, err.message); } });
  $("#jamPost").addEventListener("click", async (e) => {
    const b = e.currentTarget;
    try {
      await saveJam();
      const d = await post(`/api/admin/jams/${jam_.id}/post`, {});
      document.querySelector('#tabs button[data-tab="blog"]').click();
      edit(d.post);
      UI.toast("Blog draft created. Check it and publish.");
    } catch (err) { UI.fail(b, err.message); }
  });
  $("#annSave").addEventListener("click", async (e) => {
    const b = e.currentTarget;
    try {
      const d = await post("/api/admin/announcement", { on: $("#annOn").checked, text: $("#annText").value, link: $("#annLink").value, linkText: $("#annLinkText").value }, "PUT");
      UI.done(b); UI.toast(d.announcement.on ? "Announcement is live" : "Announcement saved (off)"); loadJams();
    } catch (err) { UI.fail(b, err.message); }
  });

  loaders.mail = loadMail;
  loaders.blog = loadBlog;
  loaders.jams = loadJams;
})();
