// Small shared helpers for the platform pages (not loaded into games).
(function (global) {
  "use strict";
  // Deterministic pixel thumbnail for a game, until we have real screenshots.
  // Same id -> same picture. Muted colours so the grid stays calm.
  const PALETTES = [
    ["#2f4a3d", "#56a758", "#f4c84a"], ["#3a3f5c", "#9fb4ff", "#f0a99b"], ["#5a3a3a", "#f0a99b", "#f4e3b0"],
    ["#2e4b52", "#8fd3cf", "#f4c84a"], ["#4a4030", "#e7c66b", "#56a758"], ["#3d3352", "#c3a6f0", "#56a758"],
  ];
  function hash(s) { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
  function thumb(id, paletteIndex) {
    let h = hash(id);
    const rnd = () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return (h >>> 0) / 4294967296; };
    const [bg, a, b] = PALETTES[paletteIndex != null ? paletteIndex : hash(id + "p") % PALETTES.length];
    const W = 16, H = 10, cells = { [a]: [], [b]: [] };
    // mirrored pattern, like a little sprite field
    for (let y = 0; y < H; y++) for (let x = 0; x < W / 2; x++) {
      const r = rnd();
      const fill = r < .16 ? a : r < .22 ? b : null;
      if (fill) cells[fill].push(`M${x} ${y}h1v1h-1z`, `M${W - 1 - x} ${y}h1v1h-1z`);
    }
    // Ein Pfad pro Farbe, ohne crispEdges: gleich breite Pixel bei jeder Größe, keine Haarlinien (wie scripts/pixel-art.js)
    const paths = Object.entries(cells).filter(([, d]) => d.length).map(([c, d]) => `<path fill="${c}" d="${d.join("")}"/>`).join("");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice"><rect width="${W}" height="${H}" fill="${bg}"/>${paths}</svg>`;
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }
  function el(tag, props = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) { if (k === "class") e.className = v; else if (k in e) e[k] = v; else e.setAttribute(k, v); }
    e.append(...kids.filter((k) => k != null));
    return e;
  }
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  function ago(t) {
    const s = Math.round((Date.now() - t) / 1000);
    if (s < 60) return "just now"; if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`; return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  }
  // Game card used on the landing page and on Discover: links to the game's page (cover, description, likes, comments)
  const jamOf = (g, t) => (g.jams || []).find((j) => j.tag === t);
  function gameCard(g) {
    const live = g.live && g.live.players;
    return el("a", { class: "gcard", href: g.page || g.url },
      el("div", { class: "thumb" + (g.cover ? " shot" : "") }, el("img", { src: g.cover || thumb(g.id), alt: "", loading: "lazy" }), g.official ? officialBadge() : null),
      el("div", { class: "meta" },
        el("strong", { textContent: g.title }),
        (g.tags && g.tags.length) || g.type ? el("span", { class: "gtags" }, ...typeTag(g), ...(g.tags || []).slice(0, 3).map((t) => el("span", { class: "gtag" + (jamOf(g, t) ? " jam" : ""), title: jamOf(g, t) ? "Entry in the game jam “" + jamOf(g, t).title + "”" : undefined, textContent: t }))) : null,
        live ? el("span", { class: "pill live", textContent: `${live} playing` })
          : el("span", { class: "faint small", textContent: g.likes ? `♥ ${g.likes}` : plural(g.views || 0, "play", "plays") }),
      ),
    );
  }
  // Status-Ampel eines eigenen Spiels: grün online, gelb wird geprüft / lädt hoch, rot gesperrt oder Fehler
  // Spieltyp als automatischer Tag vor den eigenen Tags (Jason 2026-12-12); nicht bearbeitbar
  const typeTag = (g) => g.type ? [el("span", { class: "gtag auto", title: g.typeReason || "Set automatically from the game's code", textContent: g.type === "singleplayer" ? "Singleplayer" : "Multiplayer" })] : [];
  function lamp(g, override) {
    const st = override || g.status || "active";
    const [color, text, hint] = {
      active: ["green", "Online", "Players can open it."],
      uploading: ["yellow", "Uploading", "A new version is on its way."],
      review: ["yellow", g.statusBy === "reports" ? "In review" : "Checking", g.statusBy === "reports" ? "Offline after reports until our team has looked at it." : "Our check flagged something. A person looks at it soon."],
      blocked: ["red", "Removed", "Our team removed it. See why on the game's edit page."],
      error: ["red", "Error", "Something went wrong."],
    }[st] || ["red", "Offline", ""];
    return el("span", { class: "lamp " + color, title: hint, textContent: text });
  }
  // Official account (Admin > Official): clear badge with the platform name. Deliberately different from a later
  // "Verified" mark for creators: green rosette seal with a check and the word "Official" in small caps (no button look).
  const siteName = () => ((document.querySelector("nav.top .logo") || {}).textContent || "Hostjam").trim() || "Hostjam";
  function officialBadge() {
    const n = siteName();
    return el("span", { class: "official-badge", title: `Official ${n} account, run by the ${n} team`, "aria-label": `Official ${n} account` },
      el("span", { class: "ob-check", "aria-hidden": "true" }), "Official");
  }
  // Avatar for a username: the own profile picture if there is one (pic = URL from the API), else the pixel avatar.
  // Falls back to the pixel avatar if the picture can't be loaded (removed by the team, account blocked …).
  function avatar(handle, size = 32, pic = null) {
    const pixel = thumb("u:" + String(handle).toLowerCase());
    const img = el("img", { class: "avatar" + (pic ? " pic" : ""), src: pic || pixel, alt: "", width: size, height: size });
    if (pic) img.addEventListener("error", () => { img.classList.remove("pic"); img.src = pixel; }, { once: true });
    return img;
  }
  // ---------- Beta (lib/beta.js): Pro and visible limits are left out ----------
  // The server marks every page with <html data-beta="1">. Locks and PRO badges disappear (proLock gives null),
  // the stylesheet hides .beta-hide and .pro-badge. Instead there is one small teaser with "Notify me".
  const beta = document.documentElement.dataset.beta === "1";
  function teaser(already) {
    const btn = el("button", { type: "button", class: "btn small", id: "notifyMe", textContent: already ? "We'll let you know ✓" : "Notify me", disabled: !!already });
    btn.addEventListener("click", async () => {
      try {
        const r = await fetch("/api/pro-interest", { method: "POST", headers: { "x-requested-with": "app" } });
        if (!r.ok) throw new Error();
        btn.textContent = "We'll let you know ✓"; btn.disabled = true;
        toast("Thanks! We'll tell you when new creator features arrive.");
      } catch { fail(null, "That didn't work. Please try again."); }
    });
    return el("div", { class: "teaser", id: "teaser" }, el("span", { class: "spark", "aria-hidden": "true" }),
      el("span", { class: "txt" }, el("strong", { textContent: "More is coming." }), " We're building extra features for creators. Want to hear first?"), btn);
  }

  // ---------- Pro-only features: one look everywhere ----------
  // A greyed-out control with a lock and a PRO badge. Shown only to Free accounts, instead of the real control.
  // Click: pages that have the plan comparison listen for "ui:pro" (and cancel it); elsewhere it goes to pricing.
  function proLock(label, hint) {
    if (beta) return null; // Beta: no locks, the option just isn't there
    const b = el("button", { type: "button", class: "pro-lock", title: hint ? hint + " Available with Pro." : "Available with Pro." },
      el("span", { class: "lock", "aria-hidden": "true" }), el("span", { textContent: label }), el("span", { class: "pro-badge", textContent: "Pro" }));
    b.setAttribute("aria-label", `${label} (Pro only)`);
    b.addEventListener("click", () => { if (document.dispatchEvent(new CustomEvent("ui:pro", { cancelable: true, detail: { label } }))) location.href = "/#pricing"; });
    return b;
  }

  // The counterpart for Pro accounts: the same spot, tinted green with a PRO badge, so they see what Pro gives them
  function proMark(target) {
    if (beta) return target; // Beta: gifted Pro works without a badge
    target.classList.add("pro-on");
    target.append(el("span", { class: "pro-badge", title: "Included in your Pro plan", textContent: "Pro" }));
    return target;
  }

  // ---------- Feedback: every action answers visibly ----------
  // Toast bottom right. kind: "ok" (default), "err", "info". Optional action: { label, onClick }.
  function toast(text, kind = "ok", action) {
    let box = document.getElementById("toasts");
    if (!box) { box = el("div", { class: "toasts", id: "toasts", role: "status" }); box.setAttribute("aria-live", "polite"); document.body.append(box); }
    // Success toasts get the cheering mascot instead of a plain tick
    const ic = kind === "ok" ? el("img", { class: "ic face", src: "/img/mascot-cheer.svg", alt: "" }) : el("span", { class: "ic", textContent: kind === "err" ? "!" : "i" });
    const t = el("div", { class: "toast " + kind }, ic, el("span", { textContent: text }));
    if (action) t.append(el("button", { type: "button", textContent: action.label, onclick: () => { action.onClick(); close(); } }));
    const close = () => { t.classList.add("out"); setTimeout(() => t.remove(), 230); };
    box.append(t);
    while (box.children.length > 3) box.firstChild.remove();
    setTimeout(close, kind === "err" ? 5200 : 2800);
    return t;
  }
  // Button confirms the click: "Saved ✓" for a moment, then back to its label.
  function done(btn, text = "Saved") {
    if (!btn) return;
    if (btn._label == null) btn._label = btn.innerHTML;
    clearTimeout(btn._t);
    btn.classList.remove("is-busy", "is-err"); btn.classList.add("is-done"); btn.textContent = text + " ✓";
    btn._t = setTimeout(() => { btn.classList.remove("is-done"); btn.innerHTML = btn._label; btn._label = null; }, 1600);
  }
  function fail(btn, message) {
    toast(message || "That didn't work. Please try again.", "err");
    if (!btn) return;
    btn.classList.remove("is-busy", "is-done"); btn.classList.add("is-err"); btn.disabled = false;
    setTimeout(() => btn.classList.remove("is-err"), 900);
  }
  function busy(btn, on = true) { if (!btn) return; btn.classList.toggle("is-busy", on); btn.disabled = on; }
  // Run an action with a button: busy while it runs, then "Done ✓" + toast, or an error toast.
  async function run(btn, fn, { done: label = "Saved", toast: msg } = {}) {
    busy(btn, true);
    try { const r = await fn(); busy(btn, false); done(btn, label); if (msg) toast(msg); return r; }
    catch (e) { busy(btn, false); fail(btn, e && e.message); throw e; }
  }
  // Short green glow on an element (e.g. a field or row that was just saved)
  function flash(node) { if (!node) return; node.classList.remove("flash-ok"); void node.offsetWidth; node.classList.add("flash-ok"); }
  async function copy(text, btn, what = "Link") {
    try { await navigator.clipboard.writeText(text); done(btn, "Copied"); toast(`${what} copied`); return true; }
    catch { toast("Couldn't copy. Select the text and copy it yourself.", "err"); return false; }
  }

  // ---------- Talking to our API ----------
  // api(path, opts): fetch with the app header, JSON in and out. A string body is sent as JSON unless the caller sets a
  // content-type. Errors throw with the server's message and .status. Signed out (401) sends people to the sign-in page
  // and back here afterwards; public pages pass { signIn: false } and handle 401 themselves.
  async function api(path, opts = {}) {
    const { signIn = true, ...init } = opts;
    const headers = { "x-requested-with": "app", ...(typeof init.body === "string" ? { "content-type": "application/json" } : {}), ...(init.headers || {}) };
    const r = await fetch(path, { ...init, headers });
    if (r.status === 401 && signIn) {
      if (!document.documentElement.dataset.signingOut) location.href = loginUrl();
      throw Object.assign(new Error("Please sign in."), { status: 401 });
    }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(d.error || "That didn't work. Please try again."), { status: r.status });
    return d;
  }
  // Numbers and sizes the same way on every page
  const MB = 1024 * 1024;
  const size = (b) => b >= MB ? (b / MB).toFixed(b >= 100 * MB ? 0 : 1).replace(/\.0$/, "") + " MB" : Math.max(1, Math.round(b / 1024)) + " KB";
  const big = (b) => b >= 1024 * MB ? (b / 1024 / MB).toFixed(0) + " GB" : size(b);
  const num = (n) => Number(n || 0).toLocaleString("en-US");

  // ---------- Loading and error states for whole sections ----------
  // loading(): three pixel blocks + text while data comes. loadError(): what went wrong + "Try again".
  // load(node, fn): both together. fn fills the node; if it throws, the error card with retry appears.
  function loading(node, text = "Loading…") {
    if (!node) return;
    node.setAttribute("aria-busy", "true");
    node.replaceChildren(el("div", { class: "loading", role: "status" }, el("span", { class: "dots", "aria-hidden": "true" }, el("i"), el("i"), el("i")), el("span", { textContent: text })));
  }
  const offlineText = "You're offline. Check your internet connection and try again.";
  function errorText(e) {
    if (!navigator.onLine) return offlineText;
    if (e && e.status >= 500) return e.status === 503 ? "We're doing some maintenance. Please try again in a few minutes." : "Something went wrong on our side. Please try again in a moment.";
    if (!e || e.name === "TypeError" || !e.message) return "We couldn't reach the server. Please try again.";
    return e.message;
  }
  function loadError(node, { title = "Couldn't load this", error, text, retry } = {}) {
    if (!node) return;
    node.removeAttribute("aria-busy");
    const card = el("div", { class: "card empty-state load-error", role: "alert" },
      el("img", { src: "/img/mascot-sad.svg", alt: "" }), el("h2", { textContent: title }), el("p", { textContent: text || errorText(error) }));
    if (retry) card.append(el("button", { type: "button", class: "btn primary", textContent: "Try again", onclick: retry }));
    node.replaceChildren(card);
  }
  async function load(node, fn, opts = {}) {
    loading(node, opts.loadingText);
    try { const r = await fn(); if (node) node.removeAttribute("aria-busy"); return r; }
    catch (e) { loadError(node, { ...opts, error: e, retry: () => load(node, fn, opts) }); }
  }
  // Lost the connection: say so once, and again when it's back
  addEventListener("offline", () => toast(offlineText, "err"));
  addEventListener("online", () => toast("You're back online."));

  // Came here from a game ("Hosted with" or "Make your own")? Remember it for this tab, counted once at sign-up (lib/metrics.js)
  try { const ref = new URLSearchParams(location.search).get("ref"); if (ref && /^[a-z0-9-]{3,40}$/.test(ref)) sessionStorage.setItem("ref", ref); } catch {}

  // Dialogs in our own look instead of the browser's confirm()/prompt()
  function dialog({ text, ok = "OK", cancel = "Cancel", danger = false, input = null, countdown = 0 }) {
    return new Promise((resolve) => {
      const d = el("dialog", { class: "ui-dlg" });
      const field = !input ? null : input.multiline ? el("textarea", { id: "uiInput", rows: 5, maxLength: input.maxLength || 1000, placeholder: input.placeholder || "", value: input.value || "", style: "width:100%" })
        : el("input", { type: "text", id: "uiInput", placeholder: input.placeholder || "", value: input.value || "" });
      const okBtn = el("button", { type: "submit", class: "btn " + (danger ? "danger-solid" : "primary"), id: "uiOk", value: "ok", textContent: ok });
      const form = el("form", { method: "dialog" },
        el("p", { textContent: text }), field,
        el("div", { class: "row" }, el("button", { type: "button", class: "btn", id: "uiCancel", textContent: cancel, onclick: () => d.close("cancel") }), okBtn));
      d.append(form);
      d.addEventListener("close", () => { const yes = d.returnValue !== "cancel" && d.returnValue !== ""; d.remove(); resolve(input ? (yes ? field.value : null) : yes); });
      d.addEventListener("cancel", () => { d.returnValue = "cancel"; });
      form.addEventListener("submit", () => { d.returnValue = "ok"; });
      // countdown: OK erst nach n Sekunden klickbar (z. B. Spiel löschen), damit niemand aus Versehen bestätigt
      if (countdown > 0) {
        let left = countdown; okBtn.disabled = true; okBtn.textContent = `${ok} (${left})`;
        const t = setInterval(() => { left -= 1; if (left > 0) okBtn.textContent = `${ok} (${left})`; else { clearInterval(t); okBtn.disabled = false; okBtn.textContent = ok; } }, 1000);
        d.addEventListener("close", () => clearInterval(t));
      }
      document.body.append(d); d.showModal(); (field || (countdown > 0 ? d.querySelector("#uiCancel") : okBtn)).focus();
    });
  }
  // Share: QR code to join from a phone, below it the link and Copy link (dashboard Share, game page Share, publish)
  function qrDialog({ url, title = "Scan to play" }) {
    if (!global.QR || !url) return copy(url, null, "Link");
    const d = el("dialog", { class: "ui-dlg qr-dlg" });
    const box = el("div", { class: "qr-box", role: "img", "aria-label": "QR code for " + url });
    box.innerHTML = global.QR.svg(url, { title: "QR code" });
    const cp = el("button", { type: "button", class: "btn primary", textContent: "Copy link" });
    cp.onclick = () => copy(url, cp, "Link");
    cp.classList.add("qr-copy");
    d.append(el("h3", { textContent: title }), box, el("p", { class: "qr-url", textContent: url }), cp,
      el("div", { class: "row" }, el("button", { type: "button", class: "btn", textContent: "Close", onclick: () => d.close() })));
    d.addEventListener("close", () => d.remove());
    document.body.append(d); d.showModal(); cp.focus();
    return d;
  }
  // Feedback and support: every [data-feedback] opens this. Lands in Admin > Feedback (lib/feedback.js).
  const FB_KINDS = [["idea", "Idea"], ["bug", "Something broke"], ["question", "Question"], ["other", "Other"]];
  async function feedback(kind = "idea") {
    const u = await me;
    const d = el("dialog", { class: "ui-dlg fb-dlg", "aria-labelledby": "fbTitle" });
    const chips = el("div", { class: "fb-kinds", role: "radiogroup", "aria-label": "What is it about?" },
      ...FB_KINDS.map(([k, l]) => el("label", { class: "fb-kind" }, el("input", { type: "radio", name: "fbKind", value: k, checked: k === kind }), el("span", { textContent: l }))));
    const text = el("textarea", { id: "fbText", rows: 5, maxLength: 2000, required: true, placeholder: "What should we know? If something broke, what did you do right before?" });
    const email = u ? null : el("input", { type: "email", id: "fbEmail", autocomplete: "email", placeholder: "you@example.com (optional)" });
    const send = el("button", { type: "submit", class: "btn primary", id: "fbSend", textContent: "Send" });
    const form = el("form", {},
      el("h3", { id: "fbTitle", textContent: "Send feedback" }),
      el("p", { class: "muted small", textContent: u ? "We read every message. If you have a question, we answer by email." : "We read every message. Leave your email if you'd like an answer." }),
      chips, el("label", { class: "sr-only", for: "fbText", textContent: "Your message" }), text,
      email ? el("label", { class: "small", for: "fbEmail", textContent: "Your email" }) : null, email,
      el("div", { class: "row" }, el("button", { type: "button", class: "btn", textContent: "Cancel", onclick: () => d.close() }), send));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (text.value.trim().length < 3) { fail(send, "Write a few words first."); text.focus(); return; }
      busy(send, true);
      try {
        const r = await fetch("/api/feedback", { method: "POST", headers: { "x-requested-with": "app", "content-type": "application/json" },
          body: JSON.stringify({ kind: (form.querySelector("input[name=fbKind]:checked") || {}).value, text: text.value, email: email ? email.value : undefined, page: location.pathname }) });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || "That didn't work. Please try again.");
        d.close(); toast("Thanks! Your message is on its way to the team.");
      } catch (err) { busy(send, false); fail(send, err.message); }
    });
    d.append(form);
    d.addEventListener("close", () => d.remove());
    document.body.append(d); d.showModal(); text.focus();
  }
  document.addEventListener("click", (e) => {
    const t = e.target.closest && e.target.closest("[data-feedback]");
    if (!t) return;
    e.preventDefault(); feedback(t.dataset.feedback || "idea");
  });
  // Links like /dashboard#feedback (e.g. from emails) open it right away
  if (location.hash === "#feedback") addEventListener("DOMContentLoaded", () => { history.replaceState(null, "", location.pathname + location.search); feedback(); });
  const confirmBox = (text, opts = {}) => dialog({ text, ...opts });
  const ask = (text, opts = {}) => dialog({ text, input: { placeholder: opts.placeholder, value: opts.value, multiline: !!opts.multiline, maxLength: opts.maxLength }, ok: opts.ok || "OK" });

  // ---------- Shared header: signed-in state, admin tab, current page ----------
  const me = fetch("/api/me?optional=1").then((r) => (r.status === 200 ? r.json() : null)).catch(() => null);
  function initHeader() {
    const here = location.pathname.replace(/\/$/, "") || "/";
    for (const a of document.querySelectorAll("[data-nav]")) {
      const on = a.dataset.nav === here || (a.dataset.nav === "/#pricing" && here === "/pricing");
      a.classList.toggle("on", on); if (on) a.setAttribute("aria-current", "page");
    }
    // Code blocks that scroll sideways must be reachable with the keyboard
    for (const pre of document.querySelectorAll("main pre:not([tabindex])")) pre.tabIndex = 0;
    const head = document.querySelector("header.site");
    if (head) { const s = () => head.classList.toggle("scrolled", scrollY > 4); addEventListener("scroll", s, { passive: true }); s(); }
    me.then((u) => {
      for (const n of document.querySelectorAll("[data-signed-in]")) n.hidden = !u;
      for (const n of document.querySelectorAll("[data-signed-out]")) n.hidden = !!u;
      for (const n of document.querySelectorAll("[data-admin]")) n.hidden = !(u && u.isAdmin);
      const who = document.getElementById("who");
      if (who && u) who.replaceChildren(u.handle ? avatar(u.handle, 26, u.avatar) : el("img", { class: "avatar", src: "/img/mascot.svg", alt: "", width: 26, height: 26 }),
        el("span", { class: "name", textContent: u.handle || u.email }));
      if (u && u.viewAs) viewAsBanner(u);
      bell(u);
    });
    // Keine Sackgassen (Jason 2026-12-14): "Sign in" bringt nach der Anmeldung zurück auf diese Seite
    const backHere = location.pathname + location.search + location.hash;
    if (!/^\/(login|auth\/)?$/.test(location.pathname)) for (const a of document.querySelectorAll("[data-auth-link]")) a.href = "/login?next=" + encodeURIComponent(backHere);
    newTabLinks(document);
    new MutationObserver((ms) => { for (const m of ms) { if (m.type === "attributes") newTabLinks(m.target); else for (const n of m.addedNodes) if (n.nodeType === 1) newTabLinks(n); } })
      .observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["href"] });
    const out = document.getElementById("logout");
    if (out) out.addEventListener("click", async () => {
      busy(out, true);
      document.documentElement.dataset.signingOut = "1"; // laufende Abrufe sollen nicht zur Anmeldung umleiten
      await fetch("/auth/logout", { method: "POST", headers: { "x-requested-with": "app" } }).catch(() => {});
      sessionStorage.setItem("ui-toast", "You're signed out. See you soon!");
      location.href = "/";
    });
    // A toast that should survive a page change (sign-out, sign-in, delete …)
    const pending = sessionStorage.getItem("ui-toast");
    if (pending) { sessionStorage.removeItem("ui-toast"); toast(pending); }
  }
  // ---------- Notifications: bell in the header (lib/inbox.js), for everyone with an account ----------
  // Unread count comes with /api/me. Opening the bell loads the list and marks everything as seen.
  function bell(u) {
    const btn = document.getElementById("bell");
    if (!btn || !u) return;
    const dot = btn.querySelector(".bell-n");
    const setCount = (n) => { dot.hidden = !n; dot.textContent = n > 9 ? "9+" : String(n); btn.setAttribute("aria-label", n ? `Notifications, ${n} new` : "Notifications"); };
    setCount(u.unread || 0);
    let panel = null;
    const close = () => { if (!panel) return; panel.remove(); panel = null; btn.setAttribute("aria-expanded", "false"); };
    // Linien-Icons statt Zeichen/Emoji (Jason 2026-12-19: keine Pixel-Icons, einheitlich)
    const ICON = { "new-game": "star", update: "refresh", comment: "chat", like: "heart", follow: "user-plus", moderation: "alert" };
    function item(n) {
      const ic = n.kind === "system" ? el("img", { class: "nt-ic sys", src: "/img/avatar-official.svg", alt: "" }) : el("span", { class: "nt-ic k-" + n.kind, "aria-hidden": "true" }, el("i", { style: `--i:url("/img/ic/${ICON[n.kind] || "bell"}.svg")` }));
      const body = el("span", { class: "nt-body" },
        el("span", { class: "nt-text" }, n.kind === "system" ? el("span", { class: "nt-from" }, siteName(), " ", officialBadge()) : null, n.kind === "system" ? el("b", { textContent: n.text }) : n.text),
        n.quote ? el("span", { class: "nt-quote", textContent: n.quote }) : null,
        el("span", { class: "nt-time", textContent: ago(n.at) }));
      const kids = [ic, body];
      return el("li", { class: "nt" + (n.unread ? " unread" : "") }, n.link ? el("a", { href: n.link }, ...kids) : el("div", {}, ...kids));
    }
    async function open() {
      panel = el("div", { class: "bell-panel", id: "bellPanel", role: "dialog", "aria-label": "Notifications" },
        el("div", { class: "bp-head" }, el("strong", { textContent: "Notifications" }), el("a", { class: "small", href: "/account#notifications", textContent: "Settings" })),
        el("p", { class: "muted small bp-load", textContent: "Loading…" }));
      btn.after(panel);
      btn.setAttribute("aria-expanded", "true");
      try {
        const d = await api("/api/notifications", { signIn: false });
        if (!panel) return;
        const list = d.notifications.length ? el("ul", { class: "bp-list" }, ...d.notifications.map(item))
          : el("div", { class: "bp-empty" }, el("img", { src: "/img/mascot-sleep.svg", alt: "", width: 48, height: 48 }),
            el("p", { textContent: "Nothing new yet." }), el("p", { class: "muted small", textContent: "Follow games and creators to hear about new games and updates. Likes and comments on your games show up here too." }));
        panel.querySelector(".bp-load").replaceWith(list);
        if (d.unread) { setCount(0); api("/api/notifications/seen", { method: "POST", signIn: false }).catch(() => {}); }
      } catch (e) { if (panel) panel.querySelector(".bp-load").textContent = errorText(e); }
    }
    btn.addEventListener("click", (e) => { e.stopPropagation(); if (panel) close(); else open(); });
    document.addEventListener("click", (e) => { if (panel && !panel.contains(e.target) && e.target !== btn) close(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && panel) { close(); btn.focus(); } });
  }
  // Fremde Seiten und gehostete Spiele öffnen in einem neuen Tab, damit die Seite davor offen bleibt (Jason 2026-12-14).
  // Gilt auch für Links, die erst später ins Dokument kommen (Markdown, Profile, Admin-Listen).
  function leavesSite(a) {
    const h = a.getAttribute("href");
    if (!h || /^(#|mailto:|tel:|javascript:|blob:|data:)/i.test(h) || a.hasAttribute("download") || a.hasAttribute("data-same-tab")) return false;
    let u; try { u = new URL(a.href, location.href); } catch { return false; }
    return /^https?:$/.test(u.protocol) && (u.origin !== location.origin || /^\/g\//.test(u.pathname));
  }
  function newTabLinks(root) {
    const list = root.matches && root.matches("a[href]") ? [root] : [...(root.querySelectorAll ? root.querySelectorAll("a[href]") : [])];
    for (const a of list) {
      if (!leavesSite(a)) continue;
      a.target = "_blank";
      if (!/\bnoopener\b/.test(a.rel)) a.rel = (a.rel + " noopener").trim();
    }
  }
  // Sicherheitsnetz für Links, deren Adresse erst nach dem Einfügen gesetzt wird
  document.addEventListener("click", (e) => {
    const a = e.target.closest && e.target.closest("a[href]");
    if (a && !a.target && leavesSite(a)) newTabLinks(a);
  }, true);
  // Anmeldeseite mit Rückweg auf die aktuelle Seite (für 401-Umleitungen)
  const loginUrl = () => "/login?next=" + encodeURIComponent(location.pathname + location.search + location.hash);
  // Admin looks around as a test account: banner on every page with the way back
  function viewAsBanner(u) {
    if (document.getElementById("viewAs")) return;
    const back = el("button", { type: "button", class: "btn small dark", id: "backToAdmin", textContent: "Back to admin" });
    back.onclick = async () => {
      busy(back, true);
      const r = await fetch("/auth/return", { method: "POST", headers: { "x-requested-with": "app" } }).catch(() => null);
      const d = r ? await r.json().catch(() => ({})) : {};
      if (r && r.ok) { toastAfterReload("Back in your admin account."); location.href = d.next || "/admin"; }
      else { busy(back, false); toast(d.error || "That didn't work. Please sign in again.", "err"); }
    };
    const bar = el("div", { class: "viewas", id: "viewAs", role: "status" },
      el("span", { class: "tag", textContent: "Test account" }),
      el("span", {}, "You're seeing the site as ", el("strong", { textContent: u.email }), ", like a brand-new user."),
      el("span", { class: "spacer" }), back);
    const head = document.querySelector("header.site");
    if (head) head.after(bar); else document.body.prepend(bar);
  }
  // Ankündigungs-Banner direkt unter der Navigation (Admin > Announcements). Immer höchstens eines: das neueste,
  // das der Besucher noch nicht weggeklickt hat. Weggeklickt bleibt weg, bis eine neue Ankündigung kommt.
  const BANNER_KEY = "ui-banner-closed";
  function closedBanners() {
    let v = null;
    try { v = localStorage.getItem(BANNER_KEY); } catch { /* privat */ }
    if (!v) return [];
    try { const a = JSON.parse(v); return Array.isArray(a) ? a.map(String) : [String(a)]; } catch { return [v]; } // alt: eine ID als Text
  }
  function showBanner(b, head) {
    const close = el("button", { type: "button", class: "announce-close", "aria-label": "Close announcement", title: "Close", textContent: "✕" });
    const bar = el("div", { class: "announce announce-" + (b.style || "news"), id: "announce", role: "region", "aria-label": "Announcement", "data-id": b.id },
      el("div", { class: "wrap row" },
        b.style === "jam" ? el("span", { class: "jam-dot", "aria-hidden": "true" }) : null,
        el("span", { class: "announce-text", textContent: b.text }),
        b.link ? el("a", { class: "announce-link", href: b.link, textContent: (b.linkText || "Learn more") + " →", ...(/^https:/.test(b.link) && !b.link.startsWith(location.origin) ? { rel: "noopener" } : {}) }) : null,
        el("span", { class: "spacer" }), close));
    close.onclick = () => {
      try { localStorage.setItem(BANNER_KEY, JSON.stringify([...closedBanners().filter((x) => x !== b.id), b.id].slice(-30))); } catch { /* privat */ }
      bar.remove();
    };
    (document.getElementById("viewAs") || head).after(bar);
  }
  function announcementBar() {
    const head = document.querySelector("header.site");
    if (!head) return;
    const inAdmin = location.pathname.startsWith("/admin");
    fetch("/api/announcement").then((r) => (r.ok ? r.json() : {})).then(({ banners, banner, jam }) => {
      jamNow(jam);
      if (inAdmin || document.getElementById("announce")) return;
      const closed = closedBanners();
      const b = (banners || (banner ? [banner] : [])).find((x) => x && x.text && !closed.includes(x.id));
      if (b) showBanner(b, head);
    }).catch(() => {});
  }
  // Laufender Game Jam: eigener Menüpunkt mit seinem Namen, bunt hervorgehoben; verschwindet nach dem Ende
  function jamNow(jam) {
    const a = document.getElementById("jamNow");
    if (!a || !jam) return;
    a.href = "/jams/" + jam.slug;
    a.querySelector(".jam-name").textContent = jam.title.length > 24 ? jam.title.slice(0, 23) + "…" : jam.title;
    const end = new Date(jam.endsAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    a.title = `Game jam on now, until ${end}. Tag your game “${jam.tag}” to join.`;
    a.setAttribute("aria-label", `Game jam on now: ${jam.title}`);
    if (location.pathname === "/jams/" + jam.slug) { a.classList.add("on"); a.setAttribute("aria-current", "page"); }
    a.hidden = false;
    // Handy: in die Linkzeile (vorne), damit der Kopf nicht dreizeilig wird; Desktop: rechts neben dem Profil
    const links = document.querySelector("nav.top .links"), spacer = document.querySelector("nav.top .spacer");
    const mq = matchMedia("(max-width: 720px)");
    const place = () => { if (mq.matches) links && links.prepend(a); else spacer && spacer.after(a); };
    place(); mq.addEventListener("change", place);
  }
  // Zeiten, die der Server in UTC schreibt, in der Ortszeit des Besuchers zeigen
  function localTimes() {
    for (const t of document.querySelectorAll("time[data-local]")) {
      const d = new Date(t.getAttribute("datetime"));
      if (!isNaN(d)) { t.title = t.textContent; t.textContent = d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }); }
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => { announcementBar(); localTimes(); }); else { announcementBar(); localTimes(); }
  const toastAfterReload = (text) => sessionStorage.setItem("ui-toast", text);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initHeader); else initHeader();


  // Seitenleiste mit Sprungmarken (Kontoseite, Edit-Seite): markiert den Abschnitt, der gerade oben steht.
  // Nach einem Klick bleibt genau der angeklickte Punkt markiert, bis das Scrollen fertig ist und der Nutzer
  // selbst weiterscrollt (Jason 2026-12-12: vorher sprang die Markierung auf den Punkt darüber).
  function sectionNav(nav, { offset = 90 } = {}) {
    if (!nav) return { refresh() {} };
    let held = null, frame = 0, releaseAt = 0;
    const links = () => [...nav.querySelectorAll("a[href^='#']")];
    const set = (cur) => { for (const a of links()) { const on = a === cur; a.classList.toggle("on", on); if (on) a.setAttribute("aria-current", "true"); else a.removeAttribute("aria-current"); } };
    const mark = () => {
      const ls = links(); if (!ls.length) return;
      if (held) return set(held);
      const line = offset + Math.min(innerHeight * 0.25, 160);
      let cur = ls[0];
      for (const a of ls) { const s = document.querySelector(a.hash); if (s && s.getBoundingClientRect().top <= line) cur = a; }
      if (innerHeight + scrollY >= document.documentElement.scrollHeight - 4) cur = ls[ls.length - 1];
      set(cur);
    };
    const release = () => { if (held && Date.now() >= releaseAt) { held = null; } };
    addEventListener("scroll", () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; mark(); }); }, { passive: true });
    // Scrollen fertig: Markierung bleibt; erst das nächste Scrollen des Nutzers (Rad, Touch, Tasten) gibt sie frei
    addEventListener("scrollend", () => { releaseAt = Date.now(); }, { passive: true });
    for (const ev of ["wheel", "touchstart", "mousedown", "keydown"]) addEventListener(ev, (e) => { if (ev === "keydown" && !/^(Arrow|Page|Home|End| )/.test(e.key)) return; releaseAt = 0; release(); }, { passive: true });
    nav.addEventListener("click", (e) => {
      const a = e.target.closest("a[href^='#']"); if (!a) return;
      const t = document.querySelector(a.hash); if (!t) return;
      e.preventDefault();
      held = a; releaseAt = Infinity; set(a);
      t.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
      history.replaceState(null, "", a.hash);
      if (!("onscrollend" in window)) setTimeout(() => { releaseAt = Date.now(); }, 900);
    });
    mark();
    return { refresh: mark, select: (hash) => { const a = links().find(l => l.hash === hash); if (a) { held = a; releaseAt = Date.now() + 900; set(a); } } };
  }

  global.UI = { api, size, big, num, beta, teaser, sectionNav, lamp, typeTag, loading, loadError, load, errorText, thumb, el, ago, plural, gameCard, avatar, officialBadge, proLock, proMark, toast, done, fail, busy, run, flash, copy, confirm: confirmBox, ask, qrDialog, me, toastAfterReload, feedback, loginUrl };
})(window);
