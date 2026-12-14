// MCP-Connector: damit eine KI im Chat (Claude, ChatGPT, Gemini, Claude Code …) ein Spiel selbst
// veröffentlichen kann. Endpunkt /mcp, Transport "Streamable HTTP", zustandslos (jede Anfrage
// bekommt einen eigenen kleinen MCP-Server, gebunden an den angemeldeten Nutzer).
// Anmeldung vorerst mit dem persönlichen API-Schlüssel (Authorization: Bearer sk_…);
// OAuth für claude.ai/ChatGPT/Gemini kommt als nächster Schritt.
"use strict";
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { StreamableHTTPServerTransport } = require("@modelcontextprotocol/sdk/server/streamableHttp.js");
const z = require("zod");
const { GameError } = require("./games");
// Beta (lib/beta.js): Pro wird in Tool-Beschreibungen nicht erwähnt; Grenzen nennt die Fehlermeldung des Servers
const BETA = require("./beta").on();
const pb = (pro, beta) => (BETA ? beta : pro);
const FREE = require("./limits").PLANS.free;

const VERSION = "0.1.0";

function createMcpHandler({ auth, oauth, userById, games, siteName, maxBytes, maxFileBytes, maxFiles, spMaxBytes = maxBytes, uploadCap = () => spMaxBytes, view, listGames, guide, baseUrl, metrics = null, setSettings = null, testGame = null, readFile = null, limitsOf = () => require("./limits").PLANS.free }) {
  const mb = (n) => `${n / 1024 / 1024} MB`;
  // Eine Datei eines Spiels aus mehreren Dateien
  const fileSchema = z.object({
    path: z.string().describe('Relative path inside the game, e.g. "game.js", "img/star.png", "sounds/win.mp3".'),
    content: z.string().describe('File content: plain text for code and text files, base64 for images, sounds and fonts.'),
    encoding: z.enum(["utf8", "base64"]).optional().describe('"utf8" (default) for text, "base64" for binary files.'),
  });
  // Game settings: Regeln pro Spiel, die der Server durchsetzt (lib/game-settings.js). Nur die genannten Werte ändern sich.
  const lit = (list) => z.union(list.map((n) => z.literal(n)));
  // Grenzen des angemeldeten Kontos (Beta: ohne Pro-Erwähnung, aber mit den echten Werten, z. B. geschenktes Pro)
  const settingsSchemaFor = (L) => z.object({
    players: z.object({ min: z.number().int().min(1).max(32), max: z.number().int().min(1).max(32) }).optional().describe(pb("Players per lobby. Free: up to 8, Pro: up to 32. The game starts only with at least min players.", `Players per lobby (up to ${L.relay.maxPlayersPerRoom} for this account). The game starts only with at least min players.`)),
    join: z.enum(["same", "code", "link"]).optional().describe('"same": everyone who opens the link lands in one lobby. "code": each group gets its own lobby with a short room code and link. "link": own lobby, invite link only.'),
    afterStart: z.enum(["lock", "watch", "open"]).optional().describe("Someone comes after the game started: can't join / watches until the next round / plays along."),
    chat: z.enum(["off", "lobby", "always"]).optional(),
    addChat: z.boolean().optional().describe("Adds the platform's ready-made chat window to a multiplayer game that has no chat in its code, without a new upload."),
    kidSafe: z.boolean().optional().describe("Kid-safe chat: hides phone numbers, emails, @usernames and messenger names."),
    slowMode: lit([0, 5, 10]).optional().describe("Seconds each player waits between two chat messages."),
    hostKick: z.boolean().optional(), hostMute: z.boolean().optional(),
    teamCount: z.number().int().min(2).max(8).optional().describe(pb("Number of teams (Free up to 4).", `Number of teams (up to ${L.party.maxTeams} for this account).`)),
    teamPick: z.enum(["players", "host"]).optional(), teamBalance: z.boolean().optional(),
    watchers: lit([0, 5, 10, 20, 50]).optional().describe(pb("Watchers per lobby, 0 = none (Free up to 10).", `Watchers per lobby, 0 = none (up to ${L.party.maxSpectatorsPerRoom} for this account).`)),
    spectatorChat: z.boolean().optional(),
    roundTime: lit([0, 15, 30, 45, 60, 90, 120, 180]).optional().describe('Seconds; used by room.startTimer(name) without seconds and always for the timer "round". 0 = the game decides.'),
    turnTime: lit([0, 15, 30, 60, 120]).optional().describe("Seconds per turn; then it's the next player's turn automatically. 0 = no limit."),
    lbScope: z.enum(["game", "lobby", "both"]).optional(), lbOrder: z.enum(["auto", "high", "low"]).optional(),
    lbReset: z.enum(["never", "daily", "weekly", "monthly"]).optional().describe(pb("Start the leaderboard fresh (daily/weekly/monthly need Pro).", "Start the leaderboard fresh. Only \"never\" is available for now.")),
    lbMin: z.number().nullable().optional(), lbMax: z.number().nullable().optional(),
    lbPoints: z.object({
      board: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/).optional().describe('Leaderboard whose points the server counts, default "main".'),
      events: z.array(z.object({
        name: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/).describe('Event name the game sends with lb.event(name), e.g. "star".'),
        points: z.number().describe("Points per event (negative to subtract)."),
        perSecond: z.number().positive().nullable().optional().describe("Most of this event per second of play; more are not counted. Set it to what a very fast honest player can do."),
        perRound: z.number().int().positive().nullable().optional().describe("Most of this event per round (e.g. the number of stars in a level)."),
      })).min(1).max(20),
    }).nullable().optional().describe("Point rules: the server counts the score from events the game sends with lb.event(name), so players can't send a made-up score. Set this whenever the game uses lb.event(). null = off."),
    lbRate: z.number().positive().nullable().optional().describe("Most points a player can earn per second of play (only when higher scores win). Higher scores are refused as impossible. null = no limit."),
  }).describe("Game settings: rules the server enforces, changed without a new upload. Only pass what the user asked for; everything else stays. The game reads them as room.settings.");
  const settingsNote = (v) => {
    const s = v.settings && v.settings.values;
    if (!s || v.type !== "multiplayer") return "";
    const b = v.blocks || [], teams = b.includes("teams") ? `, ${s.teamCount} teams` : "", round = b.includes("timer") && s.roundTime ? `, round time: ${s.roundTime} s` : "";
    return `\nGame settings: ${s.players.min}-${s.players.max} players, join: ${s.join}, latecomers: ${s.afterStart}, chat: ${s.chat}${s.kidSafe ? " (kid-safe)" : ""}${teams}${round}. The user can change them on the game's edit page (Game settings) or ask you; pass "settings" to update_game.` + ignoredNote(v.settings.ignores);
  };
  // Einstellungen, die der Code nicht liest: der KI sagen, dass sie den Code anpassen muss, damit der Wert im Spiel ankommt
  const IGNORED = {
    teamCount: (i) => `the code always makes ${i.value ? i.value + " teams" : "a fixed number of teams"}, so the team count setting changes nothing. Build team buttons, colors and scores from room.teamNames() and split players with room.makeTeams() without names`,
    roundTime: () => "the code starts its timers with fixed seconds, so the round time setting changes nothing. Start the round timer with room.startTimer(\"round\") without seconds",
    playersMin: () => "the code never calls room.setLobby({ started: true }), so the minimum players aren't checked. Start the game with room.setLobby({ started: true, locked: true }) and handle not_enough_players",
    afterStart: () => "the code never locks the lobby, so latecomers can always join. Start the game with room.setLobby({ started: true, locked: true })",
  };
  const ignoredNote = (ign) => {
    const list = Object.entries(ign || {}).map(([k, i]) => IGNORED[k] && IGNORED[k](i)).filter(Boolean);
    return list.length ? `\nNOT IN EFFECT YET: ${list.join("; ")}. If the user wants these settings to work, change the code that way and upload it with update_game.` : "";
  };
  const applySettings = (user, id, settings) => { if (settings !== undefined && setSettings) setSettings(user, id, settings); };
  // Hinweise aus dem Upload (fremde Server, Schlüssel im Code) und zur SDK-Nutzung (lib/api-check.js); saved = Ergebnis von publish/update
  const warnNote = (saved) => (saved && saved.warnings && saved.warnings.length ? "\nWarning: " + saved.warnings.join("\n") : "") +
    (saved && saved.apiNotes && saved.apiNotes.length ? "\nCode check: " + saved.apiNotes.join("\n") : "");
  const usesNote = (v) => (v.type === "multiplayer" && v.blocks ? `\nFeatures found in the code: ${v.blocks.length ? v.blocks.join(", ") : "only the room"}. If one is missing, call it directly (e.g. Multiplayer.leaderboard(...)) or declare it with <meta name="multiplayer-uses" content="...">.` : "");
  const filesNote = (v) => (v.fileCount > 1 ? ` (${v.fileCount} files)` : "");
  const text = (s) => ({ content: [{ type: "text", text: s }] });
  const failure = (e) => {
    if (e instanceof GameError) return { isError: true, content: [{ type: "text", text: e.message }] };
    throw e;
  };
  const brief = (v) => ({ id: v.id, title: v.title, url: v.url, visibility: v.visibility, tags: v.tags || [], status: v.status || "active", views: v.views, files: v.fileCount, page: v.page, updatedAt: new Date(v.updatedAt).toISOString(),
    ...(v.type ? { type: v.type, typeReason: v.typeReason } : {}), ...(v.limits ? { limits: v.limits } : {}) });
  // Einstufung und Grenzen offen sagen, damit die KI sie dem Nutzer erklären kann
  const typeNote = (v) => !v.type ? "" : v.type === "multiplayer"
    ? `\nType: multiplayer (${v.typeReason}) Limits: ${mb(v.limits.maxGameBytes)} per game, ${v.limits.maxRoomsPerGame} lobbies at once, ${v.limits.maxPlayersPerRoom} players each, ${v.limits.msgsPerSecond} messages/s per player.`
    : `\nType: singleplayer (${v.typeReason}) Limit: ${mb(v.limits.maxGameBytes)} per game. Multiplayer is switched off for this game: to add it, publish a version that calls Multiplayer.join() or Multiplayer.lobby().`;
  // Hinweis, falls die automatische Prüfung das Spiel zurückhält oder es gesperrt ist
  const statusNote = (v) => v.status === "review" ? "\nNote: the game is waiting for a manual review and is not playable yet. Tell the user it goes online once approved."
    : v.status === "blocked" ? "\nNote: this game was removed for breaking the rules and is not playable." : "";

  function buildServer(user, req) {
    const L = limitsOf(user) || FREE, H = L.hosting;
    const settingsSchema = settingsSchemaFor(L);
    const server = new McpServer(
      { name: siteName.toLowerCase(), title: siteName, version: VERSION },
      { instructions:
          `${siteName} hosts multiplayer browser games made in chat and gives them a public link. ` +
          `Before writing or adapting a game for ${siteName}, call get_game_guide once and follow it: it explains window.Multiplayer (lobby, shared state, chat, leaderboard, party blocks: TV screen + phones with join code, timers, secret roles, submissions and votes, spectators, teams, turn order, shared random), which the platform injects into hosted games, and has a starter template. ` +
          `In the chat preview window.Multiplayer does not exist, so games run solo there; multiplayer, lobby and leaderboard work once the game is online. ` +
          `Publish only when the user asks for it (e.g. "put it online", "publish it", "share it"). ` +
          `To change a game that is already online, use update_game so the link stays the same.` },
    );

    server.registerTool("get_game_guide", {
      title: "How to build a game for " + siteName,
      description: `Returns the build guide for ${siteName} games: file layout (one HTML file, or index.html plus assets), the multiplayer room API ` +
        `(presence, messages, invite links) and optional building blocks (host, shared room state, ready-made lobby with room code, chat, host moderation, leaderboard, one shared screen with phones as controllers, server-synced timers, secret info per player, hidden submissions and votes, spectators, away status, teams, turn order, shared random) with their limits, ` +
        `a complete starter template (lobby + rounds + leaderboard, runs solo in the chat preview), which game types work (party and turn-based games, not fast action games) and a checklist. ` +
        `Call this FIRST, before writing any code, whenever the user wants to make a game to play with others (multiplayer, party game, with friends, lobby, leaderboard, TV with phones as controllers, quiz, voting) or to put a game online. ` +
        `${siteName} injects window.Multiplayer into hosted games; without this guide you won't know its API.`,
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, async () => { if (metrics) metrics.guide(user); return text(guide(req, user)); });

    server.registerTool("publish_game", {
      title: "Publish game",
      description: `Publishes a browser game on ${siteName} and returns its public link. Players need no account; ` +
        `the link works for everyone and multiplayer rooms are created automatically. ` +
        `Either pass "html" (the complete HTML document, simplest) or "files" for a game made of several files ` +
        `(must include index.html; other files are referenced with relative paths like "img/star.png"). ` +
        `Limits of this account: multiplayer games ${mb(H.maxGameBytes)}, ${mb(H.maxFileBytes)} per file, ${H.maxFiles} files; singleplayer games (no room or lobby) up to ${mb(H.singleplayer.maxGameBytes)}. ` +
        `If the game was written without get_game_guide, call that first and adapt the game (lobby, shared state, leaderboard come from window.Multiplayer). ` +
        `Always write a short description and 2-5 tags yourself from what the game is; the user doesn't have to. ` +
        `Use only when the user wants the game online. Give the user the returned link.`,
      inputSchema: {
        html: z.string().optional().describe("The complete HTML document of a single-file game. Becomes index.html."),
        files: z.array(fileSchema).optional().describe("All files of a multi-file game, including index.html."),
        title: z.string().max(80).optional().describe("Game title. Defaults to the HTML <title>."),
        description: z.string().max(500).optional().describe("Short description shown on the game's page and on Discover: 1-2 inviting sentences on what players do and for how many (max 500 characters, no links). Defaults to <meta name=\"description\">."),
        tags: z.array(z.string().max(20)).max(5).optional().describe("Up to 5 short tags for Discover, e.g. [\"party\", \"quiz\", \"drawing\"] (2-20 characters: letters, digits, spaces, hyphens). Multiplayer/singleplayer is added automatically, don't repeat it."),
        visibility: z.enum(["public", "unlisted", "private"]).optional()
          .describe(pb('"unlisted" (default): only people with the link can play. "public": also listed on the Discover page; only when the user wants that. "private" (Pro plan only): only people with the secret link can play; the secret link is the returned Link, share only that one.',
            '"unlisted" (default): only people with the link can play. "public": also listed on the Discover page; only when the user wants that. "private" isn\'t available yet: use "unlisted" to share a game only by its link.')),
        address: z.string().max(30).optional()
          .describe(pb("Pro plan only: the game's own address instead of the random id, e.g. \"star-hunt\" gives a link like .../g/star-hunt/ (or star-hunt.<games-domain>). 3-30 characters, a-z, 0-9 and hyphens. Only set it when the user asks for a specific name or link.",
            "Not available yet: leave it out. Every game gets a random link that never changes.")),
        settings: settingsSchema.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    }, async ({ html, files, title, description, tags, visibility, address, settings }) => {
      try {
        if (html === undefined && files === undefined) return failure(new GameError(400, 'Pass "html" (single file) or "files" (several files including index.html).'));
        const saved = games.publish(user, { html, files }, { title, description, tags, visibility, address, via: "mcp" });
        if (metrics) metrics.published(user, saved);
        let settingsErr = "";
        try { applySettings(user, saved.id, settings); } catch (e) { if (e instanceof GameError) settingsErr = `\nThe game is online, but its settings weren't changed: ${e.message}`; else throw e; }
        const v = view(listGames(user).find((g) => g.id === saved.id) || saved, req);
        return {
          content: [{ type: "text", text:
            `Published "${v.title}" (${v.visibility})${filesNote(v)}.\nLink: ${v.url}\nGame page (description, likes, comments): ${v.page}\nGame id: ${v.id} (use update_game with this id to publish changes under the same link).\n` +
            `Share the link with the user. Opening it starts a room; the "invite players" button in the game copies a link for friends.` + typeNote(v) + usesNote(v) + settingsNote(v) + settingsErr + statusNote(v) + warnNote(saved) }],
          structuredContent: brief(v),
        };
      } catch (e) { return failure(e); }
    });

    server.registerTool("update_game", {
      title: "Update game",
      description: `Updates a game the user already published on ${siteName}: changed files, new title or visibility, or its Game settings ` +
        `(players per lobby, how friends join, latecomers, chat, kid-safe chat, teams, watchers, round/turn time, leaderboard rules), which apply to new lobbies without a new upload. ` +
        `When the user asks for a rule like "max 6 players" or "no chat", pass only "settings" instead of changing the code. ` +
        `For small changes pass "edits" (search and replace in the current files) instead of the whole file: cheaper and safer. ` +
        `Otherwise send only the files that changed; all other files stay as they are. "html" replaces index.html. ` +
        `The link stays the same; players get the new version on reload. Use list_my_games to find the id.`,
      inputSchema: {
        game_id: z.string().describe("Id of the game (from publish_game or list_my_games)."),
        html: z.string().optional().describe("New complete index.html. Omit to keep it."),
        files: z.array(fileSchema).optional().describe("Files to add or replace (same format as in publish_game)."),
        remove_files: z.array(z.string()).optional().describe("Paths of files to delete from the game."),
        edits: z.array(z.object({
          file: z.string().optional().describe('Text file to change, default "index.html".'),
          find: z.string().describe("Exact text that is in the file now (including spaces and indentation). Must appear exactly once unless all is true; add a line or two of context to make it unique."),
          replace: z.string().describe("Text to put in its place (empty string deletes it)."),
          all: z.boolean().optional().describe("true: replace every occurrence."),
        })).optional().describe("Small changes without sending whole files: search and replace in the game's current files, applied in order. Prefer this over html/files for small fixes. All or nothing: if one edit doesn't match, the game stays unchanged and the error says why."),
        replace_all: z.boolean().optional().describe("true: the sent files are the whole new game, every other file is deleted."),
        title: z.string().max(80).optional(),
        description: z.string().max(500).optional().describe("Short description shown on the game's page and on Discover: 1-2 inviting sentences on what players do and for how many (max 500 characters, no links). Defaults to <meta name=\"description\">."),
        tags: z.array(z.string().max(20)).max(5).optional().describe("Up to 5 short tags for Discover, e.g. [\"party\", \"quiz\", \"drawing\"] (2-20 characters: letters, digits, spaces, hyphens). Multiplayer/singleplayer is added automatically, don't repeat it."),
        visibility: z.enum(["public", "unlisted", "private"]).optional()
          .describe(pb('"public", "unlisted" or "private" (Pro plan only: playable only with the secret link that is returned).', '"public" or "unlisted" ("private" isn\'t available yet).')),
        address: z.string().max(30).optional()
          .describe(pb("Pro plan only: change the game's own address (e.g. \"star-hunt\"). Links with the old address stop working right away (the random id link keeps working). Empty string removes it (back to the random id link).",
            "Not available yet: leave it out.")),
        settings: settingsSchema.nullable().optional().describe("Change Game settings; only the values you pass change. null resets all to the suggested ones."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    }, async ({ game_id, html, files, remove_files, edits, replace_all, title, description, tags, visibility, address, settings }) => {
      try {
        const other = html !== undefined || files !== undefined || (remove_files && remove_files.length) || (edits && edits.length) || title !== undefined || description !== undefined || tags !== undefined || visibility !== undefined || address !== undefined;
        if (!other && settings === undefined) return failure(new GameError(400, "Nothing to change: pass edits, html, files, remove_files, title, description, tags, visibility, address or settings."));
        let saved = null;
        if (other) saved = games.update(user, game_id, { html, files, removeFiles: remove_files, edits, replaceAll: !!replace_all, title, description, tags, visibility, address });
        applySettings(user, game_id, settings);
        const g = listGames(user).find((x) => x.id === game_id);
        if (!g) return failure(new GameError(404, "Game not found."));
        const v = view(g, req);
        return { content: [{ type: "text", text: `Updated "${v.title}" (${v.visibility})${filesNote(v)}. ${address !== undefined || visibility !== undefined ? "Link: " + v.url + (v.oldAddresses.length ? " (links with the old address no longer work)" : "") : "Same link: " + v.url}` + typeNote(v) + (edits || html !== undefined || files !== undefined ? usesNote(v) : "") + settingsNote(v) + statusNote(v) + warnNote(saved) }], structuredContent: brief(v) };
      } catch (e) { return failure(e); }
    });

    if (readFile) server.registerTool("read_game_file", {
      title: "Read a file of a game",
      description: `Returns the current content of one text file of a game the user published on ${siteName} (default index.html), with line numbers on request. ` +
        `Use it before update_game "edits" when you are not sure what the file looks like now (e.g. the user changed it, or the chat is long), so "find" matches exactly.`,
      inputSchema: {
        game_id: z.string().describe("Id of the game (from publish_game or list_my_games)."),
        path: z.string().optional().describe('File in the game, default "index.html".'),
        from_line: z.number().int().min(1).optional().describe("First line to return (1-based). Omit for the whole file."),
        to_line: z.number().int().min(1).optional().describe("Last line to return."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, async ({ game_id, path, from_line, to_line }) => {
      try {
        const file = (path || "index.html").replace(/^\.?\//, "");
        const r = readFile(user, game_id, file);
        if (!r.data) return failure(new GameError(404, `The game has no file “${file}”. Files: ${r.files.join(", ")}`));
        if (!/\.(html?|m?js|css|json|txt|md|svg|csv|xml|glsl|frag|vert)$/i.test(file)) return failure(new GameError(400, `“${file}” isn't a text file.`));
        let text = r.data.toString("utf8");
        if (from_line || to_line) {
          const lines = text.split("\n"), a = (from_line || 1) - 1, b = Math.min(lines.length, to_line || lines.length);
          text = lines.slice(a, b).map((l, i) => `${a + i + 1}\t${l}`).join("\n") + `\n(lines ${a + 1}-${b} of ${lines.length}; line numbers are not part of the file)`;
        }
        return text.length > 400000 ? failure(new GameError(413, "This file is too large to read at once: pass from_line and to_line.")) : { content: [{ type: "text", text }] };
      } catch (e) { return failure(e); }
    });

    if (testGame) server.registerTool("test_game", {
      title: "Test game with several players",
      description: `Checks a published game before the user shares it. Returns (1) a test link for the user: it opens the game several times side by side, ` +
        `each window a real player in a private test room (lobby, host change, chat, rounds; test scores are not saved), ` +
        `(2) JavaScript errors that players' browsers reported for this game (test runs and real players, last 14 days) and ` +
        `(3) a quick code check for calls that don't exist in the SDK. ` +
        `Use it right after publish_game or update_game for multiplayer games: give the user the test link, ask them to play a round in all windows, ` +
        `then call test_game again to read the errors and fix them with update_game. In the chat preview there is no multiplayer, so this is the way to test it.`,
      inputSchema: {
        game_id: z.string().describe("Id of the game (from publish_game or list_my_games)."),
        players: z.number().int().min(2).max(8).optional().describe("How many players the test link opens (default 3)."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, async ({ game_id, players }) => {
      try {
        const r = testGame(user, game_id, players || 3, req);
        const mp = r.game.type !== "singleplayer";
        return { content: [{ type: "text", text:
          (mp ? `Test link for the user (opens ${players || 3} players side by side, valid 24 hours): ${r.link}\n` +
            "Ask the user to open it and play a full round in all windows (also close one window to test a player leaving, reload one to test reconnecting). Then call test_game again to read the errors.\n"
            : `"${r.game.title}" is singleplayer (it never joins a room), so there is nothing to test with several players. Errors still show below.\n`) +
          `\nErrors reported by players' browsers:\n${r.errors}` +
          (r.checks.length ? `\n\nCode check:\n- ${r.checks.join("\n- ")}` : "\n\nCode check: all Multiplayer and room calls exist in the SDK.") }],
          structuredContent: { id: r.game.id, testLink: mp ? r.link : null, errors: r.errors, checks: r.checks } };
      } catch (e) { return failure(e); }
    });

    server.registerTool("list_my_games", {
      title: "List my games",
      description: `Lists the games the user has published on ${siteName}, with id, title, link, visibility and views.`,
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, async () => {
      const list = listGames(user).map(g => brief(view(g, req)));
      const lines = list.length ? list.map(g => `- ${g.title} (${g.visibility}, ${g.views} views${g.status !== "active" ? ", " + g.status : ""}): ${g.url}  [id ${g.id}]`).join("\n") : "No games published yet.";
      return { content: [{ type: "text", text: lines }], structuredContent: { games: list } };
    });

    return server;
  }

  function readJsonBody(req, limit) {
    return new Promise((resolve, reject) => {
      const chunks = []; let size = 0;
      req.on("data", (c) => {
        size += c.length;
        if (size > limit) { reject(Object.assign(new Error("too large"), { status: 413 })); req.destroy(); return; }
        chunks.push(c);
      });
      req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch { resolve(undefined); } });
      req.on("error", reject);
    });
  }

  const rpcError = (res, status, code, message, headers = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null }));
  };

  return async function handleMcp(req, res) {
    if (req.method !== "POST") return rpcError(res, 405, -32000, "Method not allowed. This server is stateless: use POST.", { allow: "POST" });
    // Nur Bearer-Token (OAuth von claude.ai & Co. oder persönlicher API-Schlüssel), kein Cookie:
    // fremde Webseiten sollen nicht im Namen des Nutzers veröffentlichen können.
    const who = (oauth && oauth.identify(req, userById)) || auth.identify(req);
    if (!who || who.via === "cookie") {
      // 401 mit resource_metadata startet bei claude.ai, ChatGPT, Gemini und Claude Code die Anmeldung
      return rpcError(res, 401, -32001,
        `Not signed in. Connect ${siteName} in your AI app (it will ask you to sign in), or send a personal key from ${baseUrl(req)}/dashboard as "Authorization: Bearer sk_…".`,
        { "www-authenticate": oauth ? oauth.challenge(baseUrl(req)) : `Bearer realm="${siteName}"` });
    }
    if (who.user.blocked) return rpcError(res, 403, -32002, "This account is blocked.");
    if (metrics) metrics.seen(who.user);
    // Dateien stecken escaped bzw. als Base64 im JSON: großzügiger als die Spielgrenze
    const body = await readJsonBody(req, uploadCap(who.user) * 2 + 64 * 1024);
    const server = buildServer(who.user, req);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  };
}

module.exports = { createMcpHandler };
