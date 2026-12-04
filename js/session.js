// Game sessions. LocalSession and HostSession own the authoritative state; GuestSession mirrors a host.
import { getMap } from './maps.js';
import { createGame, applyAction, GameError, COLORS, DEFAULT_SETTINGS } from './game.js';
import { botAction } from './bot.js';
import { newRoomCode } from './net.js';

const SAVE_KEY = 'conquista.save';
const JOIN_KEY = 'conquista.join';

export const CLIENT_ID = (() => {
  let id = localStorage.getItem('conquista.client');
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));
    localStorage.setItem('conquista.client', id);
  }
  return id;
})();

const BOT_NAMES = ['Admiral Vesk', 'General Orla', 'Marshal Tibo', 'Captain Ines', 'Warden Pell', 'Colonel Ruy', 'Commander Saga', 'Major Lenz'];

export function botName(seats) {
  const used = new Set(seats.map((s) => s.name));
  return BOT_NAMES.find((n) => !used.has(n)) || 'Bot ' + (seats.length + 1);
}

export function freeColor(seats, after = -1) {
  const used = new Set(seats.map((s) => s.color));
  for (let k = 1; k <= COLORS.length; k++) {
    const c = (after + k + COLORS.length) % COLORS.length;
    if (!used.has(c)) return c;
  }
  return 0;
}

export function loadSave() {
  try { return JSON.parse(localStorage.getItem(SAVE_KEY) || 'null'); } catch { return null; }
}
export function clearSave() { localStorage.removeItem(SAVE_KEY); }
export function loadJoin() {
  try { return JSON.parse(localStorage.getItem(JOIN_KEY) || 'null'); } catch { return null; }
}

class Base {
  constructor(role) {
    this.role = role;
    this.listeners = new Set();
    this.seats = [];
    this.settings = { ...DEFAULT_SETTINGS };
    this.mapId = 'earth';
    this.state = null;
    this.map = null;
    this.code = null;
    this.online = new Set([CLIENT_ID]);
    this.chat = [];
    this.botSpeed = 1;
  }
  on(f) { this.listeners.add(f); return () => this.listeners.delete(f); }
  emit(kind, data) { this.listeners.forEach((f) => f(kind, data)); }

  /** Player indices this device controls. */
  mySeats() {
    if (!this.state) return [];
    const out = [];
    this.state.players.forEach((pl, i) => {
      if (pl.bot) return;
      if (this.role === 'local' || pl.clientId === CLIENT_ID) out.push(i);
    });
    return out;
  }
  isHostLike() { return this.role !== 'guest'; }
  leave() {}
}

class Authority extends Base {
  start() {
    this.map = getMap(this.mapId);
    this.state = createGame(this.map, this.seats, this.settings);
    this.afterChange();
  }

  restore(save) {
    this.seats = save.seats; this.settings = save.settings; this.mapId = save.state.mapId;
    this.map = getMap(this.mapId);
    this.state = save.state;
    this.code = save.code || null;
  }

  dispatch(action, clientId = CLIENT_ID) {
    if (!this.state) return 'The game has not started.';
    const pl = this.state.players[action.player];
    if (!pl) return 'Unknown player.';
    if (clientId !== 'bot') {
      if (pl.bot) return 'A bot controls that player.';
      if (this.role === 'host' && pl.clientId !== clientId) return 'That is not your army.';
    }
    try {
      this.state = applyAction(this.map, this.state, action);
    } catch (e) {
      if (e instanceof GameError) return e.message;
      console.error(e);
      return 'Something went wrong with that move.';
    }
    this.afterChange();
    return null;
  }

  afterChange() {
    this.emit('state', this.state);
    this.broadcastState?.();
    this.save();
    this.scheduleBot();
  }

