// Rechtsseiten (Impressum, Datenschutz, Nutzungsbedingungen, Cookies, Community-Richtlinien) als GERÜST.
// Die Texte beschreiben nur, was der Code tatsächlich tut (welche Daten, welche Cookies, wer verarbeitet).
// Alles, was eine Entscheidung oder rechtliche Prüfung braucht, steht als Platzhalter todo("…") im Text
// und wird auf der Seite gelb markiert. Solange Platzhalter da sind, zeigt jede Seite oben einen
// Entwurf-Hinweis, und der Server warnt beim Start in Produktion. Das ist KEINE Rechtsberatung:
// die endgültigen Texte schreibt bzw. prüft Jason oder ein Anwalt.
//
// Wer hier Code ändert, der Daten, Cookies, Speicher im Browser oder Dienstleister betrifft, passt bitte
// auch die passende Seite an (vor allem "privacy" und "cookies").
"use strict";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const TODO_MARK = 'class="todo"';
const todo = (t) => `<mark ${TODO_MARK}>To do: ${t}</mark>`;
const sec = (id, h, body) => `<section id="${id}"><h2>${h}</h2>${body}</section>`;
const ul = (items) => `<ul>${items.map(i => `<li>${i}</li>`).join("")}</ul>`;
const table = (head, rows) => `<div class="table-scroll"><table><thead><tr>${head.map(h => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;

// Reihenfolge = Reihenfolge in der Übersicht und im Footer
const ORDER = ["imprint", "privacy", "terms", "cookies", "guidelines"];
const META = {
  imprint: { title: "Imprint", short: "Imprint", description: "Who runs {{SITE}} and how to reach us." },
  privacy: { title: "Privacy Policy", short: "Privacy", description: "What data {{SITE}} stores, why, for how long, and your rights." },
  terms: { title: "Terms of Service", short: "Terms", description: "The rules for using {{SITE}} and putting games online." },
  cookies: { title: "Cookies and Local Storage", short: "Cookies", description: "Which cookies and browser storage {{SITE}} uses. No tracking." },
  guidelines: { title: "Community Guidelines", short: "Guidelines", description: "What games and comments are allowed on {{SITE}}, and how reports work." },
};

function bodies({ site, gamesHost }) {
  const S = esc(site);
  const games = gamesHost ? `<code>${esc(gamesHost)}</code>` : "a separate games domain";
  return {
    imprint: [
      `<p>Information about the provider of this service.</p>`,
      sec("provider", "Provider", `<p>${todo("Full name of the person or company that runs " + S + ", legal form, and postal address (no P.O. box). Depends on whether there is a company and where it is registered.")}</p>`),
      sec("contact", "Contact", `<p>Email: ${todo("contact address that is read quickly, e.g. hello@&lt;domain&gt;")}<br>${todo("Second fast way to reach us if required (phone number or contact form).")}</p>`),
      sec("register", "Register and tax", `<p>${todo("Commercial register and number, and VAT ID, if there are any.")}</p>`),
      sec("responsible", "Responsible for content", `<p>${todo("Person responsible for editorial content such as the blog, with address, if required.")}</p>`),
      sec("disputes", "Consumer disputes", `<p>${todo("Statement on consumer dispute resolution (whether we take part in proceedings before a consumer arbitration board).")}</p>`),
      sec("games", "Games made by others", `<p>Games on ${S} are made and published by their creators, not by us. If something in a game is wrong or illegal, please use <b>Report</b> in the bar at the bottom of the game or the <a href="/report">report form</a>. See the <a href="/legal/guidelines">Community Guidelines</a>.</p>`),
    ].join(""),

    privacy: [
      `<p>This page explains what ${S} stores about you, why, for how long, and what you can do about it. Players don't need an account; creators sign in with their email address.</p>`,
      sec("controller", "Who is responsible", `<p>${todo("Name and address of the controller (same as in the Imprint) and a contact email for privacy questions.")}</p><p>${todo("Data protection officer or EU/UK representative, if required (e.g. if the company is outside the EU).")}</p>`),
      sec("players", "If you play a game", ul([
        `<b>No account, no cookies from us.</b> Games run on ${games}, separate from the ${S} website, so they can't read your ${S} sign-in.`,
        `<b>Connection data.</b> To connect you to other players we briefly process your IP address in memory: to limit connections per network, to slow down abuse, and to keep players a game host has banned out of that room. We do not write it to the database or to our logs.`,
        `<b>What you send in a game</b> (moves, your player name, chat messages) is passed on to the other players in the same room. Chat keeps the last messages only while the room is open; nothing of it is saved after the room closes.`,
        `<b>Leaderboards.</b> If a game has a leaderboard and you submit a score, we save the name you typed, the score and the time, and show them publicly on that game.`,
        `<b>Nothing is stored in your browser by games.</b> Games run in a strict sandbox where browsers don't allow cookies or local storage, so your player name isn't remembered between visits. See <a href="/legal/cookies">Cookies</a>.`,
        `<b>Counts.</b> For each game we count plays, joins, peak players and minutes played per day. These are totals; they don't identify you.`,
        `<b>The game itself</b> is made by its creator. Games can only talk to our servers, not to other servers, but they may load images, fonts or scripts from public content networks (CDNs), which then see your IP address. ${todo("Decide whether creators may use other services (open point) and describe it here.")}`,
      ])),
      sec("account", "If you have an account", ul([
        `<b>Account:</b> your email address, username, profile text, plan (Free or Pro), when you signed up and last signed in, and whether you want our newsletter (with when and where you changed it).`,
        `<b>Sign-in:</b> a sign-in link that works once and for 15 minutes. After signing in, a session cookie keeps you signed in for up to 30 days. For each session we store the device type (e.g. "Chrome on Windows", taken from your browser's user agent), when it started and when it was last active. You can sign out any device in your account.`,
        `<b>Your games:</b> the files you upload, title, description, address, settings, and the leaderboards, likes, comments and statistics that belong to them.`,
        `<b>Comments and likes</b> you leave on games, and your public profile page.`,
        `<b>Connected AI apps and API keys:</b> which AI assistant you connected (e.g. Claude or ChatGPT), when it was connected and last used. API keys are stored only as a hash; we show you the last characters.`,
        `<b>Emails we sent you:</b> subject, type and delivery status.`,
        `<b>Activity log:</b> important actions on your account and games (for example publishing, deleting, moderation decisions), so we can investigate abuse and support requests.`,
      ])),
      sec("reports", "Reports", `<p>Anyone can report a game or a comment. We store the reason, your text and, if you give it, your email address so we can answer. Instead of your IP address or account we store a short one-way code, so that repeated reports from the same person count once. Signed-in reports are linked to your account so they can count more.</p>`),
      sec("why", "Why we use this data", ul([
        `To provide the service you asked for: hosting your games, multiplayer rooms, sign-in, your account. ${todo("Legal basis, e.g. Art. 6(1)(b) GDPR (contract).")}`,
        `To keep ${S} safe: limits, abuse protection, moderation, reports, activity log. ${todo("Legal basis, e.g. Art. 6(1)(f) GDPR (legitimate interest), and for legal obligations Art. 6(1)(c).")}`,
        `Newsletter: only if you said yes. You can unsubscribe in every newsletter email or in your account. ${todo("Legal basis, e.g. Art. 6(1)(a) GDPR (consent).")}`,
        `Service emails (sign-in links, important changes to your account or games) go to every account.`,
      ])),
      sec("processors", "Service providers", `<p>We use these providers to run ${S}. They process data only on our behalf.</p>` + table(["Provider", "What for", "Where"], [
        [`Fly.io ${todo("confirm final host")}`, "Servers, database, game files", `USA ${todo("region")}`],
        ["Resend", "Sending sign-in and service emails", "USA"],
        [todo("Backup storage provider (S3-compatible), if used"), "Encrypted copies of the database for disaster recovery", todo("region")],
        [todo("Payment provider (not live yet)"), "Pro subscriptions and invoices", todo("region")],
      ]) + `<p>${todo("Data processing agreements with each provider, and the basis for transfers to the USA (e.g. EU-U.S. Data Privacy Framework or Standard Contractual Clauses).")}</p>`),
      sec("retention", "How long we keep data", ul([
        `Sign-in links: 15 minutes. Sessions: up to 30 days, or until you sign out.`,
        `Account data, games, comments: until you delete them or your account.`,
        `Multiplayer rooms and chat: only while the room is open (rooms close after inactivity).`,
        `Backups: copies of the database are kept for up to about 6 months and then deleted automatically. Data you deleted can remain in these copies until they expire; we only use them to restore the service after a failure.`,
        `After you delete your account, your email address in our activity and email logs is replaced by an anonymous id. Reports you sent stay, without a link to you.`,
        `${todo("Retention for invoices and payment records once payments are live (statutory retention periods).")}`,
      ])),
      sec("rights", "Your rights", `<p>You can download everything we store about your account (including your game files) and delete your account yourself, at any time, in <a href="/account">Account</a>. Deleting removes your games, leaderboards, likes, comments, sessions, connected apps and API keys right away.</p>
<p>You also have the right to access, correction, restriction, objection and to complain to a data protection authority. ${todo("Name the competent supervisory authority and how to contact us for requests.")}</p>`),
      sec("children", "Children and teenagers", `<p>${todo("OPEN POINT: Many players and creators may be under 18. Decide the minimum age for accounts, whether parental consent is needed (GDPR Art. 8, age 13 to 16 depending on the country; COPPA in the USA for under 13), and how we handle accounts of children. Players without an account are also affected (player names, chat, leaderboards).")}</p>`),
      sec("changes", "Changes", `<p>${todo("Effective date and how we announce changes.")}</p>`),
    ].join(""),

    terms: [
      `<p>These terms apply when you use ${S}: playing games, creating an account and putting games online. ${todo("Final wording must be written or checked by a lawyer.")}</p>`,
      sec("who", "Who we are", `<p>${S} is run by the provider named in the <a href="/legal/imprint">Imprint</a>. ${todo("Contracting party and governing law.")}</p>`),
      sec("accounts", "Accounts", ul([
        `Players don't need an account. To put games online, comment or like, you need an account. You sign in with a link we email you.`,
        `Keep access to your email account safe; whoever can read it can sign in as you. Keep API keys and AI connections private.`,
        `${todo("Minimum age and rules for minors (see open point in the Privacy Policy).")}`,
      ])),
      sec("content", "Your games and content", ul([
        `You keep all rights to the games you upload. You allow us to store, host and show them, and to make copies (for example backups and preview images), as far as needed to run ${S}.`,
        `You are responsible for your games and comments. You need the rights to everything you upload (code, images, music, fonts) and must follow the <a href="/legal/guidelines">Community Guidelines</a>.`,
        `Games on ${S} that are set to public can be found by everyone, including on Discover and your profile.`,
        `${todo("Licence wording, especially for games built with AI tools, and whether we may show public games in marketing.")}`,
      ])),
      sec("moderation", "Moderation", ul([
        `Uploads are checked automatically. Suspicious games only go online after a person has approved them.`,
        `Anyone can report a game or comment. If enough independent reports come in, a game can go offline automatically until we have looked at it.`,
        `We can hide or remove content and block accounts that break these terms or the guidelines. We tell the creator by email what happened and why. Creators can appeal each decision once in their dashboard; a person reads every appeal and we answer by email. ${todo("How quickly we respond to appeals and the out-of-court dispute option (Digital Services Act for hosting services in the EU).")}`,
      ])),
      sec("plans", "Plans, limits and payment", ul([
        `There is a free plan and a paid Pro plan. What each plan includes and its limits are listed under <a href="/#pricing">Pricing</a>. Limits keep ${S} fast and fair for everyone.`,
        `${todo("Prices, billing period, cancellation, refunds, right of withdrawal for consumers, taxes. Payments are not live yet.")}`,
      ])),
      sec("rules", "Using the service fairly", ul([
        `Don't try to get around limits, the sandbox games run in, or moderation.`,
        `Don't use ${S} to attack, overload or spy on others, or to collect personal data or passwords.`,
      ])),
      sec("availability", "Availability and changes", `<p>We work hard to keep ${S} running, but we can't promise it is always available. We may change or end features. ${todo("Notice periods for important changes and for ending the service.")}</p>`),
      sec("ending", "Ending", `<p>You can delete your account at any time in <a href="/account">Account</a>; your games go offline right away. We can close accounts that seriously or repeatedly break these terms. ${todo("Notice periods, what happens to paid time.")}</p>`),
      sec("liability", "Liability", `<p>${todo("Limitation of liability and warranty, valid for consumers in the target countries.")}</p>`),
      sec("changes", "Changes to these terms", `<p>${todo("Effective date and how users are informed and agree to changes.")}</p>`),
    ].join(""),

    cookies: [
      `<p>${S} uses only what it needs to work. <b>No tracking, no advertising, no analytics cookies.</b> That is also why you don't see a cookie banner. ${todo("Confirm with a lawyer that no consent banner is needed.")}</p>`,
      sec("cookies-list", "Cookies on the website", table(["Name", "What for", "How long"], [
        [`<code>sid</code>`, "Keeps you signed in. Only set after you sign in. HttpOnly, not readable by scripts or games.", "30 days, or until you sign out"],
        [`<code>asid</code>`, "Only for admins: remembers the admin's own session while they look at the site as a test user.", "24 hours"],
      ])),
      sec("storage", "Storage in your browser", table(["Key", "Where", "What for", "How long"], [
        [`<code>mp_name</code>`, `Games (sandboxed)`, "Would remember the player name you typed. Games run in a sandbox where browsers block storage, so in practice nothing is saved.", "Not saved"],
        [`<code>ui-toast</code>`, `Website (session storage)`, "Shows a short message after a page reload (e.g. \"You're signed out\").", "Removed right after it is shown"],
        [`<code>ref</code>`, `Website (session storage)`, "Remembers which game brought you here (\"Make your own\" or \"Hosted with\"), so we can count it once when you create an account. No personal data.", "Until you close the tab"],
        [`<code>new-html</code>`, `Website`, "Keeps a game you are pasting as a draft, so it isn't lost on reload.", "Until the game is online or you clear it"],
        [`<code>ui-banner-closed</code>`, `Website`, "Remembers that you closed the announcement bar, so it stays closed.", "Until there is a new announcement or you clear it"],
      ])),
      sec("games", "Games", `<p>Games are made by their creators and run on ${games}. They run in a sandbox: they can't read ${S} cookies and can't set cookies or use storage in your browser. They may load images, fonts or scripts from public content networks (CDNs). ${todo("Decide whether third-party services in games are allowed (open point) and update this section.")}</p>`),
    ].join(""),

    guidelines: [
      `<p>${S} is for games people make and play together, often with friends, classmates or family. Many players are young. Please keep games and comments fair, safe and friendly.</p>`,
      sec("not-allowed", "Not allowed", ul([
        `Anything illegal, and any sexual content involving minors. We report this to the authorities.`,
        `Pornography or sexually explicit content.`,
        `Hate, harassment, threats or bullying, including against real, named people.`,
        `Glorifying violence, terrorism or self-harm.`,
        `Malware, phishing, fake sign-in pages, crypto mining, or anything that tries to break out of the game sandbox.`,
        `Collecting personal data (real names, addresses, phone numbers, passwords) from players.`,
        `Pretending to be someone else, or another company or brand.`,
        `Content you don't have the rights to (for example copied games, characters, music or images).`,
        `Spam, scams and misleading games.`,
        `${todo("Rules for violence, horror, gambling-like mechanics and age-appropriate content. Decide whether games need an age rating or a content warning.")}`,
      ])),
      sec("chat", "Chat, names and comments", `<p>Be kind. Game hosts can remove and ban players from their room. Bad words are filtered automatically, but the filter doesn't catch everything. Please report what it misses.</p>`),
      sec("report", "How to report", `<p>Use <b>Report</b> in the bar at the bottom of every game, the report button on comments, or the <a href="/report">report form</a>. You don't need an account. Reports from signed-in people count more. When several independent reports come in, a game goes offline automatically until a person has checked it.</p>
<p>${todo("Contact for authorities and urgent cases (Digital Services Act point of contact), and how quickly we act on reports.")}</p>`),
      sec("consequences", "What happens if rules are broken", `<p>We can hide comments, take games offline and block accounts. The creator is told why by email and can appeal once per decision in their dashboard. A person reads every appeal.</p>`),
    ].join(""),
  };
}

