# Building a multiplayer game for {{SITE_NAME}}

_Guide version {{VERSION}}. If you read an older copy of this guide earlier (or one saved in a project), this one replaces it._
{{ACCOUNT_NOTE}}

{{SITE_NAME}} puts browser games made in chat online with one link. Friends open the link and play together; they need no account and no install. This guide tells you (the AI) how to build a game that works there. Answer the user in their own language.

## What works well

- **Party and turn-based games** for 2 to {{MAX_PLAYERS}} players per lobby{{UPGRADE: (more on Pro)}}: quiz, drawing and guessing, word games, card and board games, voting games, reaction races, simple co-op puzzles, slow-paced "collect things" games.
- **Not suited:** fast action games that need lag compensation (shooters, fighting games, racing with collisions). Messages take roughly 50 to 200 ms. If the user asks for one, suggest a turn-based or slower variant.
- No accounts for players, no server code. Game logic runs in the players' browsers (usually on the host); the server passes messages along and keeps the shared room state, chat and lobby rules.

## Hard rules

1. **Prefer one self-contained HTML file.** Inline all CSS and JS. No build step, no npm imports. Images as inline SVG or data: URLs. External CDNs are allowed but avoid them when you can. This is the simplest way and also runs in chat previews.
2. **Several files are fine when the game needs them** (pictures, sounds, fonts, level data, or code split into files). Then the game is a folder: `index.html` is the start page, other files sit next to it or in subfolders. Rules:
   - Reference files with **relative paths**: `img/star.png`, `./game.js`, `sounds/win.mp3`, `fetch("levels.json")`. Never start a path with `/`: it would not find the file.
   - `<script type="module">` and `import "./util.js"` work. No npm packages, no build step: ship the final files.
   - Allowed: HTML, JS, CSS, JSON, text, images (png, jpg, gif, webp, svg), sounds (mp3, ogg, wav, m4a), fonts (woff2, woff, ttf), wasm, glTF models. No server code (no .php, .py and so on).
   - Binary files (images, sounds) you can't type in a chat: use inline SVG or generate sounds with the Web Audio API, or use files the user gave you.
3. **Do not include any {{SITE_NAME}} script.** The platform injects its multiplayer runtime automatically.
4. **Limits:** multiplayer games up to {{MAX_GAME_MB}} MB, {{MAX_FILE_MB}} MB per file, {{MAX_FILES}} files. Singleplayer games (no room, no lobby; a leaderboard is fine) up to {{SP_GAME_MB}} MB, {{SP_FILE_MB}} MB per file, {{SP_FILES}} files. The platform detects the type from the code. Keep it small: players download everything.
5. **Multiplayer limits:** at most {{MAX_PLAYERS}} players per room, messages up to {{MAX_MESSAGE_KB}} KB, at most {{MSGS_PER_SECOND}} messages per second per player. Send moves and state changes, never every frame or mouse move; messages over the limit are dropped (the browser console says which limit).
6. **Outside APIs are allowed, over https/wss only.** A game may call other servers with `fetch`, `WebSocket` or `EventSource` (AI APIs, Firebase, your own backend, public data APIs) as long as the address starts with `https://` or `wss://`; `http://` and `ws://` are blocked by the browser. The server must allow cross-origin requests (CORS) from any origin, because games run in a sandbox whose origin is `null`. Calls to {{SITE_NAME}}'s own website and API from a game are refused. For multiplayer, use `window.Multiplayer` (rooms, lobby, chat, leaderboard, moderation come with it): a game whose own files never call `Multiplayer.join()`, `Multiplayer.lobby()` or `window.claude.use("room")` is published as singleplayer and gets no {{SITE_NAME}} room. The game page lists the outside servers found in the code, so players know where their data goes.
7. **Must also run alone.** In the chat preview there is usually no multiplayer: the game must start in single-player (or "waiting for players") mode instead of crashing.
8. **No secret keys in the game.** Every player can read the game's code. Never put API keys or tokens (OpenAI, Anthropic, Gemini, Stripe secret keys, Discord webhooks, Supabase service_role) into the files: anyone could use them at the user's cost. The upload warns when it finds one. Use a key that is meant to be public (for example a Firebase web config), or call the paid API through the user's own small server. **No tracking, no login forms**, nothing that asks players for passwords or personal data; don't send players' names, chat or IP addresses to outside servers unless the game clearly says so. Content must be suitable for a public link.
9. The game runs in a sandbox: no cookies, no localStorage guarantees, no access to the parent page. Use in-memory state.

## Starter template (start here)

Unless the user wants something very different, **start from this template and change the game part**. It already has the right structure:

- On {{SITE_NAME}} the platform injects `window.Multiplayer`: the game shows the ready-made lobby, the host starts, the shared state drives the rounds, and every player's result goes to the leaderboard at the end.
- In the chat preview `window.Multiplayer` does not exist. The template then runs **solo** and shows a small note that lobby, multiplayer and leaderboard switch on once the game is online. Tell the user the same: the preview is for trying the game alone; to play together, put it online.
- Only the host changes `room.state`, always with **one** `setState` per step (state updates arrive a moment later, so never read `room.state` right after writing it). Other players send their moves to the host with `room.send`.

