// Types for window.Multiplayer, the multiplayer runtime that the platform injects into every hosted game.
// Served at /multiplayer.d.ts. Don't include multiplayer.js yourself: the platform adds it.
// In a chat preview window.Multiplayer is undefined: always check `if (window.Multiplayer)`.

export type PeerId = string;
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface Peer {
  peer: PeerId;
  name: string;
  /** Last object this player passed to room.presence(), undefined/null if none yet. */
  presence?: Json;
  role?: "player" | "screen" | "spectator";
  /** Connection briefly lost or tab/phone in the background. */
  away?: boolean;
  team?: string;
  /** Only in room.players()/spectators(): true for your own entry. */
  me?: true;
}

export interface GameSettings {
  players: { min: number; max: number };
  join: "same" | "code" | "link";
  afterStart: "lock" | "watch" | "open";
  chat: "off" | "lobby" | "always";
  kidSafe: boolean;
  slowMode: 0 | 5 | 10;
  reconnect: number;
  hostKick: boolean;
  hostMute: boolean;
  teams: { count: number; pick: "players" | "host"; balance: boolean };
  watchers: number;
  spectatorChat: boolean;
  /** Seconds, 0 = the game decides. */
  roundTime: number;
  /** Seconds per turn, 0 = no limit. */
  turnTime: number;
  screens: number;
  /** Settings the creator fixed on the edit page. */
  fixed: string[];
}

export interface Lobby { maxPlayers: number; locked: boolean; started: boolean }
export interface ChatMessage { id?: string; from?: PeerId; name?: string; text: string; at?: number; system?: true }
export interface ServerError { code: string; [key: string]: unknown }
export interface Timer { left: number; duration: number; paused: boolean; running: boolean }
export interface TallyEntry<T = Json> { choice: T; count: number; voters: PeerId[] }
type Off = () => void;

export interface Room {
  /** Room id from the link (?room=…), "MAIN" for the game's default lobby. */
  readonly id: string;
  /** Short code to type on a phone (may differ from id). */
  readonly code: string;
  readonly singleRoom: boolean;
  /** Your own player. null only before the connection is up. */
  readonly me: { id: PeerId; name: string };
  readonly status: "connecting" | "connected" | "reconnecting" | "closed";
  readonly statusReason: "server_restart" | "network" | null;
  readonly role: "player" | "screen" | "spectator";
  readonly isScreen: boolean;
  readonly isSpectator: boolean;
  /** Creator's Game settings; null in the chat preview / without hosting. */
  readonly settings: GameSettings | null;

  // ----- core -----
  presence(state: Json): Promise<void>;
  /** The OTHER players, screens and spectators (never you). */
  peers(): Peer[];
  /** Players only (no screens/spectators), INCLUDING you (entry with me: true). */
  players(): Peer[];
  spectators(): Peer[];
  onPeers(onChange: (peers: Peer[]) => void, onClose?: (reason?: string) => void): Off;
  onStatus(fn: (status: Room["status"], why: Room["statusReason"]) => void): Off;
  /**
   * Event to all OTHER players (not to yourself), or to one player with `to`.
   * `to` may be your own id (e.g. the host sending to room.host): then you receive it too, after a round trip.
   * Not delivered to people who join later.
   */
  send(type: string, data?: Json, to?: PeerId): void;
  on(type: string, fn: (data: Json, from: PeerId) => void): Off;
  inviteLink(): string;
  leave(): void;

  // ----- shared state -----
  readonly state: Record<string, Json>;
  /** Applied locally right away (room.state and onState update immediately on this device), then sent to everyone in a fixed order. null deletes a key. */
  setState(changes: Record<string, Json>): void;
  onState(fn: (state: Record<string, Json>, changes: Record<string, Json>, from: PeerId) => void): Off;

  // ----- host and lobby -----
  readonly host: PeerId | null;
  readonly isHost: boolean;
  onHost(fn: (host: PeerId) => void): Off;
  setHost(peer: PeerId): void;
  readonly lobby: Lobby;
  onLobby(fn: (lobby: Lobby) => void): Off;
  setLobby(changes: Partial<Lobby>): void;
  kick(peer: PeerId, opts?: { ban?: boolean }): void;
  mute(peer: PeerId, on?: boolean): void;
  isMuted(peer?: PeerId): boolean;
  onError(fn: (e: ServerError) => void): Off;

  // ----- names and chat -----
  setName(name: string): void;
  nameOf(peer: PeerId): string | undefined;
  chat: {
    send(text: string): void;
    messages(): ChatMessage[];
    onMessage(fn: (m: ChatMessage) => void): Off;
  };

  // ----- screen + phones -----
  readonly joinPage: string;
  readonly joinUrl: string;
  readonly qrUrl: string;
  qrSvg(): string;

  // ----- timers (server time) -----
  /** Server time in ms, the same on every device. */
  now(): number;
  /** Without seconds: Game settings roundTime. */
  startTimer(name: string, seconds?: number): void;
  pauseTimer(name: string): void;
  resumeTimer(name: string): void;
  stopTimer(name: string): void;
  /** Milliseconds left, 0 when over or not running. */
  timeLeft(name: string): number;
  timer(name: string): Timer | null;
  onTimer(fn: (name: string) => void): Off;