  save() {
    if (!this.state) return;
    if (this.state.phase === 'gameover') { clearSave(); return; }
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({ role: this.role, code: this.code, seats: this.seats, settings: this.settings, state: this.state, at: Date.now() }));
    } catch { /* storage full or disabled: saving is best-effort */ }
  }

  /** Hold computer players (for example while a pop-up asks the player something). */
  setPaused(paused) {
    this.paused = paused;
    if (paused) clearTimeout(this.botTimer);
    else this.scheduleBot();
  }

  scheduleBot() {
    clearTimeout(this.botTimer);
    const s = this.state;
    if (!s || s.phase === 'gameover' || this.paused) return;
    const pl = s.players[s.turn];
    if (!pl.bot) return;
    const base = { setup: 90, reinforce: 260, attack: 520, occupy: 280, fortify: 420 }[s.phase] || 300;
    // keep games with no humans left moving quickly
    const anyHuman = s.players.some((x) => x.alive && !x.bot);
    const delay = anyHuman ? base * this.botSpeed : 40;
    this.botTimer = setTimeout(() => {
      if (this.state !== s) return;
      const a = botAction(this.map, s, s.turn);
      const err = a ? this.dispatch(a, 'bot') : 'no action';
      if (err) {
        // never let a bot stall the game
        console.warn('bot move refused:', err, a);
        const fallback = s.phase === 'occupy' ? { type: 'occupy', player: s.turn, n: s.pending.min }
          : (s.phase === 'setup' || s.phase === 'reinforce') ? { type: 'autoPlace', player: s.turn }
            : { type: 'endTurn', player: s.turn };
        this.dispatch(fallback, 'bot');
      }
    }, delay);
  }

  /** Hand a seat to a bot, or take it back. */
  setBot(i, bot) {
    if (!this.state) return;
    const s = structuredClone(this.state);
    s.players[i].bot = bot;
    s.log.push({ text: bot ? `A bot is now playing for ${s.players[i].name}.` : `${s.players[i].name} is back in command.`, p: i, seq: s.seq });
    s.seq++;
    this.state = s;
    this.afterChange();
  }

  leave() {
    clearTimeout(this.botTimer);
  }
}

export class LocalSession extends Authority {
  constructor() { super('local'); }
}

export class HostSession extends Authority {
  constructor(transport) {
    super('host');
    this.transport = transport;
    this.conns = new Set();
  }

  async open(code) {
    let lastErr;
    for (let attempt = 0; attempt < 4; attempt++) {
      const c = code || newRoomCode();
      try {
        this.server = await this.transport.host(c);
        this.code = c;
        break;
      } catch (e) {
        lastErr = e;
        if (code && e.type !== 'unavailable-id') throw e;
        if (code) { await new Promise((r) => setTimeout(r, 2500)); } // a reload can briefly hold the old id
      }
    }
    if (!this.server) throw lastErr;
    this.server.onConnection((conn) => this.accept(conn));
    this.emit('lobby');
    return this.code;
  }

  accept(conn) {
    this.conns.add(conn);
    conn.onData((msg) => this.handle(conn, msg));
    conn.onClose(() => {
      this.conns.delete(conn);
      if (conn.clientId) {
        if (![...this.conns].some((c) => c.clientId === conn.clientId)) this.online.delete(conn.clientId);
        if (!this.state) this.seats = this.seats.filter((s) => s.clientId !== conn.clientId);
        this.broadcastLobby();
        this.broadcastPresence();
        if (this.state) this.addChat(null, `${this.nameOf(conn.clientId)} lost connection.`);
      }
    });
  }

  nameOf(clientId) {
    const list = this.state ? this.state.players : this.seats;
    return list.find((p) => p.clientId === clientId)?.name || 'A player';
  }