Keep the `MP`/`room`/`S()`/`setS()` skeleton and the start block at the bottom; replace the rules, drawing and controls. Remove the leaderboard lines if the game has no scores worth keeping, add `Multiplayer.chatBox(room)` only if players need to talk.

```html
{{TEMPLATE}}
```

## The room API

Every game on {{SITE_NAME}} gets rooms automatically. Opening the plain game link puts everyone into the game's **default lobby**. A game can open extra lobbies with their own code (`Multiplayer.join({ newRoom: true })`, the URL then carries `?room=KXQPA`); how many lobbies a game may have at once depends on the creator's plan ({{MAX_ROOMS}} {{PLAN_FOR}}). The platform shows an "invite players" button that copies the right link.

### Pick only the building blocks the game needs

The platform offers building blocks. **Use only the ones this game needs**; each one costs players bandwidth and the server memory, and every block has hard limits the server enforces.

| Block | Use it when | Calls |
| --- | --- | --- |
| **Core** (always) | any multiplayer game | `join`, `presence`, `peers`, `onPeers`, `send`, `on` |
| **Host** | someone must decide (start rounds, pick questions, judge answers) | `room.host`, `room.isHost`, `room.onHost`, `room.setHost` |
| **Shared state** | rounds, turns, scores, the current question, a board | `room.state`, `room.setState`, `room.onState` |
| **Lobby screen** | players gather first, then the host starts | `Multiplayer.lobby({...})` |
| **Lobby rules** | max players, no joining mid-game | `room.setLobby({ maxPlayers, locked, started })` |
| **Chat** | players should talk (word games, social games) | `room.chat.send`, `room.chat.onMessage`, or `Multiplayer.chatBox(room)` |
| **Moderation** | any game with chat or strangers | `room.kick(peer)`, `room.mute(peer)` (host only) |
| **Leaderboard** | scores worth keeping between sessions (high scores, best times) | `Multiplayer.leaderboard(board)`, `Multiplayer.leaderboardBox(board)` |
| **Screen + phones** | one shared screen (TV, laptop) shows the game, everyone plays on their phone (party style) | `Multiplayer.join({ as: "screen" })`, `room.isScreen`, `room.players()`, `room.code`, `room.joinPage`, `room.qrUrl` |
| **Timers** | answer time, drawing time, countdowns the same for everyone | `room.startTimer(name, s)`, `room.timeLeft(name)`, `room.onTimer(fn)`, `room.now()` |
| **Secret info** | roles (spy, impostor), hidden words, cards in hand | `room.setSecret(peer, data)` (host), `room.secret`, `room.onSecret(fn)` |
| **Submissions & votes** | everyone answers/draws/votes, nobody sees the others until the reveal | `room.submit(key, v)`, `room.vote(key, choice)`, `room.waitingFor(key)`, `room.reveal(key)`, `room.tally(key)` |
| **Spectators** | people should watch without playing (streams, full or running rooms) | `Multiplayer.join({ as: "spectator" })`, `room.isSpectator`, `room.spectators()` |
| **Teams** | team games (red vs. blue) | `room.teamNames()`, `room.joinTeam(t)`, `room.setTeam(peer, t)`, `room.makeTeams()`, `room.teams()`, `room.teamOf(peer)` |
| **Turn order** | one player after the other (board games, drawing, storytelling) | `room.setTurnOrder()`, `room.turn`, `room.isMyTurn`, `room.nextTurn()`, `room.onTurn(fn)` |
| **Shared random** | the same "random" deck, dice or questions on every device | `room.newSeed()`, `room.random(label)`, `room.shuffle(array, label)` |

A reaction game needs only the core. A quiz needs host + shared state + lobby. A party game on a TV with phones as controllers needs screen + host + shared state, usually also timers and submissions. Don't add chat to a game that doesn't need it.

Names and titles are checked for insults on the server (player names, leaderboard names, the game title, the own address); harmless words pass. Don't put insults into a game's `<title>` or default names, or the upload is refused.

{{SITE_NAME}} reads the game's code on every upload to see which blocks it uses. Shared state, chat, the leaderboard, secret info and submissions only work for games whose HTML/JS files contain the calls (`setState`/`onState`, `chatBox`/`room.chat.send`, `Multiplayer.leaderboard`/`leaderboardBox`, `setSecret`/`onSecret`, `room.submit("key", …)`/`vote`/`onSubmit`/`waitingFor`; timers, teams, turn order and `newSeed` count as shared state), and the game's edit page offers "Game settings" only for the blocks the game uses. So write these calls out plainly, don't build their names from strings, and when you add a block later, upload the new version.

### Getting the room

Works on {{SITE_NAME}}, in Claude artifact previews, and falls back to single player elsewhere:

```js
async function getRoom() {
  try {
    if (window.Multiplayer) return await Multiplayer.join();                 // on {{SITE_NAME}}
    if (window.claude && window.claude.use) return await window.claude.use("room"); // Claude preview
  } catch (e) { console.warn("no multiplayer", e); }
  return null;                                                              // single player
}
```

With a lobby screen instead (on {{SITE_NAME}} only):

