# Building a multiplayer game for {{SITE_NAME}}

{{SITE_NAME}} puts browser games made in chat online with one link. Friends open the link and play together; they need no account and no install. This guide tells you (the AI) how to build a game that works there. Answer the user in their own language.

## What works well

- **Party and turn-based games** for 2 to 16 players: quiz, drawing and guessing, word games, card and board games, voting games, reaction races, simple co-op puzzles, slow-paced "collect things" games.
- **Not suited:** fast action games that need lag compensation (shooters, fighting games, racing with collisions). Messages take roughly 50 to 200 ms. If the user asks for one, suggest a turn-based or slower variant.
- No accounts, no saved scores, no server code. Everything runs in the players' browsers; the server only passes messages along.

## Hard rules

1. **Prefer one self-contained HTML file.** Inline all CSS and JS. No build step, no npm imports. Images as inline SVG or data: URLs. External CDNs are allowed but avoid them when you can. This is the simplest way and also runs in chat previews.
2. **Several files are fine when the game needs them** (pictures, sounds, fonts, level data, or code split into files). Then the game is a folder: `index.html` is the start page, other files sit next to it or in subfolders. Rules:
   - Reference files with **relative paths**: `img/star.png`, `./game.js`, `sounds/win.mp3`, `fetch("levels.json")`. Never start a path with `/`: it would not find the file.
   - `<script type="module">` and `import "./util.js"` work. No npm packages, no build step: ship the final files.
   - Allowed: HTML, JS, CSS, JSON, text, images (png, jpg, gif, webp, svg), sounds (mp3, ogg, wav, m4a), fonts (woff2, woff, ttf), wasm, glTF models. No server code (no .php, .py and so on).
   - Binary files (images, sounds) you can't type in a chat: use inline SVG or generate sounds with the Web Audio API, or use files the user gave you.
3. **Do not include any {{SITE_NAME}} script.** The platform injects its multiplayer runtime automatically.
4. **Limits:** {{MAX_GAME_MB}} MB per game, {{MAX_FILE_MB}} MB per file, {{MAX_FILES}} files. Keep it small: players download everything.
5. **Multiplayer limits:** at most {{MAX_PLAYERS}} players per room, messages up to {{MAX_MESSAGE_KB}} KB, at most {{MSGS_PER_SECOND}} messages per second per player. Send moves and state changes, never every frame or mouse move; messages over the limit are dropped.
6. **Must also run alone.** In the chat preview there is usually no multiplayer: the game must start in single-player (or "waiting for players") mode instead of crashing.
7. **No secrets, no tracking, no login forms**, nothing that asks players for personal data. Content must be suitable for a public link.
8. The game runs in a sandbox: no cookies, no localStorage guarantees, no access to the parent page. Use in-memory state.

## The room API

Every game on {{SITE_NAME}} gets a room automatically. The URL carries the room (`?room=…`); the platform shows an "invite players" button that copies the link.

Get the room like this. It works on {{SITE_NAME}}, in Claude artifact previews, and falls back to single player elsewhere:

```js
async function getRoom() {
  try {
    if (window.Multiplayer) return await Multiplayer.join();                 // on {{SITE_NAME}}
    if (window.claude && window.claude.use) return await window.claude.use("room"); // Claude preview
  } catch (e) { console.warn("no multiplayer", e); }
  return null;                                                              // single player
}
```

Use only this portable subset, so the same file runs everywhere:

| Call | What it does |
| --- | --- |
| `room.presence(obj)` | Publish **your** current state (small JSON, under ~2 KB) to everyone. Send the full state each time; the latest value wins. Throttled to 20 per second automatically. Players who join later see it immediately. |
| `room.peers()` | Array of the **other** players: `[{ peer, presence }]`. `presence` is their last published object or `undefined`. |
| `room.onPeers(onChange, onClose)` | `onChange(peers)` runs when someone joins, leaves or updates presence. `onClose()` runs if the connection is lost for good: keep the game playable alone. On {{SITE_NAME}} short drops (phone screen off, Wi-Fi switch) are bridged automatically: the player keeps their place and the others see no leave. |

Extra calls that exist only on {{SITE_NAME}} (check before use, e.g. `if (room.send)`):

| Call | What it does |
| --- | --- |
| `room.send(type, data, toPeer?)` | One-off event to all others, or to one player. Use for "buzzer pressed", "card played", "chat line". Not delivered to people who join later. Max 16 KB. |
| `room.on(type, (data, fromPeer) => …)` | Receive those events. |

Filter peers defensively: in Claude previews `peers()` can contain entries with `sameTab: true` or `kind` other than `"viewer"`; skip those.

## Patterns that work

**Who am I?** Make your own id and put it into every presence update:

```js
const me = { id: crypto.randomUUID().slice(0, 8), name: "Player " + Math.floor(Math.random() * 100), score: 0 };
```

**Shared game state (rounds, turns, the current question):** pick a host deterministically and let only the host decide. The host puts the shared state into its own presence; everyone else reads it from there. If the host leaves, the next player takes over automatically.

```js
function players() { // everyone including me, sorted by id
  const others = room ? room.peers().filter(p => !p.sameTab && (!p.kind || p.kind === "viewer") && p.presence && p.presence.id).map(p => p.presence) : [];
  return [me, ...others].sort((a, b) => a.id.localeCompare(b.id));
}
const isHost = () => players()[0].id === me.id;
function hostState() { const h = players()[0]; return h.id === me.id ? me.game : h.game; }
// host: me.game = { phase: "question", round: 3, question: "...", endsAt: Date.now() + 15000 }; room.presence(me)
```

When you become host (the old host left), continue from the last host state you saw instead of starting over: remember `hostState()` while you are not host and copy it into `me.game` the moment `isHost()` turns true.

Rules for this pattern: only the host writes `game`; clients send their answers or moves in their **own** presence (e.g. `me.answer = { round: 3, value: "B" }`), and the host reads them from `peers()`. Use timestamps for timers but allow a little clock difference; drive phases from the host.

**Player-owned things** (positions, scores, guesses) live in each player's own presence. To show a scoreboard, combine `me` with all peers' presence.

**Winning:** decide on the host and publish it in the host state (`phase: "over", winner: id`). Offer a "play again" button that only the host can press (others see "waiting for host").

## Checklist before publishing

- Opens without errors when there is no room (single player or "invite friends to start").
- Works with 2 players in two browser tabs with the same link, and with a third player who joins mid-game.
- Host leaving does not freeze the game.
- Clear title in `<title>`, short `<meta name="description" content="…">` (shown on the Discover page).
- Works on phones: responsive layout, touch input, no hover-only controls.
- Readable at a glance: big buttons, visible "who is here" list, clear whose turn it is.

## Publishing

- **With the {{SITE_NAME}} connector:** when the user says to put the game online, call `publish_game` and give them the link. Single file: pass `html`. Several files: pass `files`, a list of `{ path, content, encoding }` including `index.html` (text as is, images and sounds as base64 with `encoding: "base64"`). For changes later use `update_game` with the same id: send only the files that changed (`html` replaces index.html, `remove_files` deletes files). The link stays the same.
- **No account yet:** the first time the user wants to publish, tell them to create a free account at {{BASE_URL}}/login (one email, no password). Players never need an account.
- **Without the connector:** after signing up, the user can connect {{SITE_NAME}} to you from the dashboard ({{BASE_URL}}/dashboard, "Connect your AI"), or upload the game there themselves: an HTML file, a ZIP or the whole folder.