  // ----- secrets -----
  setSecret(peer: PeerId, data: Json): void;
  readonly secret: Json | null;
  onSecret(fn: (data: Json | null) => void): Off;

  // ----- submissions and votes -----
  /** Everyone gets onSubmit, the sender and the host included (after a round trip). Only the host and the sender see the value before reveal. */
  submit(key: string, value: Json): void;
  vote(key: string, choice: Json): void;
  /** { peerId: value } for the host / after reveal, otherwise { peerId: true }. */
  submissions(key: string): Record<PeerId, Json>;
  submitted(key: string, peer?: PeerId): boolean;
  isRevealed(key: string): boolean;
  waitingFor(key: string): PeerId[];
  allSubmitted(key: string): boolean;
  /** value is undefined when you may not see it yet (not host, not revealed). */
  onSubmit(fn: (key: string, from: PeerId, value: Json | undefined) => void): Off;
  reveal(key: string): void;
  onReveal(fn: (key: string, all: Record<PeerId, Json>) => void): Off;
  clearSubmissions(key?: string): void;
  tally<T = Json>(key: string): TallyEntry<T>[];

  // ----- teams -----
  setTeam(peer: PeerId, team: string | null): void;
  joinTeam(team: string): void;
  teamOf(peer?: PeerId): string | null;
  teams(): Record<string, PeerId[]>;
  makeTeams(names?: string[]): void;

  // ----- shared random -----
  /** New seed in room.state. room.random()/shuffle() use it right away on this device, on the others once the state arrives. */
  newSeed(): void;
  random(label?: string): () => number;
  shuffle<T>(items: T[], label?: string): T[];

  // ----- turn order -----
  setTurnOrder(ids?: PeerId[]): void;
  readonly turn: PeerId | null;
  readonly isMyTurn: boolean;
  nextTurn(opts?: { skipAway?: boolean }): PeerId | undefined;
  onTurn(fn: (peer: PeerId | null) => void): Off;
}

export interface JoinOptions {
  room?: string;
  code?: string;
  newRoom?: boolean;
  as?: "player" | "screen" | "spectator";
  name?: string;
}

export interface LobbyOptions extends JoinOptions {
  title?: string;
  minPlayers?: number;
  maxPlayers?: number;
  lockOnStart?: boolean;
  onStart?: (room: Room) => void;
  container?: HTMLElement;
}

export interface Leaderboard {
  board: string;
  scope: "game" | "lobby" | "both";
  /** In a test run (test view) nothing is saved: resolves to { test: true, saved: false }. */
  submit(score: number, opts?: { name?: string }): Promise<{ rank: number; best: number; improved: boolean } | { test: true; saved: false }>;
  /** With point rules (Game settings → Points per event): no score, the server saves its own count of the reported events. */
  submit(opts?: { name?: string }): Promise<{ rank: number; best: number; improved: boolean; score: number; counted: true } | { test: true; saved: false }>;
  /** New round: "Max points per second" and the server's count start from now. */
  start(): Promise<void>;
  /** Point rules: report an event (e.g. "star"); the server counts the points. Sent in batches. */
  event(name: string, count?: number): void;
  /** Send reported events now; resolves to the server's count of this round. */
  flush(): Promise<{ score: number; ignored?: number; unknown?: string[] }>;
  /** The server's count of this round so far. */
  readonly points: number;
  onPoints(fn: (points: number) => void): Off;
  top(limit?: number, opts?: { scope?: "game" | "lobby" }): Promise<{ board: string; order: "asc" | "desc"; entries: { rank: number; name: string; score: number }[] }>;
}

export interface MultiplayerApi {
  /** Rejects with err.code "full" | "locked" | "gone" | "kicked" | "rooms_full" | "game_full" | "server_full" | "singleplayer" | "connect_failed". */
  join(opts?: JoinOptions): Promise<Room>;
  lobby(opts?: LobbyOptions): Promise<Room>;
  chatBox(room: Room, opts?: { container?: HTMLElement }): unknown;
  leaderboard(board?: string, opts?: { order?: "asc" | "desc"; scope?: "game" | "lobby" | "both" }): Leaderboard;
  leaderboardBox(board?: string, opts?: { container?: HTMLElement }): Promise<{ element: HTMLElement; close(): void; refresh(): Promise<void> }>;
  /** Keeps the screen on. Resolves false when not possible, otherwise a function that releases it. */
  keepAwake(): Promise<false | (() => void)>;
  vibrate(pattern?: number | number[]): boolean;
  readonly device: { touch: boolean; phone: boolean; ios: boolean; android: boolean; landscape: boolean; canFullscreen: boolean; canVibrate: boolean };
  /** Call after a tap. fullscreen(false) leaves. Resolves true when the result matches. */
  fullscreen(on?: boolean, elem?: HTMLElement): Promise<boolean>;
  /** "landscape" | "portrait"; null (or anything else, e.g. "any") switches it off. Returns a function that switches it off. */
  orientation(want: "landscape" | "portrait" | null): () => void;
  random(seed: string): () => number;
  shuffle<T>(items: T[], seed: string): T[];
  /** true inside the multi-player test view. */
  readonly testRun: boolean;
}

declare global {
  interface Window { Multiplayer?: MultiplayerApi }
}
