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

const VERSION = "0.1.0";

function createMcpHandler({ auth, games, siteName, maxBytes, view, listGames, guide, baseUrl }) {
  const text = (s) => ({ content: [{ type: "text", text: s }] });
  const failure = (e) => {
    if (e instanceof GameError) return { isError: true, content: [{ type: "text", text: e.message }] };
    throw e;
  };
  const brief = (v) => ({ id: v.id, title: v.title, url: v.url, visibility: v.visibility, status: v.status || "active", views: v.views, updatedAt: new Date(v.updatedAt).toISOString() });
  // Hinweis, falls die automatische Prüfung das Spiel zurückhält oder es gesperrt ist
  const statusNote = (v) => v.status === "review" ? "\nNote: the game is waiting for a manual review and is not playable yet. Tell the user it goes online once approved."
    : v.status === "blocked" ? "\nNote: this game was removed for breaking the rules and is not playable." : "";

  function buildServer(user, req) {
    const server = new McpServer(
      { name: siteName.toLowerCase(), title: siteName, version: VERSION },
      { instructions:
          `${siteName} hosts multiplayer browser games made in chat and gives them a public link. ` +
          `Before writing or adapting a game for ${siteName}, call get_game_guide once and follow it. ` +
          `Publish only when the user asks for it (e.g. "put it online", "publish it", "share it"). ` +
          `To change a game that is already online, use update_game so the link stays the same.` },
    );

    server.registerTool("get_game_guide", {
      title: "How to build a game for " + siteName,
      description: `Returns the build guide for ${siteName} games: one self-contained HTML file, the multiplayer room API ` +
        `(presence, messages, invite links), which game types work (party and turn-based games, not fast action games) and a checklist. ` +
        `Call this before building or adapting a game for ${siteName}.`,
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, async () => text(guide(req)));

    server.registerTool("publish_game", {
      title: "Publish game",
      description: `Publishes a browser game on ${siteName} and returns its public link. Players need no account; ` +
        `the link works for everyone and multiplayer rooms are created automatically. ` +
        `Pass the COMPLETE HTML document (one file, inline CSS and JS, max ${maxBytes / 1024 / 1024} MB). ` +
        `Use only when the user wants the game online. Give the user the returned link.`,
      inputSchema: {
        html: z.string().describe("The complete, self-contained HTML document of the game."),
        title: z.string().max(80).optional().describe("Game title. Defaults to the HTML <title>."),
        visibility: z.enum(["public", "unlisted"]).optional()
          .describe('"public" (default): listed on the Discover page. "unlisted": only people with the link can play.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    }, async ({ html, title, visibility }) => {
      try {
        const v = view(games.publish(user, html, { title, visibility }), req);
        return {
          content: [{ type: "text", text:
            `Published "${v.title}" (${v.visibility}).\nLink: ${v.url}\nGame id: ${v.id} (use update_game with this id to publish changes under the same link).\n` +
            `Share the link with the user. Opening it starts a room; the "invite players" button in the game copies a link for friends.` + statusNote(v) }],
          structuredContent: brief(v),
        };
      } catch (e) { return failure(e); }
    });

    server.registerTool("update_game", {
      title: "Update game",
      description: `Updates a game the user already published on ${siteName}: new HTML version, new title or visibility. ` +
        `The link stays the same; players get the new version on reload. Use list_my_games to find the id.`,
      inputSchema: {
        game_id: z.string().describe("Id of the game (from publish_game or list_my_games)."),
        html: z.string().optional().describe("The complete new HTML document. Omit to change only title or visibility."),
        title: z.string().max(80).optional(),
        visibility: z.enum(["public", "unlisted"]).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    }, async ({ game_id, html, title, visibility }) => {
      try {
        if (html === undefined && title === undefined && visibility === undefined) return failure(new GameError(400, "Nothing to change: pass html, title or visibility."));
        const v = view(games.update(user, game_id, { html, title, visibility }), req);
        return { content: [{ type: "text", text: `Updated "${v.title}" (${v.visibility}). Same link: ${v.url}` + statusNote(v) }], structuredContent: brief(v) };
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
    // Nur API-Schlüssel, kein Cookie: fremde Webseiten sollen nicht im Namen des Nutzers veröffentlichen können.
    const who = auth.identify(req);
    if (!who || who.via === "cookie") {
      return rpcError(res, 401, -32001,
        `Not signed in. Create a personal key in the ${siteName} dashboard (${baseUrl(req)}/dashboard) and send it as "Authorization: Bearer sk_…".`,
        { "www-authenticate": `Bearer realm="${siteName}"` });
    }
    if (who.user.blocked) return rpcError(res, 403, -32002, "This account is blocked.");
    // HTML steckt escaped im JSON: großzügiger als die Dateigrenze
    const body = await readJsonBody(req, maxBytes * 2 + 64 * 1024);
    const server = buildServer(who.user, req);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  };
}

module.exports = { createMcpHandler };