```js
const room = await Multiplayer.lobby({
  title: "Quiz Night", minPlayers: 2, maxPlayers: 8,   // maxPlayers is capped by the platform limit
  onStart: (room) => startGame(room),                 // runs for everyone each time the host presses Start
});
// After the game: the host sends everyone back to the lobby
if (room.isHost) room.setLobby({ started: false, locked: false });
```

The lobby shows the room code, an invite link, the players with names, a name field, host controls (make host, mute, remove, lock) and a Start button for the host. Start locks the room by default (`lockOnStart: false` to allow joining mid-game). If the room is full or already started, new players see a message and a "Start a new room" button. `Multiplayer.lobby` rejects only when there is no connection at all: then fall back to single player.

### Core calls (portable: also in Claude previews)

| Call | What it does |
| --- | --- |
| `room.presence(obj)` | Publish **your** current state (small JSON, under {{MAX_PRESENCE_KB}} KB) to everyone. Send the full state each time; the latest value wins. Throttled to 20 per second automatically. Players who join later see it immediately. |
| `room.peers()` | Array of the **other** players: `[{ peer, name, presence }]`. `presence` is their last published object or `undefined`. |
| `room.onPeers(onChange, onClose)` | `onChange(peers)` runs when someone joins, leaves, renames or updates presence. `onClose(reason)` runs if the connection is lost for good (`reason` can be `"kicked"`): keep the game playable alone. Short drops (phone screen off) are bridged automatically. |

### Calls that exist only on {{SITE_NAME}} (check first, e.g. `if (room.setState)`)

| Call | What it does |
| --- | --- |
| `room.send(type, data, toPeer?)` | One-off event to all others, or to one player. For "buzzer pressed", "card played". Not delivered to people who join later. |
| `room.on(type, (data, fromPeer) => …)` | Receive those events. |
| `room.me` | `{ id, name }` of this player. `room.setName("Lea")` renames (filtered, max 24 characters). |
| `room.code` | Short room code to read out loud or type on a phone. |
| `room.singleRoom` | `true` when the game may have only one room: everyone who opens the link lands in the same room, there is no code to share. |
| `Multiplayer.join({ newRoom: true })` / `join({ code })` | Open an extra lobby with a new code / join one by code. Refused with `err.code === "rooms_full"` when the game already has its maximum number of lobbies. |
| `room.host` / `room.isHost` / `room.onHost(id => …)` | The server picks exactly one host (the first player). When the host leaves for good, the next player becomes host automatically. `room.setHost(peer)` hands it over (host only). |
| `room.state` | Shared object, the same for everyone, read only. New and returning players get it immediately. |
| `room.setState({ key: value })` | Change single top-level keys (`null` deletes a key). Everyone, including you, gets the change in the same order. Max {{STATE_KB}} KB in total; bigger changes are refused. |
| `room.onState((state, changes, fromPeer) => …)` | Runs after every change. |
| `room.lobby` / `room.onLobby(fn)` / `room.setLobby({...})` | `{ maxPlayers, locked, started }`. Host only. `locked`: no new players (returning players still get back in). |
| `room.settings` | The creator's Game settings: `{ players: { min, max }, join, afterStart, chat, kidSafe, slowMode, reconnect, hostKick, hostMute, teams: { count, pick, balance }, watchers, spectatorChat, roundTime, turnTime, screens, fixed }`. The server enforces them. Read player counts, team count and chat mode from here instead of hard-coding them; `null` in the chat preview. `room.teamNames()` / `room.makeTeams()` without names use `teams.count`; `room.startTimer("round")` without seconds uses `roundTime`; with `turnTime` set, the host's game moves on to the next turn automatically (timer `"turn"`). |
| `room.kick(peer)` / `room.mute(peer, on)` | Host only. Kicked players are out of this room; muted players can't chat. |
| `room.onError(e => …)` | Errors from the server, e.g. `{ code: "name_not_allowed" }` when a player picks an insulting name (the name stays as it was; the ready-made lobby shows a hint). |
| `room.chat.send(text)` / `room.chat.onMessage(m => …)` / `room.chat.messages()` | Chat. `m = { id, from, name, text, at }`, or `{ system: true, text }` for notices like "you are muted". Links are removed and insults are replaced with `***` on the server. New players see the last messages. |
| `Multiplayer.chatBox(room)` | Ready-made small chat window (bottom left, collapsible, with a "report" link per message). The platform also shows a small badge in the bottom right corner. Keep about 64 px free at the bottom of the page (e.g. `padding-bottom`) so neither covers a button on a phone. |

### Exact behavior (edge cases)

All types are in {{BASE_URL}}/multiplayer.d.ts (TypeScript declarations for `window.Multiplayer` and the room; read it when unsure about a signature).

