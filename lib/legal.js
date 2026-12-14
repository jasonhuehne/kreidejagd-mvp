// Rechtsseiten (Impressum, Datenschutz, Nutzungsbedingungen, Cookies, Community-Richtlinien).
// Die Texte beschreiben, was der Code tatsächlich tut (welche Daten, welche Cookies, wer verarbeitet).
// Angaben zum Betreiber (Name, Anschrift, Kontakt, Mindestalter, Aufsichtsbehörde …) kommen zentral aus
// Umgebungsvariablen LEGAL_* (siehe legalInfo unten und README). Fehlt eine Pflichtangabe, steht an der
// Stelle ein gelber Platzhalter todo("…"); solange einer da ist, zeigt jede betroffene Seite oben "Draft"
// und der Server warnt beim Start. Das ist KEINE Rechtsberatung: die Texte vor dem Start prüfen lassen.
//
// Wer hier Code ändert, der Daten, Cookies, Speicher im Browser oder Dienstleister betrifft, passt bitte
// auch die passende Seite an (vor allem "privacy" und "cookies"). Offene Entscheidung: fremde Dienste/APIs
// in Spielen. Heute dürfen Spiele nur mit unseren Servern sprechen (CSP), aber Dateien von CDNs laden.
"use strict";
const BETA = require("./beta").on(); // Beta: Pro, Preise und Bezahlung kommen in den Rechtstexten nicht vor

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const TODO_MARK = 'class="todo"';
const todo = (t) => `<mark ${TODO_MARK}>To do: ${t}</mark>`;
const sec = (id, h, body) => `<section id="${id}"><h2>${h}</h2>${body}</section>`;
const ul = (items) => `<ul>${items.filter(Boolean).map(i => `<li>${i}</li>`).join("")}</ul>`;
const table = (head, rows) => `<div class="table-scroll"><table><thead><tr>${head.map(h => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
const mail = (a) => `<a href="mailto:${esc(a)}">${esc(a)}</a>`;

// Reihenfolge = Reihenfolge in der Übersicht und im Footer
const ORDER = ["imprint", "privacy", "terms", "cookies", "guidelines"];
const META = {
  imprint: { title: "Imprint", short: "Imprint", description: "Who runs {{SITE}} and how to reach us." },
  privacy: { title: "Privacy Policy", short: "Privacy", description: "What data {{SITE}} stores, why, for how long, and your rights." },
  terms: { title: "Terms of Service", short: "Terms", description: "The rules for using {{SITE}} and putting games online." },
  cookies: { title: "Cookies and Local Storage", short: "Cookies", description: "Which cookies and browser storage {{SITE}} uses. No tracking." },
  guidelines: { title: "Community Guidelines", short: "Guidelines", description: "What games and comments are allowed on {{SITE}}, and how reports work." },
};

// Alle Betreiber-Angaben an einer Stelle. Leere Werte = Platzhalter auf der Seite.
// LEGAL_ADDRESS: Zeilen mit "|" oder Zeilenumbruch trennen, z. B. "Musterstr. 1|12345 Musterstadt|Germany".
function legalInfo(env = process.env) {
  const v = (k) => String(env[k] || "").trim();
  const email = v("LEGAL_EMAIL");
  return {
    name: v("LEGAL_NAME"),
    address: v("LEGAL_ADDRESS").split(/\s*(?:\||\\n|\n)\s*/).filter(Boolean),
    email,
    phone: v("LEGAL_PHONE"),
    privacyEmail: v("LEGAL_PRIVACY_EMAIL") || email,
    dsaEmail: v("LEGAL_DSA_EMAIL") || email,
    vatId: v("LEGAL_VAT_ID"),
    register: v("LEGAL_REGISTER"),
    responsible: v("LEGAL_RESPONSIBLE"),
    minAge: v("LEGAL_MIN_AGE"),
    consentAge: v("LEGAL_CONSENT_AGE") || "16",
    authority: v("LEGAL_AUTHORITY"),
    authorityUrl: v("LEGAL_AUTHORITY_URL"),
    effective: v("LEGAL_EFFECTIVE_DATE"),
    country: v("LEGAL_COUNTRY") || "Germany",
  };
}

// Prüfung für lib/config.js: Formatfehler halten den Start an.
function checkLegalEnv(env, errors) {
  const EMAIL = /^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/;
  for (const k of ["LEGAL_EMAIL", "LEGAL_PRIVACY_EMAIL", "LEGAL_DSA_EMAIL"]) if (env[k] && !EMAIL.test(String(env[k]).trim())) errors.push(`${k}="${env[k]}" ist keine E-Mail-Adresse.`);
  const age = (k) => env[k] !== undefined && env[k] !== "" ? Number(env[k]) : null;
  for (const k of ["LEGAL_MIN_AGE", "LEGAL_CONSENT_AGE"]) {
    if (env[k] !== undefined && env[k] !== "" && !(/^\d+$/.test(String(env[k]).trim()) && age(k) >= 13 && age(k) <= 18)) errors.push(`${k}="${env[k]}" muss ein Alter von 13 bis 18 sein.`);
  }
  if (age("LEGAL_MIN_AGE") && age("LEGAL_CONSENT_AGE") && age("LEGAL_CONSENT_AGE") < age("LEGAL_MIN_AGE")) errors.push("LEGAL_CONSENT_AGE darf nicht kleiner als LEGAL_MIN_AGE sein.");
  if (env.LEGAL_EFFECTIVE_DATE && !/^\d{4}-\d{2}-\d{2}$/.test(String(env.LEGAL_EFFECTIVE_DATE).trim())) errors.push(`LEGAL_EFFECTIVE_DATE="${env.LEGAL_EFFECTIVE_DATE}" muss ein Datum wie 2027-01-15 sein.`);
}

function bodies({ site, gamesHost, info: I }) {
  const S = esc(site);
  const games = gamesHost ? `<code>${esc(gamesHost)}</code>` : "a separate games domain";
  const name = I.name ? esc(I.name) : todo("LEGAL_NAME: your full name (or company name and legal form)");
  const addr = I.address.length ? I.address.map(esc).join("<br>") : todo("LEGAL_ADDRESS: postal address where you can be served (street, postcode, city, country; no P.O. box)");
  const email = I.email ? mail(I.email) : todo("LEGAL_EMAIL: contact email that is read quickly, e.g. hello@&lt;domain&gt;");
  const privacyEmail = I.privacyEmail ? mail(I.privacyEmail) : todo("LEGAL_PRIVACY_EMAIL or LEGAL_EMAIL");
  const dsaEmail = I.dsaEmail ? mail(I.dsaEmail) : todo("LEGAL_DSA_EMAIL or LEGAL_EMAIL");
  const minAge = I.minAge ? esc(I.minAge) : todo("LEGAL_MIN_AGE: minimum age for accounts (suggested: 13)");
  const consentAge = esc(I.consentAge);
  const effective = I.effective ? `<p class="muted small">Effective: ${esc(I.effective)}</p>` : `<p>${todo("LEGAL_EFFECTIVE_DATE: date these texts apply from, e.g. the beta launch")}</p>`;
  const authority = I.authority
    ? (I.authorityUrl ? `<a href="${esc(I.authorityUrl)}" target="_blank" rel="noopener">${esc(I.authority)}</a>` : esc(I.authority))
    : todo("LEGAL_AUTHORITY (+ LEGAL_AUTHORITY_URL): the data protection authority of the German state you live in, e.g. for Bavaria \"Bayerisches Landesamt für Datenschutzaufsicht\"");
  const controller = `<p>${name}<br>${addr}<br>Email: ${privacyEmail}</p>`;

  return {
    imprint: [
      `<p>Information according to § 5 DDG (German Digital Services Act).</p>`,
      sec("provider", "Provider", `<p>${name}<br>${addr}</p>`),
      sec("contact", "Contact", `<p>Email: ${email}<br>Phone: ${I.phone ? esc(I.phone) : todo("LEGAL_PHONE: a phone number (a second fast way to reach you besides email)")}</p>`),
      sec("register", "Register and tax", `<p>${I.register ? esc(I.register) : "Not entered in a commercial register."}${I.vatId ? `<br>VAT ID (§ 27a UStG): ${esc(I.vatId)}` : ""}</p>`),
      sec("responsible", "Responsible for editorial content", `<p>Responsible according to § 18 (2) MStV for editorial content such as the blog: ${I.responsible ? esc(I.responsible) : (I.name ? `${name}, address as above` : name)}.</p>`),
      sec("dsa", "Point of contact (Digital Services Act)", `<p>Single point of contact for authorities, the European Commission and users under Art. 11 and 12 DSA: ${dsaEmail}. You can write to us in English or German.</p>`),
      sec("disputes", "Consumer disputes", `<p>We are not willing or obliged to take part in dispute resolution proceedings before a consumer arbitration board.</p>`),
      sec("games", "Games made by others", `<p>Games on ${S} are made and published by their creators, not by us. If something in a game is wrong or illegal, please use <b>Report</b> in the bar at the bottom of the game or the <a href="/report">report form</a>. See the <a href="/legal/guidelines">Community Guidelines</a>.</p>`),
    ].join(""),

    privacy: [
      `<p>This page explains what ${S} stores about you, why, for how long, and what you can do about it. Players don't need an account; creators sign in with their email address or, if they choose, with Google.</p>`,
      sec("controller", "Who is responsible", `<p>The controller under the GDPR is:</p>${controller}<p>We are not required to appoint a data protection officer. For any privacy question or request, write to the address above.</p>`),
      sec("players", "If you play a game", ul([
        `<b>No account, no cookies from us.</b> Games run on ${games}, separate from the ${S} website, so they can't read your ${S} sign-in.`,
        `<b>Connection data.</b> To connect you to other players we briefly process your IP address in memory: to limit connections per network, to slow down abuse, and to keep players a game host has banned out of that room. We do not write it to the database or to our logs.`,
        `<b>What you send in a game</b> (moves, your player name, chat messages) is passed on to the other players in the same room. Chat keeps the last messages only while the room is open; nothing of it is saved after the room closes.`,
        `<b>Leaderboards.</b> If a game has a leaderboard and you submit a score, we save the name you typed, the score and the time, and show them publicly on that game.`,
        `<b>Nothing is stored in your browser by games.</b> Games run in a strict sandbox where browsers don't allow cookies or local storage, so your player name isn't remembered between visits. See <a href="/legal/cookies">Cookies</a>.`,
        `<b>Counts.</b> For each game we count plays, joins, peak players and minutes played per day. These are totals; they don't identify you.`,
        `<b>The game itself</b> is made by its creator. Games may load images, fonts or scripts from public content networks (CDNs) and may connect to outside services the creator chose (for example an AI service or the creator's own server). Those services then see your IP address and what the game sends them, and process it under their own privacy policies; the creator is responsible for that. Each game's page lists the outside services we found in its code. Games can't read your ${S} sign-in, and we block known IP loggers and crypto miners.`,
      ])),
      sec("account", "If you have an account", ul([
        `<b>Account:</b> your email address, username, profile text, the links you add to your profile (shown publicly), ${BETA ? "" : "plan (Free or Pro), "}when you signed up and last signed in, and whether you want our newsletter (with when and where you changed it).`,
        `<b>Sign-in:</b> a sign-in link that works once and for 15 minutes. After signing in, a session cookie keeps you signed in for up to 30 days. For each session we store the device type (e.g. "Chrome on Windows", taken from your browser's user agent), when it started and when it was last active. You can sign out any device in your account.`,
        `<b>Sign in with Google (optional):</b> if you choose "Continue with Google", Google tells us your Google account id, your email address and whether Google has verified it. We ask for nothing else (no name, no photo, no contacts). We store the account id to recognise you next time, and link it to an existing account with the same verified email address. You can disconnect Google in your account at any time; the email link keeps working. Google processes your sign-in as its own controller under the <a href="https://policies.google.com/privacy" target="_blank" rel="noopener">Google Privacy Policy</a>; Google learns that you signed in to us. Art. 6(1)(b) GDPR.`,
        `<b>Your games:</b> the files you upload, title, description, address, settings, and the leaderboards, likes, comments and statistics that belong to them.`,
        `<b>Comments and likes</b> you leave on games, and your public profile page.`,
        `<b>Connected AI apps and API keys:</b> which AI assistant you connected (e.g. Claude or ChatGPT), when it was connected and last used. API keys are stored only as a hash; we show you the last characters.`,
        `<b>Emails we sent you:</b> subject, type and delivery status.`,
        `<b>Activity log:</b> important actions on your account and games (for example publishing, deleting, moderation decisions), so we can investigate abuse and support requests.`,
        BETA ? null : `<b>Pro plan:</b> whether you have Pro, until when, and the customer and subscription ids of our payment provider. We never see or store your card or bank details (see <a href="#payments">Payments</a>).`,
      ])),
      sec("reports", "Reports", `<p>Anyone can report a game or a comment. We store the reason, your text and, if you give it, your email address so we can answer. Instead of your IP address or account we store a short one-way code, so that repeated reports from the same person count once. Signed-in reports are linked to your account so they can count more.</p>`),
      sec("why", "Why we use this data (legal basis)", ul([
        `To provide the service you asked for: hosting your games, multiplayer rooms, sign-in, your account${BETA ? "" : ", your Pro plan"}. Art. 6(1)(b) GDPR (contract).`,
        `To keep ${S} safe and running: limits, abuse protection, moderation, reports, activity log, backups. Art. 6(1)(f) GDPR (our legitimate interest in a secure, working service). To handle reports of illegal content and to keep records we must keep by law: Art. 6(1)(c) GDPR together with the Digital Services Act and tax law.`,
        `Newsletter: only if you said yes. You can unsubscribe in every newsletter email or in your account. Art. 6(1)(a) GDPR (consent); you can withdraw it at any time with effect for the future.`,
        `Service emails (sign-in links, important changes to your account or games) go to every account. Art. 6(1)(b) GDPR.`,
      ])),
      sec("processors", "Service providers", `<p>We use these providers to run ${S}. They process data only on our behalf and under a data processing agreement (Art. 28 GDPR).</p>` + table(["Provider", "What for", "Where"], [
        ["Fly.io, Inc. (Chicago, USA)", "Servers, database, game files, multiplayer connections", "USA (servers in Virginia)"],
        ["Resend (Plus Five Five, Inc., San Francisco, USA)", "Sending sign-in, service and newsletter emails", "USA"],
        ["Cloudflare, Inc. (San Francisco, USA), service R2", "Encrypted copies of the database (backups)", "Cloudflare network, USA/EU"],
      ]) + `<p><b>Transfers to the USA.</b> These providers are based in the USA. Transfers rely on the EU-U.S. Data Privacy Framework (Art. 45 GDPR) where the provider is certified, and in any case on the EU Standard Contractual Clauses (Art. 46(2)(c) GDPR) included in their data processing agreements. You can ask us for a copy of the safeguards.</p>`),
      BETA ? "" : sec("payments", "Payments", `<p>If you buy Pro, checkout, payment, invoices, taxes, refunds and subscription management are handled by Stripe Managed Payments. The seller of record for your purchase is Link (operated by Stripe); your purchase shows as "Sold through Link". Stripe and Link process your payment data (name, email, billing address, payment method) as their own controllers under the <a href="https://stripe.com/privacy" target="_blank" rel="noopener">Stripe Privacy Policy</a>. Stripe tells us that you paid, the plan, and its customer and subscription ids, so we can turn Pro on or off. We don't receive your card or bank details.</p>`),
      sec("retention", "How long we keep data", ul([
        `Sign-in links: 15 minutes. Sessions: up to 30 days, or until you sign out.`,
        `Account data, games, comments: until you delete them or your account.`,
        `Multiplayer rooms and chat: only while the room is open (rooms close after inactivity).`,
        `Backups: copies of the database are kept for up to about 6 months and then deleted automatically. Data you deleted can remain in these copies until they expire; we only use them to restore the service after a failure.`,
        `After you delete your account, your email address in our activity and email logs is replaced by an anonymous id. Reports you sent stay, without a link to you.`,
        BETA ? null : `Invoices and payment records are kept by Stripe for the periods required by tax and commercial law (in Germany up to 8 to 10 years). We keep only the ids needed to match payments to your account, for as long as your account exists and the law requires.`,
      ])),
      sec("rights", "Your rights", `<p>You can download everything we store about your account (including your game files) and delete your account yourself, at any time, in <a href="/account">Account</a>. Deleting removes your games, leaderboards, likes, comments, sessions, connected apps and API keys right away.</p>
<p>You also have the right to access (Art. 15 GDPR), correction (Art. 16), deletion (Art. 17), restriction (Art. 18), data portability (Art. 20) and to object to processing based on our legitimate interest (Art. 21). Write to ${privacyEmail}. You can also complain to a data protection authority, for example the one responsible for us: ${authority}.</p>`),
      sec("children", "Children and teenagers", `<p>You need to be at least ${minAge} years old to create an account. If you are under ${consentAge} (or the age of digital consent in your country, if it is lower), a parent or guardian must agree to you using an account (Art. 8 GDPR). ${S} is not directed at children under 13, and we don't knowingly collect personal data from them. Players don't need an account; we ask young players not to use their real name as player name or in chat. If you believe a child has given us personal data, write to ${privacyEmail} and we will delete it.</p>`),
      sec("changes", "Changes", `${effective}<p>If we change this policy in a way that matters, we tell account holders by email before the change applies.</p>`),
    ].join(""),

    terms: [
      `<p>These terms apply when you use ${S}: playing games, creating an account and putting games online.</p>`,
      sec("who", "Who we are", `<p>${S} is run by ${name} (details in the <a href="/legal/imprint">Imprint</a>). Your contract for using ${S} is with us. These terms are governed by the law of ${esc(I.country)}. If you are a consumer living in another country, you keep the protection of the mandatory consumer laws of that country.</p>`),
      sec("accounts", "Accounts", ul([
        `Players don't need an account. To put games online, comment or like, you need an account. You sign in with a link we email you, or with your Google account.`,
        `You must be at least ${minAge} years old to create an account. If you are under ${consentAge}, you need the permission of a parent or guardian.`,
        `Keep access to your email account (and your Google account, if you connected it) safe; whoever can use it can sign in as you. Keep API keys and AI connections private.`,
        `One person, one account. Don't create accounts to get around limits or a block.`,
      ])),
      sec("content", "Your games and content", ul([
        `You keep all rights to the games and comments you upload. You give us a free, non-exclusive, worldwide licence to store, host, copy (for example backups and preview images), show and make them available to players, as far as needed to run ${S}. For public games this includes showing them on Discover, your profile and in game jams. The licence ends when you delete the content, apart from copies in backups until they expire.`,
        `You are responsible for your games and comments. You need the rights to everything you upload (code, images, music, fonts) and must follow the <a href="/legal/guidelines">Community Guidelines</a>. This also applies to games you built with AI tools: check that you may publish what the tool produced.`,
        `Games set to public can be found by everyone. Unlisted games can be opened by anyone with the link.`,
        `We may show the name, title and preview image of public games when we present ${S} (for example on social media). Tell us if you don't want that for your game and we'll stop.`,
      ])),
      sec("moderation", "Moderation", ul([
        `Uploads are checked automatically. Suspicious games only go online after a person has approved them.`,
        `Anyone can report a game or comment, with or without an account. If enough independent reports come in, a game can go offline automatically until we have looked at it. We decide on reports quickly, usually within a day, and tell the person who reported it, if they left an email address.`,
        `We can hide or remove content and block accounts that break these terms or the guidelines. We tell the creator by email what happened and why (statement of reasons, Art. 17 DSA).`,
        `Creators can appeal each decision in their dashboard. A person reads every appeal, and we answer by email, usually within a few days (internal complaint handling, Art. 20 DSA). You can also turn to a certified out-of-court dispute settlement body (Art. 21 DSA) or to a court.`,
      ])),
      BETA ? sec("plans", "Price and limits", ul([
        `During the beta, ${S} is free. There are fair-use limits (for example on game size and players per lobby) that keep ${S} fast for everyone; if you reach one, ${S} tells you.`,
        `We tell account holders by email at least 30 days before anything starts to cost money. Nothing you already use becomes paid without your agreement.`,
      ])) : sec("plans", "Plans, limits and payment", ul([
        `There is a free plan and a paid Pro plan. What each plan includes and its limits are listed under <a href="/#pricing">Pricing</a>. Limits keep ${S} fast and fair for everyone.`,
        `Pro is a subscription, billed monthly or yearly in advance. It renews automatically until you cancel. You can cancel at any time in your account or through Link; Pro then stays active until the end of the period you paid for.`,
        `Pro is sold through Stripe Managed Payments: the seller of record is Link (operated by Stripe), which handles payment, invoices, taxes and refunds under its own terms shown at checkout. Consumers in the EU have a 14-day right of withdrawal; details are shown at checkout.`,
        `If we raise the price, we tell you by email at least 30 days before; the new price applies from the next period, and you can cancel before then.`,
      ])),
      sec("rules", "Using the service fairly", ul([
        `Don't try to get around limits, the sandbox games run in, or moderation.`,
        `Don't use ${S} to attack, overload or spy on others, or to collect personal data or passwords.`,
        `If your game talks to outside services, you are responsible for them: tell players in the game what is sent where, don't send personal data (names, chat, IP addresses) to them without saying so, and don't track players. Never put secret API keys into a game; every player can read them.`,
      ])),
      sec("availability", "Availability and changes", `<p>${S} is in beta. We work hard to keep it running, but we can't promise it is always available, and features may change. We tell account holders by email at least 30 days before we end the service${BETA ? "" : " or remove an important feature of a paid plan"}.</p>`),
      sec("ending", "Ending", `<p>You can delete your account at any time in <a href="/account">Account</a>; your games go offline right away. ${BETA ? "" : "Deleting your account also ends a running Pro subscription right away; time already paid is not refunded, so it's best to cancel first and delete when your period ends. "}We can close accounts that seriously or repeatedly break these terms; except in serious cases, we give 14 days' notice by email. If we close an account without your fault, we refund paid time that you can no longer use.</p>`),
      sec("liability", "Liability", `<p>We are fully liable for intent and gross negligence, for injury to life, body or health, and under the German Product Liability Act. For slight negligence we are only liable if we breach an essential obligation (one that makes using ${S} possible at all and on which you may rely), and then only for the typical damage that could be foreseen. Otherwise our liability is excluded. Keep your own copies of your games; ${S} is not a backup service.</p>`),
      sec("changes", "Changes to these terms", `${effective}<p>We may change these terms if there is a good reason (for example new features or laws). We tell account holders by email at least 30 days before. If you don't object before the change applies, the new terms apply; we will point this out in the email. If you object, you can delete your account.</p>`),
    ].join(""),

    cookies: [
      `<p>${S} uses only what it needs to work. <b>No tracking, no advertising, no analytics cookies.</b> That is why you don't see a cookie banner: storing or reading information that is strictly necessary for a service you asked for needs no consent (§ 25 (2) TDDDG, Art. 5(3) ePrivacy Directive).</p>`,
      sec("cookies-list", "Cookies on the website", table(["Name", "What for", "How long"], [
        [`<code>sid</code>`, "Keeps you signed in. Only set after you sign in. HttpOnly, not readable by scripts or games.", "30 days, or until you sign out"],
        [`<code>gst</code>`, "Only while you sign in with Google: a random code that makes sure the answer from Google comes back to the same browser. Deleted right after.", "10 minutes"],
        [`<code>asid</code>`, "Only for admins: remembers the admin's own session while they look at the site as a test user.", "24 hours"],
      ])),
      sec("storage", "Storage in your browser", table(["Key", "Where", "What for", "How long"], [
        [`<code>mp_name</code>`, `Games (sandboxed)`, "Would remember the player name you typed. Games run in a sandbox where browsers block storage, so in practice nothing is saved.", "Not saved"],
        [`<code>ui-toast</code>`, `Website (session storage)`, "Shows a short message after a page reload (e.g. \"You're signed out\").", "Removed right after it is shown"],
        [`<code>ref</code>`, `Website (session storage)`, "Remembers which game brought you here (\"Make your own\" or \"Hosted with\"), so we can count it once when you create an account. No personal data.", "Until you close the tab"],
        [`<code>new-html</code>`, `Website`, "Keeps a game you are pasting as a draft, so it isn't lost on reload.", "Until the game is online or you clear it"],
        [`<code>ui-banner-closed</code>`, `Website`, "Remembers which announcement banners you closed, so they stay closed.", "Until there is a new announcement or you clear it"],
      ])),
      BETA ? "" : sec("payments", "Checkout", `<p>When you buy Pro, you go to a checkout page run by Stripe/Link. That page sets its own cookies for payment and fraud prevention, described in the <a href="https://stripe.com/cookie-settings" target="_blank" rel="noopener">Stripe cookie policy</a>.</p>`),
      sec("games", "Games", `<p>Games are made by their creators and run on ${games}. They run in a sandbox: they can't read ${S} cookies and can't set cookies or use storage in your browser. They may load images, fonts or scripts from public content networks (CDNs) and talk to outside services the creator chose; those can see your IP address. The game's page lists the outside services we found in its code.</p>`),
    ].join(""),

    guidelines: [
      `<p>${S} is for games people make and play together, often with friends, classmates or family. Many players are young. Please keep games and comments fair, safe and friendly.</p>`,
      sec("not-allowed", "Not allowed", ul([
        `Anything illegal, and any sexual content involving minors. We report this to the authorities.`,
        `Pornography or sexually explicit content.`,
        `Hate, harassment, threats or bullying, including against real, named people.`,
        `Glorifying violence, terrorism or self-harm.`,
        `Malware, phishing, fake sign-in pages, crypto mining, IP loggers, hidden tracking, or anything that tries to break out of the game sandbox.`,
        `Collecting personal data (real names, addresses, phone numbers, passwords) from players.`,
        `Pretending to be someone else, or another company or brand.`,
        `Content you don't have the rights to (for example copied games, characters, music or images).`,
        `Spam, scams and misleading games.`,
        `Gambling with real money or anything that can be exchanged for money, and loot boxes or other paid chance mechanics.`,
      ])),
      sec("age", "Keep it suitable for everyone", `<p>Anyone can open a public game, including teenagers. Cartoon or fantasy violence, mild horror and mild language are fine. Realistic gore, strong horror and crude content are not. If you're not sure, keep the game unlisted and share the link only with people you know.</p>`),
      sec("chat", "Chat, names and comments", `<p>Be kind. Game hosts can remove and ban players from their room. Bad words are filtered automatically, but the filter doesn't catch everything. Please report what it misses. Don't share personal information in chat.</p>`),
      sec("report", "How to report", `<p>Use <b>Report</b> in the bar at the bottom of every game, the report button on comments, or the <a href="/report">report form</a>. You don't need an account. Reports from signed-in people count more. When several independent reports come in, a game goes offline automatically until a person has checked it. We look at reports quickly, usually within a day.</p>
<p>Authorities and urgent cases: ${dsaEmail} (point of contact under the Digital Services Act, English or German).</p>`),
      sec("consequences", "What happens if rules are broken", `<p>We can hide comments, take games offline and block accounts. The creator is told why by email and can appeal each decision in their dashboard. A person reads every appeal.</p>`),
    ].join(""),
  };
}

function createLegal({ siteName = "Hostjam", gamesOrigin = "", info = legalInfo({}) } = {}) {
  let gamesHost = "";
  try { gamesHost = gamesOrigin ? new URL(gamesOrigin).host : ""; } catch { gamesHost = ""; }
  const B = bodies({ site: siteName, gamesHost, info });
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
      const draft = open ? `<div class="legal-draft" role="note"><b>Draft.</b> This page isn't final yet. Highlighted parts are still missing.</div>` : "";
      return `<div class="wrap narrow legal"><nav class="legal-nav" aria-label="Legal pages">${nav}</nav><h1>${esc(m.title)}</h1>${draft}<div class="legal-body">${B[slug]}</div></div>`;
    },
    index() {
      const cards = ORDER.map(s => `<a class="card legal-card" href="/legal/${s}"><h2>${META[s].title}</h2><p class="muted">${esc(sub(META[s].description))}</p></a>`).join("");
      return `<div class="wrap narrow legal"><h1>Legal</h1><div class="legal-list">${cards}</div></div>`;
    },
  };
}

module.exports = { createLegal, legalInfo, checkLegalEnv, ORDER };
