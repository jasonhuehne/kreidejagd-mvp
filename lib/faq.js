// FAQ auf der Startseite: dieselben Fragen als sichtbares Akkordeon (details/summary) und als
// FAQPage-Schema (JSON-LD) für Suchmaschinen. Zahlen kommen nur aus lib/limits.js, damit
// Antworten und Planvergleich nie auseinanderlaufen. Fakten: Projektnotiz nutzer-regeln*.md.
"use strict";

const { PLANS } = require("./limits");

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const size = (b) => (b >= 1024 ** 3 ? `${Math.round(b / 1024 ** 3)} GB` : `${Math.round(b / 1024 ** 2)} MB`);

// Antworten als kleine Absätze; [Text](/pfad) wird zu einem Link (nur interne Pfade)
// beta (lib/beta.js): keine Pläne, keine Preise, keine Zahlen zu Grenzen
function items(site, price, beta) {
  const f = PLANS.free, p = PLANS.pro;
  const plans = beta ? [
    {
      q: `Is ${site} free?`,
      a: [
        `Yes. During the beta everything is free: hosting, lobby, chat, leaderboard and moderation. You need a free account to publish games. Your players never need one.`,
      ],
    },
    {
      q: "How many players can play together?",
      a: [
        `Enough for a real party round, and several lobbies of the same game can run at the same time. You can set the number of players per lobby in your game's settings.`,
        `Friends join with your link or a 5-letter room code. Party games can also use a TV or laptop as the big screen while everyone plays on their phone.`,
      ],
    },
  ] : [
    {
      q: `Is ${site} free?`,
      a: [
        `Yes. The Free plan costs nothing: up to ${f.hosting.maxGamesPerUser} games, ${size(f.hosting.maxAccountBytes)} of storage, lobby, chat, leaderboard and moderation included. You need a free account to publish games. Your players never need one.`,
      ],
    },
    {
      q: "What's the difference between Free and Pro?",
      a: [
        `Pro (${price}) gives you up to ${p.relay.maxPlayersPerRoom} players per lobby instead of ${f.relay.maxPlayersPerRoom}, up to ${p.relay.maxRoomsPerGame} lobbies per game at once instead of ${f.relay.maxRoomsPerGame}, ${p.hosting.maxGamesPerUser} games and ${size(p.hosting.maxAccountBytes)} of storage.`,
        `You also get your own game address, private games, no ${site} banner in your games, a Boost on Discover and stats for your games. See the [full comparison](#pricing).`,
      ],
    },
    {
      q: "How many players can play together?",
      a: [
        `On Free, up to ${f.relay.maxPlayersPerRoom} players per lobby and ${f.relay.maxRoomsPerGame} lobbies of the same game at the same time. On Pro, up to ${p.relay.maxPlayersPerRoom} per lobby.`,
        `Friends join with your link or a 5-letter room code. Party games can also use a TV or laptop as the big screen while everyone plays on their phone.`,
      ],
    },
  ];
  return [
    {
      q: "How do I put a multiplayer game I made with ChatGPT, Claude or Gemini online?",
      a: [
        `Connect ${site} to your AI chat once. After that, just say “put it online” and your AI sends you a link your friends can open to play together. Saying “update it” later keeps the same link.`,
        `No connector? Save the game from your chat and [upload the HTML file, a ZIP or a whole folder](/publish). The start file has to be called index.html.`,
      ],
    },
    ...plans,
    {
      q: "Do players need an account or an app?",
      a: [
        `No. Players just open the link in their browser, on a phone or a computer. Nothing to install, no sign-up. An account is only needed to publish games, like them or write comments.`,
      ],
    },
    {
      q: "What kinds of games work best?",
      a: [
        `Party games, quizzes, drawing and guessing games, card and board games, turn-based games and casual games. Single-player games with a leaderboard work too.`,
        `Fast action games that need split-second sync, like shooters or racing games, are not a good fit. Most players open your link on a phone, so tap controls work best. Games run in the players' browsers: there's no server code of your own.`,
      ],
    },
    {
      q: "How do I test my multiplayer game before I share it?",
      a: [
        `The preview in your AI chat only runs your game alone. Put it online, then open your game's edit page and click “Test with 3 players” under Test & errors: your game opens several times side by side, and each window is a real player.`,
        `Errors that happen on players' devices show up there too. Copy one into your chat and ask your AI to fix it. If your AI is connected, just ask it for a test link.`,
      ],
    },
    {
      q: "Can my game save progress between visits?",
      a: [
        `Not reliably. Games run in a safe sandbox, and browsers may clear what a game stores. While a lobby is open, everyone shares the game's state, so a match survives a reload or a short drop. For scores that last, use the leaderboard.`,
      ],
    },
    {
      q: "Can players cheat on the leaderboard?",
      a: [
        `Scores are only saved from the running game, each one once, so simple fakes sent with a script are refused. In your game's Game settings you can also refuse scores outside a sensible range or faster than a set number of points per second. Unusually high scores are marked under "Scores so far" on the game's edit page, where you can remove single scores or reset the whole list.`,
        `For the most protection, let the server count: the game only reports events like "star caught" and you set the points per event, with limits per second and per round, under "Points per event". Then a made-up score sent from the browser doesn't count.`,
        `Events still come from the player's browser, so someone who really knows how can fake some within your limits. Don't promise real prizes for leaderboard places.`,
      ],
    },
    beta ? null : {
      q: "Can my game have its own address?",
      a: [
        `With Pro you pick a name for your game's link, like “star-catch”, instead of a random code. Names use 3 to 30 lowercase letters, numbers or dashes. The original link keeps working too. On Free, every game gets a random link that never changes.`,
      ],
    },
    {
      q: `Is ${site} safe? How is it moderated?`,
      a: [
        `Every upload is checked automatically, and anything suspicious waits for review before it goes online. Games run in a sandbox, so they can't touch your account. Chat and player names are filtered for insults, and links are removed from chat.`,
        `Every game has a Report button. The host of a lobby can remove, mute or lock out players. Our [guidelines](/legal/guidelines) keep games suitable for all ages.`,
      ],
    },
    {
      q: "Can my game use other websites or APIs?",
      a: [
        `Yes. Your game can talk to other services, as long as they use https:// (or wss://) and allow requests from any website. The game page tells players which outside services a game talks to.`,
        `Never put secret API keys in your game: every player can read them. Keep those on your own server.`,
      ],
    },
    {
      q: "Can I use the SDK or the API with my own code?",
      a: [
        `Yes. Every game hosted on ${site} gets the multiplayer SDK automatically: rooms, players, messages, shared state, plus a ready-made lobby, chat and leaderboard. You can also upload from scripts with the REST API. Everything is in the [developer docs](/developers).`,
      ],
    },
  ].filter(Boolean);
}

const linkify = (s) => esc(s).replace(/\[([^\]]+)\]\(((?:\/|#)[^)\s]*)\)/g, (m, t, href) => `<a href="${href}">${t}</a>`);
const plain = (s) => s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");

// Sichtbares Akkordeon + JSON-LD; JSON-LD bekommt nur reinen Text (gleicher Inhalt wie sichtbar)
function render({ site, price, beta = false }) {
  const list = items(site, price, beta);
  const html = list.map(({ q, a }) => `<details class="faq-item"><summary><h3>${esc(q)}</h3></summary><div class="faq-a"><div>${a.map((p) => `<p>${linkify(p)}</p>`).join("")}</div></div></details>`).join("\n");
  const ld = { "@context": "https://schema.org", "@type": "FAQPage",
    mainEntity: list.map(({ q, a }) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a.map(plain).join(" ") } })) };
  // "<" maskieren, damit kein </script> im Text das Skript beendet
  const jsonld = `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, "\\u003c")}</script>`;
  return { html, jsonld, items: list };
}

module.exports = { render };