- **`room.peers()` never contains you; `room.players()` does** (your entry has `me: true`). Screens and spectators are in `peers()`, not in `players()`.
- **`room.send(type, data)` without a target goes to everyone except you.** With a target (`room.send(type, data, id)`) it goes only to that player, and that may be you: the host sending to `room.host` receives its own message via `room.on`, after a round trip. So the host can run "host logic" for its own moves the same way as for everyone else's.
- **`room.onSubmit` fires for everyone, the sender and the host included**, after a round trip. The host sees every value; others get `value === undefined` until `room.reveal(key)`.
- **`room.setState` applies locally right away:** `room.state` and `onState` update on your device immediately, then everyone (you again included) gets the change in the server's order. So `room.newSeed(); room.random("deck")` on the host already uses the new seed; other devices use it once the state arrives (react in `onState`).
- **`Multiplayer.orientation(null)`** switches the orientation hint off (so does calling the function it returns). Only `"landscape"` and `"portrait"` turn it on; anything else, e.g. `"any"`, turns it off.
- **Features are found by reading the code** (e.g. `room.setState(`, `Multiplayer.leaderboard(`). Only found features get Game settings and are served (an unused leaderboard is refused). If the game calls the API indirectly (`Multiplayer[name]`, destructuring, generated names), declare what it uses in index.html: `<meta name="multiplayer-uses" content="lobby, chat, leaderboard, state, host, moderation, screen, spectate, teams, turns, timer, secret, submit">` (only the ones you need). `publish_game` lists what it found and warns about indirect or unknown calls.

### Party games: one screen, phones as controllers (on {{SITE_NAME}} only)