function createLegal({ siteName = "Hostjam", gamesOrigin = "" } = {}) {
  let gamesHost = "";
  try { gamesHost = gamesOrigin ? new URL(gamesOrigin).host : ""; } catch { gamesHost = ""; }
  const B = bodies({ site: siteName, gamesHost });
  const sub = (s) => s.replaceAll("{{SITE}}", siteName);
  const todos = (slug) => B[slug].split(TODO_MARK).length - 1;

  return {
    ORDER,
    has: (slug) => ORDER.includes(slug),
    meta: (slug) => ({ ...META[slug], description: sub(META[slug].description) }),
    // Zahl der Platzhalter je Seite (für die Startwarnung in Produktion)
    openTodos() { return Object.fromEntries(ORDER.map(s => [s, todos(s)]).filter(([, n]) => n > 0)); },
    // HTML für <main>
    page(slug) {
      const m = META[slug], open = todos(slug);
      const nav = ORDER.map(s => s === slug ? `<span aria-current="page">${META[s].short}</span>` : `<a href="/legal/${s}">${META[s].short}</a>`).join("");
      const draft = open ? `<div class="legal-draft" role="note"><b>Draft.</b> This page is a template and hasn't been reviewed yet. Highlighted parts are still missing.</div>` : "";
      return `<div class="wrap narrow legal"><nav class="legal-nav" aria-label="Legal pages">${nav}</nav><span class="eyebrow">Legal</span><h1>${esc(m.title)}</h1>${draft}<div class="legal-body">${B[slug]}</div></div>`;
    },
    index() {
      const cards = ORDER.map(s => `<a class="card legal-card" href="/legal/${s}"><h2>${META[s].title}</h2><p class="muted">${esc(sub(META[s].description))}</p></a>`).join("");
      return `<div class="wrap narrow legal"><span class="eyebrow">Legal</span><h1>Legal</h1><div class="legal-list">${cards}</div></div>`;
    },
  };
}

module.exports = { createLegal, ORDER };