  handle(conn, msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'hello') {
      conn.clientId = String(msg.clientId || '').slice(0, 64);
      const name = String(msg.name || 'Guest').slice(0, 24) || 'Guest';
      this.online.add(conn.clientId);
      if (!this.state) {
        const seat = this.seats.find((s) => s.clientId === conn.clientId);
        if (seat) seat.name = name;
        else if (this.seats.length >= 6) { conn.send({ t: 'full' }); return; }
        else this.seats.push({ name, color: freeColor(this.seats), bot: false, clientId: conn.clientId });
        this.broadcastLobby();
      } else {
        const was = this.state.players.find((p) => p.clientId === conn.clientId);
        conn.send({ t: 'state', state: this.state, code: this.code });
        if (was) this.addChat(null, `${was.name} reconnected.`);
      }
      this.broadcastPresence();
      return;
    }
    if (!conn.clientId) return;
    if (msg.t === 'action' && msg.action) {
      const err = this.dispatch(msg.action, conn.clientId);
      if (err) conn.send({ t: 'error', msg: err });
    } else if (msg.t === 'seat' && !this.state) {
      const seat = this.seats.find((s) => s.clientId === conn.clientId);
      if (seat && typeof msg.color === 'number' && !this.seats.some((s) => s.color === msg.color)) seat.color = msg.color;
      if (seat && msg.name) seat.name = String(msg.name).slice(0, 24);
      this.broadcastLobby();
    } else if (msg.t === 'chat' && typeof msg.text === 'string') {
      this.addChat(conn.clientId, msg.text.slice(0, 280));
    }
  }

  addChat(clientId, text) {
    const list = this.state ? this.state.players : this.seats;
    const pl = clientId ? list.find((p) => p.clientId === clientId) : null;
    const entry = { name: pl ? pl.name : null, color: pl ? pl.color : -1, text, at: Date.now() };
    this.chat.push(entry);
    if (this.chat.length > 100) this.chat.shift();
    this.send({ t: 'chat', entry });
    this.emit('chat', entry);
  }

  say(text) { this.addChat(CLIENT_ID, text); }

  send(msg) { this.conns.forEach((c) => c.clientId && c.send(msg)); }

  lobbyMsg() { return { t: 'lobby', seats: this.seats, settings: this.settings, mapId: this.mapId, code: this.code }; }

  broadcastLobby() {
    if (this.state) return;
    this.send(this.lobbyMsg());
    this.emit('lobby');
  }

  broadcastPresence() {
    this.send({ t: 'presence', online: [...this.online] });
    this.emit('presence');
  }

  broadcastState() { this.send({ t: 'state', state: this.state, code: this.code }); }

  lobbyChanged() { this.broadcastLobby(); }

  leave() {
    super.leave();
    this.send({ t: 'closed' });
    setTimeout(() => this.server?.close(), 200);
  }
}

export class GuestSession extends Base {
  constructor(transport) {
    super('guest');
    this.transport = transport;
    this.closed = false;
  }

  async join(code, name) {
    this.code = code;
    this.name = name;
    await this.connect();
    localStorage.setItem(JOIN_KEY, JSON.stringify({ code, name, at: Date.now() }));
  }

  async connect() {
    const conn = await this.transport.connect(this.code);
    this.conn = conn;
    conn.onData((m) => this.handle(m));
    conn.onClose(() => {
      if (this.conn !== conn || this.closed) return;
      this.conn = null;
      this.emit('status', 'reconnecting');
      this.retry(0);
    });
    conn.send({ t: 'hello', clientId: CLIENT_ID, name: this.name });
    this.emit('status', 'connected');
  }

  retry(n) {
    if (this.closed) return;
    if (n > 40) { this.emit('status', 'lost'); return; }
    setTimeout(() => {
      if (this.closed) return;
      this.connect().catch(() => this.retry(n + 1));
    }, 3000);
  }

  handle(m) {
    if (!m || typeof m !== 'object') return;
    switch (m.t) {
      case 'lobby':
        this.seats = m.seats; this.settings = m.settings; this.mapId = m.mapId; this.code = m.code;
        this.emit('lobby');
        break;
      case 'state':
        if (!this.map || this.map.id !== m.state.mapId) this.map = getMap(m.state.mapId);
        this.state = m.state;
        this.emit('state', this.state);
        break;
      case 'presence':
        this.online = new Set(m.online);
        this.emit('presence');
        break;
      case 'chat':
        this.chat.push(m.entry);
        this.emit('chat', m.entry);
        break;
      case 'error':
        this.emit('error', m.msg);
        break;
      case 'full':
        this.closed = true;
        this.emit('fatal', 'That game is full (6 players).');
        break;
      case 'closed':
        this.closed = true;
        this.emit('fatal', 'The host closed the game.');
        break;
    }
  }

  dispatch(action) {
    if (!this.conn) return 'Not connected to the host.';
    this.conn.send({ t: 'action', action });
    return null;
  }

  updateSeat(patch) { this.conn?.send({ t: 'seat', ...patch }); }
  say(text) { this.conn?.send({ t: 'chat', text }); }

  leave() {
    this.closed = true;
    this.conn?.close();
    localStorage.removeItem(JOIN_KEY);
  }
}
