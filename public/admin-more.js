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
        $("#histMeta").replaceChildren(`${u.plan === "pro" ? "Pro" : UI.beta ? "Beta tester" : "Free"}${u.paid ? ` (paid ${u.paid.interval}, ${u.paid.status}${u.paid.ends ? ", ends " + day(u.paid.ends) : ""})` : ""} · since ${day(u.createdAt)} · last sign-in ${when(u.lastLoginAt)} · newsletter ${u.newsletter ? "on" : "off"}${u.blocked ? " · BLOCKED" : ""} `,
          h("button", { class: "btn small", type: "button", onclick: () => { hd.close(); window.openMail(u); } }, "Email"), " ",
          // Pro schenken: in der Beta nur hier (nicht in der Kontoliste), Abrechnung gibt es noch nicht
          h("button", { class: "btn small ghost act-plan", type: "button", title: "Set the plan by hand (no billing yet)", onclick: async () => {
            try { await post(`/api/admin/users/${u.id}`, { action: "plan", plan: u.plan === "pro" ? "free" : "pro" }); UI.toast(`${u.email} is now on ${u.plan === "pro" ? (BETA ? "Beta tester" : "Free") : "Pro"}`); window.openHistory("user", u.id); }
            catch (e) { UI.fail(null, e.message); }
          } }, u.plan === "pro" ? "Make Free" : "Make Pro"), " ",
          // Offizieller Account (Admin > Official): genau einer, bekommt Plattform-Namen, Maskottchen und Abzeichen
          u.test ? null : h("button", { class: "btn small ghost act-official", type: "button", title: "The account that carries the platform name, the mascot and the Official badge", onclick: async () => {
            if (!u.official && !await UI.confirm(`Make ${u.email} the official account? Its username becomes the platform name, its picture the mascot, and it gets the Official badge everywhere.`, { ok: "Make official" })) return;
            try { await post(`/api/admin/users/${u.id}`, { action: "official", on: !u.official }); UI.toast(u.official ? "No longer the official account" : `${u.email} is now the official account`); window.openHistory("user", u.id); }
            catch (e) { UI.fail(null, e.message); }
          } }, u.official ? "Remove official" : "Make official"));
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
  let mailUser = null, mailFeedback = null;
  // opts.feedback: Antwort auf ein Feedback (Admin > Feedback); geht über /api/admin/feedback/<id> und markiert es als erledigt
  window.openMail = (u, opts = {}) => {
    mailUser = u; mailFeedback = opts.feedback || null;
    $("#mailTo").textContent = u.email; $("#dmSubject").value = opts.subject || ""; $("#dmBody").value = opts.body || ""; $("#dmPrev").hidden = true;
    md.showModal(); (opts.body ? $("#dmBody") : $("#dmSubject")).focus();
    if (opts.body) $("#dmBody").setSelectionRange(0, 0);
  };
  $("#dmPreview").addEventListener("click", async () => {
    const d = await post("/api/admin/mail/preview", { kind: "direct", subject: $("#dmSubject").value, body: $("#dmBody").value });
    frame($("#dmPrev"), d.html);
  });
  $("#dmSend").addEventListener("click", async (e) => {
    const b = e.currentTarget;
    try {
      UI.busy(b, true);
      const msg = { subject: $("#dmSubject").value, body: $("#dmBody").value };
      const d = mailFeedback ? await post(`/api/admin/feedback/${mailFeedback}`, { action: "reply", ...msg }) : await post(`/api/admin/users/${mailUser.id}/mail`, msg);
      UI.busy(b, false); md.close();
      if (mailFeedback && window.reloadFeedback) window.reloadFeedback();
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
  // Editor mit Tags, Cover-Upload, Bildern im Text, Import einer .md-Datei (mit Bildern) und SEO-Hinweisen
  let post_ = null, allTags = [];
  const escH = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  async function loadBlog() {
    const { posts } = await api("/api/admin/posts");
    allTags = [...new Set(posts.flatMap(p => p.tags || []))].sort();
    $("#postTagList").replaceChildren(...allTags.map(t => h("option", { value: t })));
    $("#posts").replaceChildren(...(posts.length ? posts.map(p => h("tr", { "data-post": p.slug },
      h("td", {}, h("strong", {}, p.title), h("div", { class: "muted small mono" }, "/blog/" + p.slug + ((p.tags || []).length ? "  ·  #" + p.tags.join(" #") : ""))),
      h("td", {}, p.status === "published" ? pill("active", "Published") : pill("open", "Draft")),
      h("td", { class: "small" }, p.publishedAt ? day(p.publishedAt) : "–"), h("td", { class: "small" }, when(p.updatedAt)),
      h("td", {}, h("button", { class: "btn small act-edit", onclick: () => edit(p) }, "Edit"),
        p.status === "published" ? h("a", { class: "btn small", href: "/blog/" + p.slug, target: "_blank" }, "View") : null,
        h("button", { class: "btn small ghost", onclick: async () => {
          if (!await UI.confirm(`Delete “${p.title}” for good?`, { ok: "Delete post", danger: true })) return;
          act(async () => { await api(`/api/admin/posts/${p.id}`, { method: "DELETE" }); if (post_ && post_.id === p.id) $("#postEditor").hidden = true; }, "Post deleted");
        } }, "Delete")),
    )) : [h("tr", {}, h("td", { colspan: 5, class: "muted" }, "No posts yet. Write the first one or import a .md file."))]));
  }
  function fillFields(f, onlyEmpty = false) {
    const set = (id, v) => { if (v === undefined || v === null) return; if (onlyEmpty && $(id).value.trim() && id !== "#postBody") return; $(id).value = Array.isArray(v) ? v.join(", ") : v; };
    set("#postTitle", f.title); set("#postSlug", f.slug); set("#postExcerpt", f.excerpt); set("#postTags", f.tags);
    set("#postCover", f.cover); set("#postCoverAlt", f.coverAlt); set("#postSeoTitle", f.seoTitle); set("#postBody", f.body);
  }
  function edit(p) {
    post_ = p || null;
    $("#postEditor").hidden = false;
    $("#postTitleH").textContent = p ? (p.status === "published" ? "Edit published post" : "Edit draft") : "New post";
    for (const id of ["#postTitle", "#postSlug", "#postExcerpt", "#postTags", "#postCover", "#postCoverAlt", "#postSeoTitle", "#postBody"]) $(id).value = "";
    if (p) fillFields(p);
    $("#postSlugHint").textContent = p ? p.slug : "…";
    $("#postPublish").textContent = p && p.status === "published" ? "Update" : "Publish";
    $("#postToMail").hidden = !(p && p.status === "published");
    postPreview(); $("#postTitle").focus();
  }
  // Bild hochladen -> Adresse unter /blog-media/
  async function uploadImage(file) {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error(`${file.name}: use a PNG, JPEG or WebP picture.`);
    const d = await api("/api/admin/blog/media", { method: "POST", headers: { "content-type": file.type }, body: file });
    return d.url;
  }
  const altFromName = (name) => name.replace(/\.[a-z0-9]+$/i, "").replace(/[-_]+/g, " ").trim();
  function insertAtCursor(ta, text) {
    const a = ta.selectionStart ?? ta.value.length, b = ta.selectionEnd ?? a;
    const before = ta.value.slice(0, a), after = ta.value.slice(b);
    const pre = before && !before.endsWith("\n\n") ? (before.endsWith("\n") ? "\n" : "\n\n") : "";
    ta.value = before + pre + text + "\n\n" + after.replace(/^\n+/, "");
    ta.selectionStart = ta.selectionEnd = (before + pre + text).length + 2;
    postPreview();
  }
  $("#postCoverFile").addEventListener("change", async (e) => {
    const f = e.target.files[0]; e.target.value = "";
    if (!f) return;
    try { $("#postCover").value = await uploadImage(f); if (!$("#postCoverAlt").value) $("#postCoverAlt").value = altFromName(f.name); postPreview(); UI.toast("Cover picture uploaded"); } catch (err) { UI.fail(null, err.message); }
  });
  $("#postCoverRemove").addEventListener("click", () => { $("#postCover").value = ""; postPreview(); });
  $("#postImageFile").addEventListener("change", async (e) => {
    const files = [...e.target.files]; e.target.value = "";
    try { for (const f of files) insertAtCursor($("#postBody"), `![${altFromName(f.name)}](${await uploadImage(f)})`); if (files.length) UI.toast(files.length === 1 ? "Picture inserted" : `${files.length} pictures inserted`); } catch (err) { UI.fail(null, err.message); }
  });
  // .md-Datei (und ihre Bilder) einlesen: Bilder hochladen, Verweise im Text auf die neuen Adressen umstellen, Felder füllen
  $("#postImport").addEventListener("change", async (e) => {
    const files = [...e.target.files]; e.target.value = "";
    const md = files.find(f => /\.(md|markdown|txt)$/i.test(f.name) || /markdown|text\/plain/.test(f.type));
    const pics = files.filter(f => f !== md);
    try {
      const urls = {};
      for (const f of pics) urls[f.name.toLowerCase()] = await uploadImage(f);
      const swap = (ref) => { const base = String(ref || "").split(/[?#]/)[0].split("/").pop().toLowerCase(); return urls[base] || ref; };
      let f = {};
      if (md) f = (await post("/api/admin/posts/import", { markdown: await md.text() })).fields;
      if (f.body) f.body = f.body.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, ref) => `![${alt}](${swap(ref)})`);
      if (f.cover) f.cover = swap(f.cover);
      const used = new Set(Object.values(urls).filter(u => (f.body || "").includes(u)));
      const unused = pics.filter(p => !used.has(urls[p.name.toLowerCase()]));
      if (!f.cover && unused.length) { const c = unused.find(p => /cover|title|hero/i.test(p.name)) || unused[0]; f.cover = urls[c.name.toLowerCase()]; if (!f.coverAlt) f.coverAlt = altFromName(c.name); }
      if (md) { edit(null); fillFields(f); }
      else { if (!post_ && $("#postEditor").hidden) edit(null); fillFields(f, true); for (const p of unused) if (urls[p.name.toLowerCase()] !== f.cover) insertAtCursor($("#postBody"), `![${altFromName(p.name)}](${urls[p.name.toLowerCase()]})`); }
      postPreview();
      UI.toast(md ? `Imported “${f.title || md.name}”${pics.length ? ` with ${pics.length} picture${pics.length === 1 ? "" : "s"}` : ""}. Check it and save.` : "Pictures uploaded");
    } catch (err) { UI.fail(null, err.message); }
  });
  // SEO-Hinweise (nur Hinweise, speichern geht immer)
  function seoCheck() {
    const title = $("#postTitle").value.trim(), seoTitle = $("#postSeoTitle").value.trim(), ex = $("#postExcerpt").value.trim(), body = $("#postBody").value;
    const tags = $("#postTags").value.split(",").map(s => s.trim()).filter(Boolean), cover = $("#postCover").value.trim(), alt = $("#postCoverAlt").value.trim();
    const shown = seoTitle || title, words = body.replace(/!\[[^\]]*\]\([^)]*\)/g, " ").split(/\s+/).filter(Boolean).length;
    const imgs = [...body.matchAll(/!\[([^\]]*)\]\(/g)], noAlt = imgs.filter(m => !m[1].trim()).length;
    const slug = $("#postSlug").value.trim() || (post_ && post_.slug) || "";
    const checks = [
      [shown.length >= 20 && shown.length <= 60, `Google title ${shown.length} characters` + (shown.length > 60 ? " (Google cuts it after about 60; set a shorter “Title for Google”)" : shown.length < 20 ? " (a bit short)" : "")],
      [ex.length >= 70 && ex.length <= 160, ex ? `Summary ${ex.length} characters` + (ex.length > 160 ? " (Google cuts it after about 160)" : ex.length < 70 ? " (a bit short)" : "") : "No summary yet: Google then uses the first lines of the text"],
      [!!cover, cover ? "Cover picture set" : "No cover picture: link previews stay plain"],
      [!cover || !!alt, cover && !alt ? "Describe the cover picture (alt text)" : "Cover picture described"],
      [tags.length > 0, tags.length ? `${tags.length} tag${tags.length === 1 ? "" : "s"}` : "No tags yet: tags group posts and get their own page"],
      [/^##\s/m.test(body), /^##\s/m.test(body) ? "Has sections (## headings)" : "Add a few ## headings, they help readers and Google"],
      [words >= 300, `${words} words` + (words < 300 ? " (short posts rank worse; 300+ is a good start)" : `, about ${Math.max(1, Math.round(words / 200))} min read`)],
      [noAlt === 0, noAlt ? `${noAlt} picture${noAlt === 1 ? "" : "s"} in the text without a description: ![describe it](…)` : (imgs.length ? "All pictures in the text are described" : "No pictures in the text")],
      [/\]\(\//.test(body.replace(/!\[[^\]]*\]\([^)]*\)/g, "")), /\]\(\//.test(body.replace(/!\[[^\]]*\]\([^)]*\)/g, "")) ? "Links to other pages on the site" : "Link to at least one page on the site (e.g. /make or another post)"],
      [slug.length <= 60 && !/\d{4}/.test(slug), slug ? `Address /blog/${slug}` : "Address is made from the title"],
    ];
    $("#postSeoChecks").replaceChildren(...checks.map(([ok, t]) => h("li", { class: ok ? "" : "warn" }, t)));
    const good = checks.filter(c => c[0]).length;
    $("#postSeoScore").textContent = `${good} of ${checks.length} look good`;
    $("#serpUrl").textContent = `${location.host} › blog › ${slug || "…"}`;
    $("#serpTitle").textContent = (shown || "Title") + " – " + (document.title.split(/[–-]/).pop().trim() || "Blog");
    const desc = ex || body.replace(/[#>*_`]|!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim();
    $("#serpDesc").textContent = desc.length > 160 ? desc.slice(0, 157).replace(/\s+\S*$/, "") + " …" : desc;
    $("#postTitleCount").textContent = title ? `${title.length}` : "";
    $("#postExcerptCount").textContent = ex ? `· ${ex.length}` : "";
    $("#postSeoTitleCount").textContent = seoTitle ? `· ${seoTitle.length}` : "";
    const c = $("#postCover").value.trim();
    $("#postCoverImg").hidden = !c; if (c) { $("#postCoverImg").src = c; $("#postCoverImg").alt = alt; }
    $("#postCoverRemove").hidden = !c;
  }
  let ppt;
  function postPreview() {
    seoCheck();
    clearTimeout(ppt);
    ppt = setTimeout(async () => {
      const d = await post("/api/admin/markdown", { body: $("#postBody").value }).catch(() => null);
      const tags = $("#postTags").value.split(",").map(s => s.trim()).filter(Boolean);
      const cover = $("#postCover").value.trim();
      if (d) $("#postPreview").innerHTML = `<h1 style="font:700 var(--h1)/1.1 var(--display);margin:0 0 12px">${escH($("#postTitle").value)}</h1>`
        + (tags.length ? `<p class="muted small">${tags.map(t => "#" + escH(t)).join(" ")}</p>` : "")
        + (cover ? `<img class="cover" src="${escH(cover)}" alt="${escH($("#postCoverAlt").value)}">` : "") + d.html;
    }, 250);
  }
  for (const id of ["#postBody", "#postTitle", "#postExcerpt", "#postTags", "#postCover", "#postCoverAlt", "#postSeoTitle", "#postSlug"]) $(id).addEventListener("input", postPreview);
  const postForm = (status) => ({ title: $("#postTitle").value, slug: $("#postSlug").value || undefined, excerpt: $("#postExcerpt").value, cover: $("#postCover").value, coverAlt: $("#postCoverAlt").value,
    seoTitle: $("#postSeoTitle").value, tags: $("#postTags").value, body: $("#postBody").value, ...(status ? { status } : {}) });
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
  // ---------- Ankündigungs-Banner ----------
  let ann_ = null;
  const ANN_PHASE = { live: ["active", "Live"], scheduled: ["open", "Scheduled"], ended: ["closed", "Ended"], off: ["closed", "Off"] };
  const ANN_STYLE = { news: "News", jam: "Colorful", warning: "Heads-up" };
  async function loadAnnouncements() {
    const d = await api("/api/admin/announcements");
    const n = d.live.length;
    $("#nAnnounce").hidden = !n; $("#nAnnounce").textContent = n;
    $("#annLiveNow").textContent = n ? `Visitors see “${d.live[0].text}”${n > 1 ? ` (and ${n - 1} more after closing it)` : ""}.` : "No banner is showing right now.";
    $("#annRows").replaceChildren(...(d.announcements.length ? d.announcements.map(a => h("tr", { "data-ann": a.id },
      h("td", {}, h("strong", {}, a.text), a.link ? h("div", { class: "muted small mono" }, `${a.linkText || "Learn more"} → ${a.link}`) : null),
      h("td", { class: "small" }, ANN_STYLE[a.style] || a.style),
      h("td", { class: "small" }, a.startsAt || a.endsAt ? [a.startsAt ? when(a.startsAt) : "now", " – ", a.endsAt ? when(a.endsAt) : "open end"].join("") : "Always"),
      h("td", {}, pill(...ANN_PHASE[a.phase])),
      h("td", {}, h("button", { class: "btn small act-edit", onclick: () => editAnn(a) }, "Edit"),
        h("button", { class: "btn small", onclick: () => act(async () => { await post(`/api/admin/announcements/${a.id}`, { on: !a.on }, "PUT"); await loadAnnouncements(); }, a.on ? "Banner turned off" : "Banner turned on") }, a.on ? "Turn off" : "Turn on"),
        h("button", { class: "btn small ghost", onclick: async () => {
          if (!await UI.confirm(`Delete the announcement “${a.text}”?`, { ok: "Delete announcement", danger: true })) return;
          act(async () => { await api(`/api/admin/announcements/${a.id}`, { method: "DELETE" }); if (ann_ && ann_.id === a.id) $("#annEditor").hidden = true; await loadAnnouncements(); }, "Announcement deleted");
        } }, "Delete")),
    )) : [h("tr", {}, h("td", { colspan: 5, class: "muted" }, "No announcements yet. Create the first one."))]));
  }
  function annPreview() {
    const style = $("#annStyle").value, text = $("#annText").value.trim() || "Your announcement text", link = $("#annLink").value.trim();
    $("#annPreview").replaceChildren(h("div", { class: "announce announce-" + style }, h("div", { class: "wrap row" },
      style === "jam" ? h("span", { class: "jam-dot", "aria-hidden": "true" }) : null,
      h("span", { class: "announce-text" }, text),
      link ? h("span", { class: "announce-link" }, ($("#annLinkText").value.trim() || "Learn more") + " →") : null,
      h("span", { class: "spacer" }), h("span", { class: "announce-close", "aria-hidden": "true", style: "display:grid;place-items:center" }, "✕"))));
  }
  function editAnn(a) {
    ann_ = a || null;
    $("#annEditor").hidden = false;
    $("#annTitleH").textContent = a ? "Edit announcement" : "New announcement";
    $("#annText").value = a ? a.text : ""; $("#annLink").value = a ? a.link : ""; $("#annLinkText").value = a ? a.linkText : "";
    $("#annStart").value = localInput(a && a.startsAt); $("#annEnd").value = localInput(a && a.endsAt);
    $("#annStyle").value = a ? a.style : "news"; $("#annOn").checked = a ? a.on : true;
    annPreview(); $("#annText").focus();
  }
  for (const id of ["#annText", "#annLink", "#annLinkText", "#annStyle"]) $(id).addEventListener("input", annPreview);
  $("#annNew").addEventListener("click", () => editAnn(null));
  $("#annClose").addEventListener("click", () => { $("#annEditor").hidden = true; ann_ = null; });
  $("#annSave").addEventListener("click", async (e) => {
    const b = e.currentTarget;
    const body = { text: $("#annText").value, link: $("#annLink").value, linkText: $("#annLinkText").value, style: $("#annStyle").value, on: $("#annOn").checked,
      startsAt: $("#annStart").value ? new Date($("#annStart").value).getTime() : null, endsAt: $("#annEnd").value ? new Date($("#annEnd").value).getTime() : null };
    try {
      const d = ann_ ? await post(`/api/admin/announcements/${ann_.id}`, body, "PUT") : await post("/api/admin/announcements", body);
      await loadAnnouncements();
      const a = (await api("/api/admin/announcements")).announcements.find(x => x.id === d.announcement.id) || d.announcement;
      editAnn(a); UI.done(b);
      UI.toast(a.phase === "live" ? "Banner is live" : a.phase === "scheduled" ? `Banner scheduled for ${when(a.startsAt)}` : a.phase === "ended" ? "Saved. The end time has passed, so it doesn't show." : "Saved (off)");
    } catch (err) { UI.fail(b, err.message); }
  });
  for (const g of document.querySelectorAll("[data-goto]")) g.addEventListener("click", () => document.querySelector(`#tabs button[data-tab="${g.dataset.goto}"]`).click());

  // ---------- Official: offizieller Account, Starter-Katalog, Systemupdates (lib/inbox.js) ----------
  async function loadOfficial() {
    const [d, { games }] = await Promise.all([api("/api/admin/official"), api("/api/admin/games")]);
    const o = d.official;
    $("#offCard").replaceChildren(...(o ? [
      h("div", { style: "display:flex;gap:14px;align-items:center;flex-wrap:wrap" },
        h("img", { class: "avatar", src: o.avatar || "/img/avatar-official.svg", alt: "", width: 56, height: 56 }),
        h("div", {}, h("div", {}, h("a", { href: "/u/" + o.handle, target: "_blank", style: "font-weight:600;font-size:18px" }, o.handle), " ", UI.officialBadge()),
          h("div", { class: "muted small" }, `${o.email} · ${o.games.length} games · ${o.followers} followers`)),
        h("span", { style: "flex:1" }),
        h("button", { class: "btn small", type: "button", onclick: () => window.openHistory("user", o.id) }, "Account details")),
      h("p", { class: "muted small", style: "margin:12px 0 0" }, "To sign in as this account, use its email address on the sign-in page. To hand the role to another account, use “Remove official” in Account details first."),
    ] : [h("h2", {}, "No official account yet"),
      h("p", { class: "muted small" }, `Create a normal account with an address the team controls (for example a separate mailbox), then open it under Accounts → History → “Make official”. Its username becomes ${d.siteName}.`)]));
    const movable = games.filter((g) => g.ownerAdmin && !g.ownerOfficial);
    const mine = o ? o.games : [];
    $("#offGames").replaceChildren(...[...mine.map((g) => h("tr", {}, h("td", {}, h("a", { href: g.page, target: "_blank" }, g.title)), h("td", {}, pill("active", "Official")), h("td", { class: "small" }, g.visibility), h("td", {}))),
      ...movable.map((g) => h("tr", {}, h("td", {}, g.title), h("td", { class: "small" }, g.ownerEmail), h("td", { class: "small" }, g.visibility),
        h("td", {}, o ? h("button", { class: "btn small act-to-official", type: "button", onclick: async () => {
          if (!await UI.confirm(`Move “${g.title}” to the official account? It keeps its link, likes and comments.`, { ok: "Move" })) return;
          act(async () => { await post(`/api/admin/games/${g.id}`, { action: "to-official" }); await loadOfficial(); }, "Moved to the official account");
        } }, "Move to official") : null)))]);
    if (!mine.length && !movable.length) $("#offGames").replaceChildren(h("tr", {}, h("td", { colspan: 4, class: "muted" }, "No games yet.")));
    $("#bcRows").replaceChildren(...(d.broadcasts.length ? d.broadcasts.map((b) => h("tr", {}, h("td", { class: "small" }, when(b.at)),
      h("td", {}, h("strong", {}, b.title), b.text ? h("div", { class: "small muted" }, b.text) : null, b.link ? h("div", { class: "small" }, b.link) : null),
      h("td", {}, h("button", { class: "btn small danger", type: "button", onclick: async () => {
        if (!await UI.confirm(`Delete “${b.title}”? It disappears from everyone's bell.`, { ok: "Delete", danger: true })) return;
        act(async () => { await api(`/api/admin/broadcasts/${b.id}`, { method: "DELETE" }); await loadOfficial(); }, "Update deleted");
      } }, "Delete")))) : [h("tr", {}, h("td", { colspan: 3, class: "muted" }, "Nothing sent yet."))]));
  }
  $("#bcSend").addEventListener("click", async (e) => {
    const body = { title: $("#bcTitle").value, text: $("#bcText").value, link: $("#bcLink").value };
    if (!body.title.trim()) return UI.fail(e.currentTarget, "Give the update a title.");
    if (!await UI.confirm(`Send “${body.title.trim()}” to everyone's bell?`, { ok: "Send to everyone" })) return;
    try { await UI.run(e.currentTarget, () => post("/api/admin/broadcasts", body), { done: "Sent" }); $("#bcTitle").value = $("#bcText").value = $("#bcLink").value = ""; UI.toast("Sent to everyone"); await loadOfficial(); } catch {}
  });

  loaders.mail = loadMail;
  loaders.blog = loadBlog;
  loaders.jams = loadJams;
  loaders.announcements = loadAnnouncements;
  loaders.official = loadOfficial;
})();
