// FAQ auf der Startseite: dieselben Fragen als sichtbares Akkordeon (details/summary) und als
// FAQPage-Schema (JSON-LD) für Suchmaschinen. Zahlen kommen nur aus lib/limits.js, damit
// Antworten und Planvergleich nie auseinanderlaufen. Fakten: Projektnotiz nutzer-regeln*.md.
"use strict";

const { PLANS } = require("./limits");

const { esc } = require("./html");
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
        `Enough for a real party round, and several lobbies of the same game can run at once. Friends join with your link or a 5-letter room code, and a TV can be the big screen while everyone plays on their phone.`,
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
        `On Free, up to ${f.relay.maxPlayersPerRoom} players per lobby and ${f.relay.maxRoomsPerGame} lobbies of the same game at once. On Pro, up to ${p.relay.maxPlayersPerRoom} per lobby. Friends join with your link or a 5-letter room code.`,
      ],
    },
  ];
  // Jason 2026-12-19: weniger Fragen, kürzere Antworten. Grenzen stehen gesammelt in einer Frage.
  return [
    {
      q: "How do I put my game online?",
      a: [
        `Connect ${site} to your AI chat once (Claude, ChatGPT or Gemini). Then just say “put it online” and you get a link. Say “update it” later and the link stays the same.`,
        `No connector? [Upload the HTML file, a ZIP or a folder](/publish). The start file has to be called index.html.`,
      ],
    },
    ...plans,
    {
      q: "Do players need an account or an app?",
      a: [
        `No. Players open the link in their browser, on a phone or a computer. Nothing to install, no sign-up. You only need an account to publish games, like them or comment.`,
      ],
    },
    {
      q: "What kinds of games work best?",
      a: [
        `Party games, quizzes, drawing and guessing games, card and board games, turn-based and casual games. Single-player games with a leaderboard work too. Most players use a phone, so tap controls work best.`,
      ],
    },
    {
      q: "How do I test my multiplayer game before I share it?",
      a: [
        `The preview in your AI chat only runs your game alone. Put it online, open your game's edit page and click “Test with 3 players”: your game opens several times side by side, each window a real player. Errors from players' devices show up there too.`,
      ],
    },
    {
      q: "What can't my game do yet? Can it save progress?",
      a: [
        `Saving progress between visits isn't reliable: browsers may clear what a game stores. For scores that last, use the leaderboard. Its scores are checked, but someone who really knows how can still fake some, so don't promise real prizes.`,
        `Games run in the players' browsers, so there's no server code of your own. Fast action games like shooters or racing games are not a good fit.`,
      ],
    },
    {
      q: `Is ${site} safe?`,
      a: [
        `Every upload is checked, and anything suspicious waits for review. Games run in a sandbox, chat and names are filtered, and every game has a Report button. Our [guidelines](/legal/guidelines) keep games suitable for all ages.`,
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