The big screen opens the room with `as: "screen"`. It is **not a player** (not in `room.players()`, doesn't count towards the player limit, may join a locked room) and becomes the **host**. Players open {{BASE_URL}}/join on their phone and type the 5-letter code, or scan the QR code, and land in the same room as normal players.

```js
// Phones that come from the join page or QR code have ?room= in the link. Everyone else picks on the start screen:
// "Show on this screen" (TV/laptop) or "Play on this device".
const viaCode = new URLSearchParams(location.search).has("room");
const asScreen = !viaCode && await askShowOrPlay();       // your own start screen with two big buttons
const room = await Multiplayer.join(asScreen ? { as: "screen" } : {});
if (room.isScreen) {
  codeEl.textContent = room.code;                          // e.g. "KXQPA"
  urlEl.textContent = room.joinPage.replace(/^https?:\/\//, ""); // the platform's join page
  qrImg.src = room.qrUrl;                                  // QR code image that opens the room directly (or qrBox.innerHTML = room.qrSvg())
  room.onPeers(() => renderPlayers(room.players()));       // players only, without screens
} else {
  Multiplayer.keepAwake();                                 // phone screen stays on while the page is visible
  showController();
}
```

Or use the ready-made lobby on the screen: `Multiplayer.lobby({ as: "screen", title: "Quiz Night", minPlayers: 3 })` shows the join page, code and QR code instead of the invite button; the screen presses Start. Phones use `Multiplayer.lobby({ title: "Quiz Night" })` or their own view. A second screen is allowed ({{MAX_SCREENS}} per room {{PLAN_FOR}}), e.g. a reloaded TV. Without a screen the same game works as before: the first player is host.

Phone helpers: `Multiplayer.keepAwake()` (screen stays on; returns a function to stop, or `false` if the browser can't) and `Multiplayer.vibrate(80)` (does nothing on iPhones). More in "Phones" below.

### Timers and server time

`room.now()` is the server clock in ms, the same on every device. Timers live in the shared state, so everyone sees the same countdown, late joiners too, and a new host can continue it:

```js
if (room.isHost) room.startTimer("round");                // the creator's round time (Game settings), 60 s if none is set
if (room.isHost) room.startTimer("answer", 30);           // or fixed seconds for a short extra timer
setInterval(() => timerEl.textContent = Math.ceil(room.timeLeft("round") / 1000), 200);
room.onTimer((name) => { if (name === "round" && room.isHost) revealAnswers(); }); // fires on every device once per run
room.pauseTimer("round"); room.resumeTimer("round"); room.stopTimer("round");
room.timer("round");                                       // { left, duration, paused, running } or null
```

Name the main timer of a round `"round"` and start it without seconds: then the creator's "Round timer" setting changes it without a new upload. A timer with its own seconds ignores that setting.

Timers appear in `room.state` as keys starting with `$timer:`; ignore those when you loop over the state. Never use `Date.now()` for shared deadlines.

### Secret info per player

The host gives each player data that only that player receives (roles, a secret word, cards in hand). It survives a short reconnect. Up to {{SECRET_KB}} KB per player.

```js
// host
for (const p of room.players()) room.setSecret(p.peer, { role: p.peer === spyId ? "spy" : "crew", word: p.peer === spyId ? null : word });
// every player
room.onSecret((s) => showRole(s));   // also room.secret
```

Never put secrets into `room.state`, presence or broadcast messages: everyone can read those.

### Submissions and votes

For "everyone answers, then reveal": the **host** (the screen) sees every value immediately, the submitter sees their own, everyone else only sees **that** someone submitted. `reveal` shows all values to everyone.

```js
// player (phone)
room.submit("answer", textInput.value);      // again = change your answer; null = withdraw
room.vote("best", somePeerId);               // same as submit, for votes
// host / screen
room.onSubmit((key, from, value) => {
  showWaiting(room.waitingFor(key));         // ids of players who haven't submitted yet
  if (room.allSubmitted(key)) room.reveal(key);
});
room.onReveal((key, all) => showAnswers(all)); // { peerId: value } for everyone
room.tally("best");                          // [{ choice, count, voters }], most votes first
room.clearSubmissions("answer");             // host: next round (without a key: all)
```

`room.submissions(key)` returns `{ peerId: value }`, with `true` for values you can't see yet. Only players can submit (not screens). Up to {{SUBMIT_KEYS}} keys at once per room and {{SUBMIT_KB}} KB per value: reuse keys like `"answer"` and clear them each round. After `reveal`, a key is closed until the host clears it. Submissions, secrets and the screen role are lost after a server update (rare): then the host starts the round again.

### Spectators

`Multiplayer.join({ as: "spectator" })` (or `Multiplayer.lobby({ as: "spectator", … })`) watches without playing: not in `room.players()`, doesn't count towards the player limit, gets into full and started rooms, can't submit or vote, never host while a player is there. Up to {{MAX_SPECTATORS}} per room {{PLAN_FOR}}. Show the game from `room.state` and the players' presence; offer a "Watch" button when joining fails with `err.code === "full"` or `"locked"`.

### Away players

`room.peers()` and `room.players()` mark players with `away: true` while their connection is briefly gone or their tab/phone is in the background. Use it to show "away" and to skip them, don't remove them: they come back with the same id.

### Teams

Teams live in the shared state, one key per player, so several players can pick at once.

```js
room.teamNames();                           // ["red", "blue", "green"]: as many teams as the creator set in Game settings
room.joinTeam("red");                       // a player picks a team for themself
if (room.isHost) room.makeTeams();          // or: host splits all players evenly at random into room.teamNames()
room.teams();                               // { red: [peerId, …], blue: [ … ] } (players in the room)
room.teamOf(peerId);                        // "red" (players() and peers() also carry team)
room.setTeam(peerId, null);                 // host: move or remove
```

Never hard-code two teams: build the team buttons, colors and scores from `room.teamNames()` (`room.teamNames(["cats", "dogs"])` puts your own names first). Then the creator's "Teams" setting changes the number of teams without a new upload.

### Turn order

```js
if (room.isHost) room.setTurnOrder();       // all players, shuffled (or pass your own list of ids)
room.onTurn((peerId) => highlight(peerId)); // runs for everyone when the turn changes
if (room.isMyTurn) enableMove();            // room.turn = id of the player whose turn it is
room.nextTurn();                            // the current player or the host: on to the next one
```

`nextTurn` skips players who left and, by default, players who are away (`nextTurn({ skipAway: false })` to wait for them).

### Shared random

Every device gets the same numbers for the same label, so nobody has to send the deck around:

```js
if (room.isHost) room.newSeed();            // new shuffle for a new game (stored in the state)
const deck = room.shuffle(cards, "deck");   // same order everywhere
const roll = room.random("dice-" + round);  // function: roll() -> 0…1, the same sequence everywhere
```

Use a new label per round (`"dice-" + round`). Don't use shared random for secrets: everyone can compute it. Deal secret cards with `room.setSecret` instead.

### Leaderboard (on {{SITE_NAME}} only, works without a room)

A permanent list of best scores for this game. Players need no account; each name keeps only its best score.

```js
const lb = Multiplayer.leaderboard("main");                 // order "desc": higher is better (default)
const times = Multiplayer.leaderboard("fastest", { order: "asc" }); // lower is better, e.g. seconds
const res = await lb.submit(score, { name: room?.me?.name || playerName }); // -> { rank, best, improved }
const { entries } = await lb.top(10);                        // [{ rank, name, score }]
Multiplayer.leaderboardBox("main");                          // ready-made overlay with the top 10
```

- Submit **once at the end of a round or game**, not during play. Each player submits their own score. Limited to {{LB_SUBMITS}} submissions per minute per network.
- At most {{LB_BOARDS}} leaderboard(s) per game and {{LB_ENTRIES}} entries each ({{PLAN_FOR}}). Use `"main"` unless the game really needs more. The first submission fixes the order of a board.
- Scores are numbers. Names are filtered and cut to {{NAME_CHARS}} characters. Scores come from the browser, so don't promise prizes.
- **Only through the SDK:** scores are only saved when sent with `Multiplayer.leaderboard(…).submit()` from the running game (the page carries a one-time game token). A plain `fetch` to the leaderboard is refused. If the game has rounds, call `lb.start()` when a new round starts, so the creator's "Max points per second" check counts from there (otherwise it counts from page load). Each score is saved once; calling `Multiplayer.leaderboard("main")` again for every submit is fine.
- **Server-counted points (recommended when the score comes from things the player collects or does):** don't add up the score in the game. Report each event with `lb.event("star")` (or `lb.event("coin", 3)`), and at the end of the round call `await lb.submit({ name })` without a score: the server counts the points by the game's point rules and saves its own count. `lb.points` (and `lb.onPoints(fn)`) give the server's count so far; show your own counter while playing if you like. Call `lb.start()` when a new round starts. **When you publish or update such a game, also pass `settings.lbPoints`**, e.g. `{ events: [{ name: "star", points: 10, perSecond: 3, perRound: 50 }, { name: "hit", points: -5 }] }`: `perSecond` = most of this event a very fast honest player can manage per second, `perRound` = most there can be in one round (e.g. stars in a level). Events beyond that, and unknown event names, are simply not counted. Without rules, `lb.event` is refused. Use it for scores built from events; for times or scores computed at the end (e.g. a quiz), send the score as usual.
- `submit`/`top` throw when not hosted (e.g. in a chat preview): wrap them in `try`.
- **All lobbies or one lobby:** the creator chooses on the game's edit page ("Game settings" → "Leaderboard counts for") whether scores count for the whole game (kept permanently), only for the current lobby (gone when the lobby closes) or both (the ready-made view then has the tabs "This lobby" and "All time"). The same code works for every choice, so don't build this yourself. Only if the user explicitly asks for it in code: `Multiplayer.leaderboard("main", { scope: "lobby" })` (`"game"`, `"lobby"`, `"both"`), and `lb.top(10, { scope: "lobby" })` to read one of the two lists.
- **Always visible:** if the creator sets "Show: Always on screen", the list appears in a corner as soon as the game uses `Multiplayer.leaderboard(...)` and refreshes by itself. Calling `leaderboardBox` then only refreshes it. So it's fine to call `leaderboardBox("main")` at the end of a round in any case.

### Look and settings of the ready-made blocks

`Multiplayer.lobby()`, `Multiplayer.chatBox()` and `Multiplayer.leaderboardBox()` need **no design code** and take no design options. They take on the game's look by themselves: the page's font, text and background color, and the accent color from a CSS variable (`--accent`, `--primary`, `--color-primary` or `--brand` on `:root`) or else from the game's own buttons. So give the game a clear `body` font and colors, and ideally `:root { --accent: … }`, before calling them.

The creator sets the rules on the game's edit page under "Game settings", without a new upload: players per lobby, how friends join (one lobby, room code or invite link), latecomers, chat, teams, watchers, timers and the leaderboard settings above. Tell the user they can do that, or set them for the user with `update_game` and `settings`. Code options with the same meaning (`minPlayers`, `maxPlayers`, `lockOnStart`, `chat`) are only starting values; Game settings win. There are no design settings: the look comes from the game itself.

If the user wants something the automatic look doesn't give, style the blocks from the game's own CSS with `::part()`, hover included:

```css
::part(button primary) { background: #222; color: #fff; }
::part(button):hover { filter: brightness(1.1); }
::part(player me) { outline: 2px solid gold; }
```

Parts: `lobby`, `lobby-header`, `lobby-title`, `code`, `players`, `player`, `me`, `avatar`, `host-tag`, `button`, `primary`, `start`, `invite`, `waiting`, `chat`, `chat-head`, `chat-lines`, `chat-input`, `chat-send`, `chat-message`, `mine`, `leaderboard`, `leaderboard-title`, `leaderboard-list`, `entry`, `rank`, `score`, `leaderboard-tabs`, `leaderboard-tab`, `active`, `new-lobby`, `join-code`. For a completely own interface, skip the ready-made blocks and use the calls above (`room.peers`, `room.state`, `room.chat`, `lb.top`).

## Phones (most players are on one)

Most players open the link on a phone, often young players who play nowhere else. Build every game so it is fully playable on a phone, unless the user clearly wants a desktop-only game:

- **Touch first, keyboard too.** Every action must work by tapping. If the game uses arrow keys or WASD on a computer, also show on-screen buttons on touch devices (`if (Multiplayer?.device?.touch)`, or the CSS media query `(pointer: coarse)`). Use `pointerdown`/`pointerup` (one code path for mouse, finger and pen); on-screen controls that are held down need `pointerdown` + `pointerup` + `pointercancel`. Put `touch-action: none` on a canvas or joystick area that handles swipes and drags itself, `touch-action: manipulation` on the page (no double-tap zoom). Hover may add a highlight, but never hide something that's only reachable by hovering.
- **Big and readable.** Buttons and tap targets at least 44 px, about 8 px apart, body text at least 16 px. Text inputs need `font-size: 16px` or more, otherwise iPhones zoom in when they are tapped. Thumbs reach the bottom of the screen best; keep important controls there, but leave about 64 px free in the bottom right corner for the platform's small badge.
- **Fit the screen.** Keep `<meta name="viewport" content="width=device-width, initial-scale=1">` (the platform adds it if it's missing). Use `100dvh` instead of `100vh` (100vh hides under the phone's browser bar), and `max(12px, env(safe-area-inset-bottom))` for padding at the edges. Lay out with flex/grid and `min()`/`clamp()`, never a fixed 800 px width. A canvas game scales its canvas to the window and redraws on `resize`.
- **Portrait or landscape.** Most phone games should work upright. If the game really needs a wide screen, call `Multiplayer.orientation("landscape")`: on phones held the wrong way it shows "Turn your phone sideways to play", and in full screen the browser keeps the orientation where it can.
- **Full screen.** On Android, players can tap the badge in the corner and choose "Full screen". The game can also offer its own button that calls `Multiplayer.fullscreen()` (only works right after a tap; `Multiplayer.fullscreen(false)` leaves; iPhones' Safari can't do full screen, so `Multiplayer.device.canFullscreen` is `false` there and the button should be hidden).
- **Phone in the pocket, screen off, app switch.** The SDK reconnects by itself and keeps the player's id; others see them as `away`. Pause animation loops and sounds while `document.hidden` (`requestAnimationFrame` stops by itself; timers made with `setInterval` don't). Use `room.now()` and `room.timeLeft()` for countdowns, never count frames, so a phone that was asleep is right again immediately. `Multiplayer.keepAwake()` keeps the screen on during a match.
- **Sound starts after the first tap.** Phones block audio until the player touches the screen: create/resume the `AudioContext` (or call `play()`) inside the first `pointerdown`. Offer a mute button.
- **Light on weak phones.** Cap the canvas resolution at `Math.min(devicePixelRatio, 2)`, draw only what changed, avoid big `filter`/`box-shadow` animations and huge images, keep total size small (players download everything over mobile data). One `requestAnimationFrame` loop, not one per object.
- `Multiplayer.device` tells you `{ touch, phone, ios, android, landscape, canFullscreen, canVibrate }` when you need to adapt something. Don't use it to block computers or phones; adapt instead.

## Patterns that work

**Host decides, everyone sees:** only the host writes the game flow into `room.state`; players send their moves to the host with `room.send`. Example quiz:

```js
// everyone
room.onState((s) => render(s));
// players: answer
answerButton.onclick = () => room.send("answer", { round: room.state.round, choice: "B" }, room.host);
// host: collect answers, award points, next round
room.on("answer", (a, from) => {
  if (!room.isHost || a.round !== room.state.round) return;
  const scores = { ...room.state.scores, [from]: (room.state.scores?.[from] || 0) + (a.choice === correct ? 1 : 0) };
  room.setState({ scores });
});
function nextRound() { if (room.isHost) room.setState({ round: room.state.round + 1, phase: "question", endsAt: Date.now() + 15000 }); }
```

When the host changes (`onHost`), the new host continues from `room.state`; nothing is lost. If a timer was running on the old host, the new host must restart it from `state.endsAt`.

**Player-owned things** (positions, cursors, "I'm ready") live in each player's own presence. Scores and turns that need one truth live in `room.state`.

**Keep `room.state` small:** store ids and numbers, not long texts or images. Don't write it more than a few times per second; use presence for things that move.

**Winning:** the host writes `phase: "over", winner: id` into the state. A "play again" button only the host can press (others see "waiting for host"), or send everyone back to the lobby with `room.setLobby({ started: false, locked: false })`.

**Without the {{SITE_NAME}} blocks** (Claude preview): pick a host deterministically (lowest id among you and `peers()`), and the host puts the shared game into its own presence. Use `room.setState` when it exists, this fallback otherwise.

**Game settings come from the creator, not from your code:** the creator sets players per lobby, how friends join, latecomers, chat, teams, watchers and round/turn time on the game's edit page, and the server enforces them. Read them from `room.settings` instead of hard-coding numbers, so a change there works without a new upload:

```js
const s = room.settings;                       // null in the chat preview
const max = s ? s.players.max : 6;             // e.g. "Waiting for players (3/6)"
if (s && s.chat === "off") hideChatButton();
const teams = room.teamNames ? room.teamNames() : ["red", "blue"]; // one button per team, never a fixed two
if (room.isHost && room.makeTeams) room.makeTeams();     // host splits players into the creator's team count
room.startTimer("round");                      // uses the creator's round time
```

Numbers you put into `lobby({ minPlayers, maxPlayers })` are the starting values until the creator saves their own. When the user later asks for a rule ("max 6 players", "no chat", "kid-safe chat", "3 teams", "30 seconds per turn"), don't change the code: call `update_game` with only `settings` (e.g. `{ players: { min: 2, max: 6 } }`, `{ chat: "off" }`, `{ kidSafe: true }`). If the user wants a chat in a game that has none, `{ addChat: true }` adds the ready-made chat window without touching the code. Only the values you pass change; the game keeps its link and running lobbies keep their old rules.

**Own lobby screen:** if the game draws its own lobby instead of `Multiplayer.lobby()`, show the player count against `room.settings.players`, let only the host start (`room.isHost`), start with `room.setLobby({ started: true, locked: true })` and show the server's answer: with too few players it says `not_enough_players`.

## Limits (the server enforces them)

{{MAX_PLAYERS}} players per room (screens and spectators don't count; up to {{MAX_SCREENS}} screens and {{MAX_SPECTATORS}} spectators per room). Messages up to {{MAX_MESSAGE_KB}} KB, about {{MSGS_PER_SECOND}} per second per player (more are dropped). Presence up to {{MAX_PRESENCE_KB}} KB, shared state up to {{STATE_KB}} KB, chat lines up to {{CHAT_CHARS}} characters and {{CHAT_PER_SECOND}} per second. Rooms without any message for {{IDLE_MIN}} minutes close. Design for these numbers; never work around them by sending more often.

## Checklist before publishing

- Opens without errors when there is no room (single player or "invite friends to start").
- Works with 2 players in two browser tabs with the same link, and with a third player who joins mid-game. You can't test this in the chat preview: after publishing, call `test_game` (see Publishing).
- Host leaving does not freeze the game.
- Screen + phones: try it with one tab as screen and two phone-sized tabs that join with the code.
- Uses only the building blocks it needs (no chat in a game that doesn't need one).
- Clear title in `<title>`, short `<meta name="description" content="…">` (shown on the game's page and on Discover; max 500 characters, no links, no rude words). The start screen should look good without other players: {{SITE_NAME}} takes a screenshot of it as the game's cover picture.
- Works on phones: tried in a phone-sized window (portrait, and landscape if it plays sideways), every action works by tapping, nothing needs a keyboard or hover, text readable without zooming.
- Readable at a glance: big buttons, visible "who is here" list, clear whose turn it is.

## Publishing

- **With the {{SITE_NAME}} connector:** when the user says to put the game online, call `publish_game` and give them the link. Single file: pass `html`. Several files: pass `files`, a list of `{ path, content, encoding }` including `index.html` (text as is, images and sounds as base64 with `encoding: "base64"`). For changes later use `update_game` with the same id: send only the files that changed (`html` replaces index.html, `remove_files` deletes files). The link stays the same. Both tools return the game's page too (cover picture, description, likes, comments): share it when the user wants feedback. Always pass `description` (1-2 inviting sentences: what players do, for how many) and `tags` (2-5 short words like `party`, `quiz`, `drawing`) that you write yourself from the game, so it looks good on its page and on Discover without extra work for the user. Pass them to `update_game` to change them later. To change Game settings (players, chat, teams, timers …) pass `settings` to `update_game`; they apply to new lobbies without a new upload.
{{PRO:- **Own address (Pro plan only):** by default a game gets a random link like `/g/k7m2xq9p/`. If the user asks for a specific name or link, pass `address` (e.g. `"star-hunt"`) to `publish_game` or `update_game`: 3 to 30 characters, only a-z, 0-9 and hyphens, not taken and not reserved. After a change only the new address and the random link work; links with the old address stop working, so share the new link. On the free plan the call fails with a message about Pro: then publish without `address` and tell the user.}}{{BETA:- **Link:** every game gets a random link like `/g/k7m2xq9p/` that never changes. Don't pass `address`: own addresses aren't available yet.}}
{{PRO:- **Who can play:** `visibility` is `"unlisted"` (default: only people with the link), `"public"` (also listed on Discover: pass it when the user wants others to find the game, and tell them they can switch it later) or `"private"` (Pro plan only: only people with the secret link that the tool returns; the creator can make a new secret link in the dashboard, which stops the old one). For private games always share the exact returned link, and use only relative paths for files (`img/star.png`, not `/img/star.png`), because the secret part of the link sits in the path.}}{{BETA:- **Who can play:** `visibility` is `"unlisted"` (default: only people with the link) or `"public"` (also listed on Discover: pass it when the user wants others to find the game; after testing, ask them whether it should go on Discover). Always use only relative paths for files (`img/star.png`, not `/img/star.png`).}}
- **Small changes: send edits, not the whole file.** `update_game` takes `edits: [{ file, find, replace, all? }]` (search and replace in the current files, `file` defaults to `index.html`). `find` must be the exact current text including indentation and appear once (add a line of context, or `all: true`). It's all or nothing: if one edit doesn't match, nothing changes and the error says why. Unsure what the file looks like now? `read_game_file` returns it (or only some lines with `from_line`/`to_line`). Send the whole file only for big rewrites.
- **Upload from a file on the computer (only if you have a shell, e.g. Claude Code):** don't paste a big file into a tool call. With the user's key from {{BASE_URL}}/dashboard: `curl -X POST "{{BASE_URL}}/api/games?visibility=unlisted" -H "Authorization: Bearer sk_…" -H "content-type: text/html" --data-binary @index.html` (a ZIP works too: `-H "content-type: application/zip" --data-binary @game.zip`). New version: `curl -X PUT {{BASE_URL}}/api/games/<id> …` with the same options, or JSON `{"edits":[…]}`. In a chat app (claude.ai, ChatGPT) you can't read the user's files: use `edits` for changes.
- **Test with several players before sharing (multiplayer games):** right after `publish_game` or `update_game`, call `test_game`. It returns a test link for the user that opens the game several times side by side, each window a real player in a private test room (test scores aren't saved). Ask the user to play a round in all windows, close one (a player or the host leaves) and reload one (reconnect). Then call `test_game` again: it lists the JavaScript errors that the players' browsers reported (test runs and real players) and flags calls that don't exist in the SDK. Fix them with `update_game`. The creator sees the same error log on the game's edit page.
- **No account yet:** the first time the user wants to publish, tell them to create a free account at {{BASE_URL}}/login (one email, no password). Players never need an account.
- **Without the connector:** after signing up, the user can connect {{SITE_NAME}} to you on the "Put a game online" page ({{BASE_URL}}/publish, "Connect your AI"), or upload the game there themselves: an HTML file, a ZIP or the whole folder.
