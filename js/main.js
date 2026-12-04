// UI controller: menus, lobby, board interaction and the in-game panel.
import { getMap, MAPS } from './maps.js';
import { Board } from './render.js';
import { COLORS, CARD_NAMES, owned, continentBonus, canFortify, setValue, bestSet } from './game.js';
import { LocalSession, HostSession, GuestSession, CLIENT_ID, botName, freeColor, loadSave, clearSave, loadJoin } from './session.js';
import { pickTransport, cleanCode } from './net.js';
import { Coach } from './tutorial.js';

const $ = (sel) => document.querySelector(sel);
const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const k in attrs) {
    const v = attrs[k];
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') for (const sk in v) { if (sk.startsWith('--')) e.style.setProperty(sk, v[sk]); else e.style[sk] = v[sk]; }
    else if (k === 'class') e.className = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) e.append(kid.nodeType ? kid : String(kid));
  return e;
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const color = (pl) => COLORS[pl.color]?.hex || '#888';
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const app = $('#app');
const svg = $('#board');
const NAME_KEY = 'conquista.name';
const FAST_KEY = 'conquista.fast';

let session = null;
let board = null;
let boardMapId = null;
let lastState = null;
let feed = [];
let feedSeen = new Set();
const ui = { sel: -1, target: -1, dice: 3, fortTo: -1, moveN: 0, occupyN: 0, placeN: 1, cards: new Set() };
let shownBattle = null; // last battle stays in the dice tray until the turn changes
let offerTutorial = false; // ask "do you know how to play?" when the next game starts
const holds = { ask: false, coach: false };

/** Computer players wait while the tutorial pop-up or a tutorial step that needs reading is open. */
function hold(kind, on) {
  if (holds[kind] === on) return;
  holds[kind] = on;
  if (session?.setPaused && session.role === 'local') session.setPaused(holds.ask || holds.coach);
  else if (session?.setPaused && kind === 'ask') session.setPaused(on); // online: never hold friends up for long
}

const coach = new Coach({
  state: () => session?.state,
  map: () => board.map,
  board: () => board,
  ui,
  actor: () => actor(),
  mine: () => session?.mySeats() || [],
  colorOf: (p) => color(session.state.players[p]),
  pause: (on) => hold('coach', on),
  done: (completed) => {
    if (session) session.botSpeed = localStorage.getItem(FAST_KEY) === '1' ? 0.3 : 1;
    if (completed) banner('Good luck, commander', '#f2b33d');
  },
});

// ---------------------------------------------------------------- helpers

function setScreen(name) {
  app.dataset.screen = name;
  app.classList.toggle('is-host', !!session && session.isHostLike());
  requestAnimationFrame(() => { fitView(); });
}

let toastTimer;
function toast(msg, kind = 'error') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show ' + kind;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), 3200);
}

function banner(text, col = '#fff') {
  const b = h('div', { class: 'banner', style: { color: col } }, text);
  $('#board-wrap').append(b);
  setTimeout(() => b.remove(), 1700);
}

function myName() {
  return ($('#my-name').value || '').trim().slice(0, 24) || 'General';
}

function ensureBoard(mapId) {
  if (board && boardMapId === mapId) return board;
  const map = getMap(mapId);
  board = new Board(svg, map);
  boardMapId = mapId;
  board.on('click', onTerritoryClick);
  board.on('alt', onTerritoryAlt);
  board.on('hover', onHover);
  board.on('move', (t, e) => positionTooltip(e));
  view.full = null;
  fitView();
  return board;
}

// ---------------------------------------------------------------- zoom & pan

const view = { x: 0, y: 0, w: 1, h: 1, full: null };

function fullBox() {
  if (!view.full) view.full = { x: 0, y: 0, w: board.width, h: board.height };
  return view.full;
}

function containerAspect() {
  const r = svg.getBoundingClientRect();
  return r.width && r.height ? r.height / r.width : 0.5;
}

/** The view always has the container's shape; the map is centred when the view is larger than it. */
function setView(x, y, w) {
  const F = fullBox();
  const ca = containerAspect();
  const maxW = Math.max(F.w, F.h / ca);
  w = Math.min(maxW, Math.max(F.w / 7, w));
  const hh = w * ca;
  x = w >= F.w ? (F.w - w) / 2 : Math.min(F.w - w, Math.max(0, x));
  y = hh >= F.h ? (F.h - hh) / 2 : Math.min(F.h - hh, Math.max(0, y));
  Object.assign(view, { x, y, w, h: hh });
  svg.setAttribute('viewBox', `${x} ${y} ${w} ${hh}`);
  rescale();
}

function fitView() {
  if (!board) return;
  view.full = null;
  const F = fullBox();
  const ca = containerAspect();
  // on tall, narrow screens fill the height instead of letterboxing the whole world
  if (svg.getBoundingClientRect().width < 700 && F.w * ca > F.h * 1.5) setView((F.w - F.h / ca) / 2, 0, F.h / ca);
  else setView(0, 0, Math.max(F.w, F.h / ca));
}

function pxPerUnit() {
  const r = svg.getBoundingClientRect();
  if (!r.width || !view.w) return 1;
  return Math.min(r.width / view.w, r.height / view.h);
}

function rescale() {
  if (!board) return;
  const z = pxPerUnit();
  board.scaleTokens(Math.min(2.6, Math.max(1, 0.95 / z)));
  svg.classList.toggle('far', z < 0.72);
}

function toBoard(clientX, clientY) {
  const m = svg.getScreenCTM();
  if (!m) return { x: 0, y: 0 };
  const p = new DOMPoint(clientX, clientY).matrixTransform(m.inverse());
  return { x: p.x, y: p.y };
}

function zoomAt(clientX, clientY, factor) {
  const p = toBoard(clientX, clientY);
  const F = fullBox();
  const nw = Math.min(Math.max(F.w, F.h / containerAspect()), Math.max(F.w / 7, view.w * factor));
  const k = nw / view.w;
  setView(p.x - (p.x - view.x) * k, p.y - (p.y - view.y) * k, nw);
}

svg.addEventListener('wheel', (e) => {
  if (app.dataset.screen !== 'game') return;
  e.preventDefault();
  zoomAt(e.clientX, e.clientY, Math.exp(e.deltaY * (e.deltaMode ? 0.05 : 0.0015)));
}, { passive: false });

const pointers = new Map();
let drag = null;
let suppressClick = false;
svg.addEventListener('pointerdown', (e) => {
  if (app.dataset.screen !== 'game') return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 1) drag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false };
  else if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    drag = { pinch: Math.hypot(a.x - b.x, a.y - b.y), w: view.w, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, moved: true };
  }
});
svg.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId) || !drag) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (drag.pinch && pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    zoomAt(drag.cx, drag.cy, (drag.w * drag.pinch / d) / view.w);
    return;
  }
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) > 5) { drag.moved = true; svg.classList.add('dragging'); svg.setPointerCapture(e.pointerId); }
  if (drag.moved) {
    const k = pxPerUnit();
    setView(drag.vx - dx / k, drag.vy - dy / k, view.w);
  }
});
const endPointer = (e) => {
  pointers.delete(e.pointerId);
  if (drag?.moved) { suppressClick = true; setTimeout(() => (suppressClick = false), 0); }
  if (!pointers.size) { drag = null; svg.classList.remove('dragging'); }
};
svg.addEventListener('pointerup', endPointer);
svg.addEventListener('pointercancel', endPointer);
svg.addEventListener('click', (e) => { if (suppressClick) { e.stopPropagation(); e.preventDefault(); } }, true);
document.querySelectorAll('.zoom button').forEach((b) => b.addEventListener('click', () => {
  const r = svg.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  if (b.dataset.zoom === 'in') zoomAt(cx, cy, 1 / 1.4);
  else if (b.dataset.zoom === 'out') zoomAt(cx, cy, 1.4);
  else fitView();
}));
window.addEventListener('resize', () => setView(view.x, view.y, view.w));

// ---------------------------------------------------------------- options

function optionsForm(container, { settings, mapId }, editable, onChange) {
  container.innerHTML = '';
  container.append(h('summary', {}, 'Game options'));
  const field = (label, help, key, choices, value) => {
    const sel = h('select', { disabled: !editable, 'aria-label': label, onchange: () => onChange(key, sel.value) },
      choices.map(([v, text]) => h('option', { value: v, selected: String(v) === String(value) }, text)));
    container.append(h('div', { class: 'opt' }, h('div', {}, label, h('small', {}, help)), sel));
  };
  field('Map', 'Earth, or a freshly generated world.', 'map', MAPS.map((m) => [m.id, m.name]), mapId.startsWith('random') ? 'random' : mapId);
  field('Defender dice', 'How many dice a defender may roll.', 'defenderDice', [[3, 'Up to 3'], [2, 'Up to 2']], settings.defenderDice);
  field('Opening deployment', 'Place starting troops yourself, or have them spread for you.', 'placement', [['manual', 'By hand'], ['auto', 'Automatic']], settings.placement);
  field('Troop movement', 'Where your end-of-turn move may go.', 'fortify', [['connected', 'Any connected territory'], ['adjacent', 'Neighbours only']], settings.fortify);
}

function applyOption(target, key, value) {
  if (key === 'map') target.mapId = value;
  else target.settings[key] = key === 'defenderDice' ? +value : value;
}

// ---------------------------------------------------------------- home: local game

const local = {
  seats: [],
  settings: { defenderDice: 3, placement: 'manual', fortify: 'connected' },
  mapId: 'earth',
};

function initLocalSeats() {
  local.seats = [{ name: myName(), color: 0, bot: false, me: true }];
  local.seats.push({ name: botName(local.seats), color: freeColor(local.seats), bot: true });
  local.seats.push({ name: botName(local.seats), color: freeColor(local.seats), bot: true });
}

function seatRow(seat, { editableName, onName, onColor, onRemove, kind, online }) {
  return h('div', { class: 'seat' },
    h('button', { type: 'button', class: 'swatch', style: { background: COLORS[seat.color].hex }, title: onColor ? 'Change colour' : COLORS[seat.color].name, 'aria-label': `Colour: ${COLORS[seat.color].name}`, disabled: !onColor, onclick: onColor }),
    editableName
      ? h('input', { value: seat.name, maxlength: 24, 'aria-label': 'Player name', oninput: (e) => onName(e.target.value) })
      : h('span', {}, seat.name, online === undefined ? '' : h('span', { class: 'dot' + (online ? '' : ' off'), title: online ? 'Connected' : 'Not connected' })),
    h('span', { class: 'kind' + (kind === 'You' ? ' you' : '') }, kind),
    onRemove ? h('button', { type: 'button', class: 'x', 'aria-label': `Remove ${seat.name}`, onclick: onRemove }, '×') : h('span'),
  );
}

function renderLocalSeats() {
  const box = $('#local-seats');
  box.innerHTML = '';
  local.seats.forEach((seat, i) => {
    box.append(seatRow(seat, {
      editableName: true,
      onName: (v) => { seat.name = v; if (seat.me) $('#my-name').value = v; },
      onColor: () => { seat.color = freeColor(local.seats.filter((s) => s !== seat), seat.color); renderLocalSeats(); },
      onRemove: local.seats.length > 2 ? () => { local.seats.splice(i, 1); renderLocalSeats(); } : null,
      kind: seat.bot ? 'Computer' : seat.me ? 'You' : 'Player',
    }));
  });
  $('#local-add-bot').disabled = $('#local-add-human').disabled = local.seats.length >= 6;
}

$('#local-add-bot').addEventListener('click', () => {
  local.seats.push({ name: botName(local.seats), color: freeColor(local.seats), bot: true });
  renderLocalSeats();
});
$('#local-add-human').addEventListener('click', () => {
  local.seats.push({ name: `Player ${local.seats.filter((s) => !s.bot).length + 1}`, color: freeColor(local.seats), bot: false });
  renderLocalSeats();
});
$('#my-name').addEventListener('input', (e) => {
  localStorage.setItem(NAME_KEY, e.target.value);
  const me = local.seats.find((s) => s.me);
  if (me) { me.name = e.target.value; const inp = $('#local-seats input'); if (inp && document.activeElement !== inp) inp.value = e.target.value; }
});

function concreteMapId(id) {
  return id === 'random' ? 'random-' + (1 + Math.floor(Math.random() * 1e9)) : id;
}

$('#local-start').addEventListener('click', () => {
  const seats = local.seats.map((s, i) => ({ name: (s.name || '').trim().slice(0, 24) || (s.bot ? botName(local.seats) : `Player ${i + 1}`), color: s.color, bot: s.bot }));
  const s = new LocalSession();
  s.seats = seats;
  s.settings = { ...local.settings };
  s.mapId = concreteMapId(local.mapId);
  startSession(s);
  offerTutorial = seats.some((x) => !x.bot);
  if (offerTutorial) hold('ask', true);
  s.start();
});

// ---------------------------------------------------------------- home: tabs, resume

function selectTab(which) {
  const online = which === 'online';
  $('#tab-local').setAttribute('aria-selected', String(!online));
  $('#tab-online').setAttribute('aria-selected', String(online));
  $('#pane-local').hidden = online;
  $('#pane-online').hidden = !online;
}
$('#tab-local').addEventListener('click', () => selectTab('local'));
$('#tab-online').addEventListener('click', () => selectTab('online'));

function showResume() {
  const save = loadSave();
  const join = loadJoin();
  const box = $('#resume-box');
  box.hidden = true;
  if (save && save.state && Date.now() - save.at < 14 * 864e5) {
    const st = save.state;
    const names = st.players.map((p) => p.name).join(', ');
    $('#resume-text').textContent = `${save.role === 'host' ? `Online game (room ${save.code})` : 'Game in progress'} · round ${st.round || 1} · ${names}`;
    box.hidden = false;
    $('#resume-btn').onclick = () => resumeSave(save);
    $('#discard-btn').onclick = () => { clearSave(); showResume(); };
  } else if (join && Date.now() - join.at < 12 * 36e5) {
    $('#resume-text').textContent = `You were in online room ${join.code}.`;
    box.hidden = false;
    $('#resume-btn').textContent = 'Rejoin';
    $('#resume-btn').onclick = () => joinRoom(join.code, join.name || myName());
    $('#discard-btn').onclick = () => { localStorage.removeItem('conquista.join'); showResume(); };
  }
}

async function resumeSave(save) {
  if (save.role === 'host') {
    const s = new HostSession(pickTransport());
    s.restore(save);
    startSession(s);
    enterGame();
    try {
      await s.open(save.code);
      toast(`Room ${s.code} is open again. Your friends will reconnect.`, 'info');
    } catch (e) {
      toast('Could not reopen the online room: ' + e.message + ' You can keep playing here.');
    }
  } else {
    const s = new LocalSession();
    s.restore(save);
    startSession(s);
    enterGame();
  }
  session.afterChange();
}

// ---------------------------------------------------------------- online: host & join

$('#host-btn').addEventListener('click', async () => {
  const btn = $('#host-btn');
  $('#home-error').textContent = '';
  btn.disabled = true; btn.textContent = 'Opening room…';
  const s = new HostSession(pickTransport());
  s.seats = [{ name: myName(), color: 0, bot: false, clientId: CLIENT_ID }];
  s.settings = { ...local.settings };
  s.mapId = local.mapId;
  try {
    startSession(s);
    await s.open();
    showLobby();
  } catch (e) {
    session = null;
    $('#home-error').textContent = e.message;
  } finally {
    btn.disabled = false; btn.textContent = 'Create room';
  }
});

$('#join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const code = cleanCode($('#join-code').value);
  if (code.length < 4) { $('#home-error').textContent = 'Enter the room code your host sent you.'; return; }
  joinRoom(code, myName());
});

async function joinRoom(code, name) {
  const btn = $('#join-btn');
  $('#home-error').textContent = '';
  btn.disabled = true; btn.textContent = 'Connecting…';
  const s = new GuestSession(pickTransport());
  startSession(s);
  try {
    await s.join(code, name);
    if (!s.state) showLobby();
  } catch (e) {
    s.closed = true;
    session = null;
    $('#home-error').textContent = e.message;
    selectTab('online');
  } finally {
    btn.disabled = false; btn.textContent = 'Join room';
  }
}

// ---------------------------------------------------------------- lobby

function showLobby() {
  setScreen('lobby');
  renderLobby();
}

function renderLobby() {
  if (!session || session.state) return;
  const host = session.isHostLike();
  $('#room-code').textContent = session.code || '';
  const link = `${location.origin}${location.pathname}?join=${session.code}`;
  $('#share-link').value = link;
  const box = $('#lobby-seats');
  box.innerHTML = '';
  session.seats.forEach((seat, i) => {
    const mine = seat.clientId === CLIENT_ID;
    const canColor = mine || (host && seat.bot);
    box.append(seatRow(seat, {
      editableName: false,
      onColor: canColor ? () => {
        const c = freeColor(session.seats.filter((x) => x !== seat), seat.color);
        if (host) { seat.color = c; session.lobbyChanged(); } else session.updateSeat({ color: c });
      } : null,
      onRemove: host && (seat.bot || (!mine && !session.online.has(seat.clientId))) ? () => { session.seats.splice(i, 1); session.lobbyChanged(); } : null,
      kind: seat.bot ? 'Computer' : mine ? 'You' : (i === 0 ? 'Host' : 'Player'),
      online: seat.bot ? undefined : session.online.has(seat.clientId),
    }));
  });
  $('#lobby-add-bot').disabled = session.seats.length >= 6;
  $('#lobby-start').disabled = session.seats.length < 2;
  optionsForm($('#lobby-options'), session, host, (k, v) => { applyOption(session, k, v); session.lobbyChanged(); });
  $('#lobby-wait').textContent = `Waiting for the host to start the game (${plural(session.seats.length, 'player')} so far).`;
}

$('#copy-link').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#share-link').value); toast('Invite link copied.', 'info'); } catch { $('#share-link').select(); }
});
$('#lobby-add-bot').addEventListener('click', () => {
  if (session.seats.length >= 6) return;
  session.seats.push({ name: botName(session.seats), color: freeColor(session.seats), bot: true, clientId: null });
  session.lobbyChanged();
});
$('#lobby-start').addEventListener('click', () => {
  if (session.seats.length < 2) { $('#lobby-error').textContent = 'Add a computer or wait for a friend: you need at least 2 players.'; return; }
  session.mapId = concreteMapId(session.mapId);
  offerTutorial = true;
  hold('ask', true);
  session.start();
});
$('#lobby-leave').addEventListener('click', () => leaveToHome());

// ---------------------------------------------------------------- session wiring

function startSession(s) {
  if (session && session !== s) session.leave();
  session = s;
  lastState = null;
  feed = []; feedSeen = new Set();
  coach.stop();
  holds.ask = holds.coach = false;
  offerTutorial = false;
  resetUi();
  s.botSpeed = localStorage.getItem(FAST_KEY) === '1' ? 0.3 : 1;
  s.on((kind, data) => {
    if (session !== s) return;
    switch (kind) {
      case 'state':
        if (app.dataset.screen === 'lobby') offerTutorial = true;
        if (app.dataset.screen !== 'game') enterGame();
        onState(data);
        break;
      case 'lobby':
        if (!s.state) { if (app.dataset.screen !== 'lobby') showLobby(); else renderLobby(); }
        break;
      case 'presence':
        if (s.state) renderPlayers(); else renderLobby();
        break;
      case 'chat':
        addFeed({ chat: true, ...data });
        if (s.state) renderLog();
        break;
      case 'error':
        toast(data);
        break;
      case 'status':
        if (data === 'reconnecting') toast('Connection to the host lost. Reconnecting…');
        else if (data === 'connected' && s.state) toast('Connected.', 'info');
        else if (data === 'lost') toast('Could not reconnect to the host.');
        break;
      case 'fatal':
        leaveToHome(data);
        break;
    }
  });
}

function enterGame() {
  setScreen('game');
  $('#chat-form').hidden = session.role === 'local';
  $('#fast-bots').checked = localStorage.getItem(FAST_KEY) === '1';
  if (session.state) { ensureBoard(session.state.mapId); onState(session.state); }
  if (offerTutorial) {
    offerTutorial = false;
    if (session.mySeats().length) askTutorial();
    else hold('ask', false);
  }
}

function askTutorial() {
  const d = $('#ask-tutorial');
  hold('ask', true);
  d.returnValue = '';
  d.showModal();
}

$('#tutorial-btn').addEventListener('click', () => {
  if (!session?.state || !session.mySeats().length) { toast('The tutorial needs a player on this device.'); return; }
  if (session.state.phase === 'gameover') return;
  if (localStorage.getItem(FAST_KEY) !== '1') session.botSpeed = 1.5;
  coach.start();
});

$('#ask-tutorial').addEventListener('close', () => {
  const d = $('#ask-tutorial');
  if (!session?.state) return;
  if (d.returnValue === 'tutorial') {
    if (localStorage.getItem(FAST_KEY) !== '1') session.botSpeed = 1.5;
    coach.start();
  }
  hold('ask', false);
  render();
});

function leaveToHome(error) {
  coach.stop();
  $('#ask-tutorial').open && $('#ask-tutorial').close('cancel');
  if (session) session.leave();
  session = null;
  lastState = null;
  resetUi();
  $('#gameover').open && $('#gameover').close();
  ensureBoard('earth');
  board.update(null, []);
  setScreen('home');
  history.replaceState(null, '', location.pathname);
  $('#home-error').textContent = error || '';
  showResume();
}

$('#leave-game').addEventListener('click', () => {
  const s = session;
  const msg = s.role === 'local' ? 'Leave this game? It is saved on this device and you can resume it later.'
    : s.role === 'host' ? 'Leave the game? Your browser runs this online game, so it stops for everyone. You can resume it from the start screen later.'
      : 'Leave this online game?';
  if (confirm(msg)) leaveToHome();
});
$('#fast-bots').addEventListener('change', (e) => {
  localStorage.setItem(FAST_KEY, e.target.checked ? '1' : '0');
  if (session) session.botSpeed = e.target.checked ? 0.3 : 1;
});
$('#chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const inp = $('#chat-input');
  const text = inp.value.trim();
  if (text && session) session.say(text);
  inp.value = '';
});
document.querySelectorAll('[data-open="rules"]').forEach((b) => b.addEventListener('click', () => $('#rules').showModal()));
$('#gameover').addEventListener('close', () => { if ($('#gameover').returnValue === 'home') leaveToHome(); });

// ---------------------------------------------------------------- game state

function resetUi() {
  Object.assign(ui, { sel: -1, target: -1, fortTo: -1, moveN: 0, occupyN: 0 });
  ui.cards = new Set();
  if (board) board.aim(-1, -1);
}

function addFeed(entry) {
  feed.push(entry);
  if (feed.length > 200) feed.splice(0, feed.length - 200);
}

/** The player this device acts for right now, or -1. */
function actor() {
  const s = session?.state;
  if (!s || s.phase === 'gameover') return -1;
  return session.mySeats().includes(s.turn) ? s.turn : -1;
}

function onState(s) {
  const prev = lastState;
  lastState = s;
  ensureBoard(s.mapId);
  for (const entry of s.log) {
    const key = entry.seq + '|' + entry.text;
    if (!feedSeen.has(key)) { feedSeen.add(key); addFeed(entry); }
  }
  // keep selections only if they still make sense
  const me = actor();
  if (!prev || prev.turn !== s.turn || prev.phase !== s.phase || me < 0) {
    const keepAttack = prev && prev.turn === s.turn && s.phase === 'attack' && (prev.phase === 'attack' || prev.phase === 'occupy');
    if (!keepAttack) resetUi();
  }
  if (ui.sel >= 0 && (s.owner[ui.sel] !== s.turn || (s.phase === 'attack' && s.armies[ui.sel] < 2))) { ui.sel = -1; ui.target = -1; }
  if (ui.target >= 0 && s.owner[ui.target] === s.turn) ui.target = -1;
  if (s.phase === 'occupy' && (!prev || prev.phase !== 'occupy')) ui.occupyN = s.pending.max;
  ui.cards = new Set([...ui.cards].filter((i) => i < (s.players[s.turn]?.cards.length || 0)));

  if (s.battle) shownBattle = s.battle;
  else if (!prev || prev.turn !== s.turn) shownBattle = null;
  // effects
  if (prev && s.battle && s.seq !== prev.seq) {
    board.arrow(s.battle.from, s.battle.to, 'attack');
    if (s.battle.defLoss) board.boom(s.battle.to);
    if (s.battle.attLoss) setTimeout(() => board.boom(s.battle.from), 120);
  } else if (prev && s.changed?.length === 2 && s.seq !== prev.seq && !s.battle) {
    board.arrow(s.changed[0], s.changed[1], 'move');
  }
  if (prev && s.changed?.length && s.seq !== prev.seq) board.flash(s.changed);
  if (prev && prev.turn !== s.turn && s.phase !== 'gameover' && s.phase !== 'setup') {
    const pl = s.players[s.turn];
    const mine = session.mySeats();
    if (mine.includes(s.turn)) banner(mine.length > 1 ? `${pl.name}: your turn` : 'Your turn', color(pl));
  }
  if (s.phase === 'gameover' && (!prev || prev.phase !== 'gameover')) setTimeout(() => showGameOver(s), prev ? 900 : 0);
  if (prev && s.battle?.conquered && session.mySeats().includes(s.battle.attacker)) {
    const t = getMap(s.mapId).territories[s.battle.to];
    banner(`${t.name} captured`, color(s.players[s.battle.attacker]));
  }
  render();
}

function render() {
  const s = session?.state;
  if (!s || !board) return;
  const map = board.map;
  const colors = s.players.map(color);
  const me = actor();
  const marks = {};
  if (me >= 0) {
    if ((s.phase === 'setup' || s.phase === 'reinforce')) owned(s, me).forEach((t) => (marks[t] = 'mine'));
    if (s.phase === 'attack' && ui.sel >= 0) {
      marks.dimOthers = true;
      marks[ui.sel] = 'sel';
      for (const n of map.territories[ui.sel].adj) if (s.owner[n] !== me) marks[n] = n === ui.target ? 'aimed' : 'target';
    }
    if (s.phase === 'occupy') { marks[s.pending.from] = 'sel'; marks[s.pending.to] = 'aimed'; }
    if (s.phase === 'fortify' && ui.sel >= 0) {
      marks.dimOthers = true;
      marks[ui.sel] = 'sel';
      owned(s, me).forEach((t) => { if (t !== ui.sel && canFortify(map, s, ui.sel, t)) marks[t] = t === ui.fortTo ? 'aimed' : 'target'; });
    }
  }
  board.update(s, colors, marks);
  if (s.phase === 'attack' && ui.sel >= 0 && ui.target >= 0) board.aim(ui.sel, ui.target);
  else if (s.phase === 'fortify' && ui.sel >= 0 && ui.fortTo >= 0) board.aim(ui.sel, ui.fortTo);
  else board.aim(-1, -1);
  renderTurn();
  renderAction();
  renderDice();
  renderHand();
  renderPlayers();
  renderContinents();
  renderLog();
  coach.update();
}

function dispatch(action) {
  if (!session) return;
  const err = session.dispatch(action);
  if (err) toast(err);
}

// ---------------------------------------------------------------- board interaction

function onTerritoryClick(t, e) {
  const s = session?.state;
  const me = actor();
  if (!s || me < 0) return;
  const map = board.map;
  const T = map.territories;
  switch (s.phase) {
    case 'setup':
    case 'reinforce': {
      if (s.owner[t] !== me) { toast('Deploy troops to your own territories.'); return; }
      const left = s.phase === 'setup' ? s.setupLeft[me] : s.reinforcements;
      const n = e?.shiftKey ? left : Math.min(ui.placeN === 'all' ? left : ui.placeN, left);
      dispatch({ type: 'place', player: me, t, n });
      break;
    }
    case 'attack': {
      if (s.owner[t] === me) {
        if (s.armies[t] < 2) { toast('A territory needs at least 2 armies to attack.'); return; }
        if (!T[t].adj.some((a) => s.owner[a] !== me)) { toast(`${T[t].name} has no enemy neighbours.`); return; }
        ui.sel = ui.sel === t ? -1 : t; ui.target = -1;
        ui.dice = Math.min(3, s.armies[t] - 1);
        render();
      } else if (ui.sel >= 0 && T[ui.sel].adj.includes(t)) {
        if (ui.target === t) attack('attack');
        else { ui.target = t; ui.dice = Math.min(3, s.armies[ui.sel] - 1); render(); }
      } else if (ui.sel >= 0) {
        toast(`${T[t].name} doesn't border ${T[ui.sel].name}.`);
      } else {
        // pick the strongest of my neighbours as the attacker
        const from = T[t].adj.filter((a) => s.owner[a] === me && s.armies[a] >= 2).sort((a, b) => s.armies[b] - s.armies[a])[0];
        if (from === undefined) { toast(`None of your neighbouring territories can attack ${T[t].name}.`); return; }
        ui.sel = from; ui.target = t; ui.dice = Math.min(3, s.armies[from] - 1);
        render();
      }
      break;
    }
    case 'fortify': {
      if (s.owner[t] !== me) { toast('Move troops between your own territories.'); return; }
      if (ui.sel >= 0 && t !== ui.sel && canFortify(map, s, ui.sel, t)) {
        ui.fortTo = t; ui.moveN = Math.max(1, Math.ceil((s.armies[ui.sel] - 1) / 2)) ;
        render();
      } else if (s.armies[t] >= 2) {
        ui.sel = ui.sel === t ? -1 : t; ui.fortTo = -1; render();
      } else toast(`${T[t].name} has only 1 army: it must stay.`);
      break;
    }
  }
}

function onTerritoryAlt(t) {
  const s = session?.state;
  const me = actor();
  if (!s || me < 0) return;
  if ((s.phase === 'setup' || s.phase === 'reinforce') && s.owner[t] === me) {
    const left = s.phase === 'setup' ? s.setupLeft[me] : s.reinforcements;
    dispatch({ type: 'place', player: me, t, n: Math.min(5, left) });
  } else if (s.phase === 'attack' && ui.sel >= 0 && s.owner[t] !== me && board.map.territories[ui.sel].adj.includes(t)) {
    ui.target = t;
    attack('blitz');
  }
}

function attack(type) {
  const s = session.state;
  dispatch({ type, player: actor(), from: ui.sel, to: ui.target, dice: ui.dice });
  const after = session.state;
  if (after && after !== s && after.owner[ui.target] === after.turn) ui.target = -1;
}

const tooltip = $('#tooltip');
function onHover(t, e) {
  if (t < 0 || !board) { tooltip.hidden = true; return; }
  const s = session?.state;
  const map = board.map;
  const T = map.territories[t];
  const ct = map.continents[T.continent];
  let html = `<b>${esc(T.name)}</b><div class="tt-sub">${esc(ct.name)} · +${ct.bonus} when held</div>`;
  if (s) {
    const pl = s.players[s.owner[t]];
    html += `<div><span style="color:${color(pl)}">■</span> ${esc(pl.name)} · ${plural(s.armies[t], 'army')}</div>`;
    const me = actor();
    if (me >= 0 && s.phase === 'attack' && ui.sel >= 0 && ui.target !== t && s.owner[t] !== me && map.territories[ui.sel].adj.includes(t)) html += '<div class="tt-sub">Click to target · right-click to blitz</div>';
    else if (me >= 0 && s.phase === 'attack' && ui.target === t) html += '<div class="tt-sub">Click again to roll</div>';
  }
  tooltip.innerHTML = html;
  tooltip.hidden = false;
  positionTooltip(e);
}
function positionTooltip(e) {
  if (!e || tooltip.hidden) return;
  const r = $('#board-wrap').getBoundingClientRect();
  let x = e.clientX - r.left + 14, y = e.clientY - r.top + 14;
  if (x + 240 > r.width) x = e.clientX - r.left - 250;
  if (y + 80 > r.height) y = e.clientY - r.top - 80;
  tooltip.style.left = x + 'px'; tooltip.style.top = y + 'px';
}

// ---------------------------------------------------------------- panel

function renderTurn() {
  const s = session.state;
  const pl = s.players[s.turn];
  const header = $('#turn');
  const who = s.phase === 'gameover' ? s.players[s.winner] : pl;
  const tag = s.phase === 'gameover' ? 'Victory' : s.phase === 'setup' ? 'Opening deployment' : `Round ${s.round}`;
  header.innerHTML = '';
  header.append(
    h('span', { class: 'chip', style: { background: color(who) } }),
    h('div', { style: { minWidth: 0 } }, h('div', { class: 'who' }, who.name), h('div', { class: 'sub' }, tag + (who.bot ? ' · computer' : ''))),
  );
  const order = ['reinforce', 'attack', 'fortify'];
  const cur = s.phase === 'setup' ? 'reinforce' : s.phase === 'occupy' ? 'attack' : s.phase;
  const ci = order.indexOf(cur);
  document.querySelectorAll('#steps li').forEach((li, i) => {
    li.classList.toggle('on', i === ci);
    li.classList.toggle('done', ci > i);
  });
}

function btn(label, onclick, cls = '', attrs = {}) {
  return h('button', { type: 'button', class: 'btn ' + cls, onclick, ...attrs }, label);
}

function placeAmountPicker(left) {
  const wrap = h('div', { class: 'dice-choice', role: 'group', 'aria-label': 'Armies per click' });
  for (const v of [1, 5, 'all']) {
    wrap.append(btn(v === 'all' ? `All ${left}` : `+${v}`, () => { ui.placeN = v; renderAction(); }, 'small', { 'aria-pressed': String(ui.placeN === v) }));
  }
  return wrap;
}

function renderAction() {
  const s = session.state;
  const box = $('#action');
  box.innerHTML = '';
  const map = board.map;
  const T = map.territories;
  const me = actor();
  const pl = s.players[s.turn];

  if (s.phase === 'gameover') {
    box.append(h('p', {}, `${s.players[s.winner].name} controls the world.`),
      h('div', { class: 'btns' }, btn('Results', () => showGameOver(s)), btn('New game', () => leaveToHome(), 'primary')));
    return;
  }
  if (me < 0) {
    const who = pl.bot ? 'The computer is' : `${pl.name} is`;
    const doing = { setup: 'deploying troops', reinforce: 'reinforcing', attack: 'attacking', occupy: 'moving in', fortify: 'moving troops' }[s.phase];
    box.append(h('p', { class: 'waiting' }, h('span', { class: 'spinner' }), `${who} ${doing}…`));
    if (!pl.bot && session.role !== 'local' && !session.online.has(pl.clientId)) box.append(h('p', { class: 'hint' }, `${pl.name} is not connected.${session.role === 'host' ? ' You can hand their army to the computer in the list below.' : ''}`));
    return;
  }

  switch (s.phase) {
    case 'setup': {
      const left = s.setupLeft[me];
      box.append(
        h('p', {}, h('span', { class: 'big-num' }, left), ' troops to deploy'),
        h('p', { class: 'hint' }, 'Click your territories to place them. Players take turns until everyone has deployed.'),
        placeAmountPicker(left),
        h('div', { class: 'btns' }, btn('Deploy the rest automatically', () => dispatch({ type: 'autoPlace', player: me }))),
      );
      break;
    }
    case 'reinforce': {
      const n = owned(s, me).length;
      const { bonus, held } = continentBonus(map, s, me);
      const mustTrade = s.players[me].cards.length >= 5;
      box.append(
        h('p', {}, h('span', { class: 'big-num' }, s.reinforcements), ' reinforcements'),
        h('p', { class: 'hint' }, `${Math.max(3, Math.floor(n / 3))} for ${plural(n, 'territory').replace('territorys', 'territories')}` + (bonus ? `, ${bonus} from ${held.map((c) => map.continents[c].name).join(', ')}` : '') + '. Card trades add more.'),
      );
      if (mustTrade) box.append(h('p', { class: 'form-error' }, 'You hold 5 cards: trade a set below before deploying.'));
      else {
        box.append(placeAmountPicker(s.reinforcements),
          h('div', { class: 'btns' }, btn('Deploy automatically', () => dispatch({ type: 'autoPlace', player: me }))));
      }
      break;
    }
    case 'attack': {
      if (ui.sel < 0) {
        box.append(h('p', {}, 'Choose where to attack from: one of your territories with 2 or more armies. Or click an enemy territory directly.'));
        box.append(h('div', { class: 'btns' }, btn('Done attacking', () => dispatch({ type: 'endAttack', player: me }), 'primary')));
      } else if (ui.target < 0) {
        box.append(h('p', {}, `Attacking from `, h('b', {}, T[ui.sel].name), ` (${s.armies[ui.sel]}). Pick an enemy neighbour.`));
        box.append(h('div', { class: 'btns' }, btn('Cancel', () => { ui.sel = -1; render(); }), btn('Done attacking', () => dispatch({ type: 'endAttack', player: me }), 'primary')));
      } else {
        const def = s.players[s.owner[ui.target]];
        const maxDice = Math.min(3, s.armies[ui.sel] - 1);
        ui.dice = Math.min(ui.dice, maxDice) || maxDice;
        box.append(h('div', { class: 'vs' },
          h('div', { style: { '--c': color(pl) } }, h('div', { class: 'n' }, s.armies[ui.sel]), h('div', { class: 't' }, T[ui.sel].name)),
          h('b', {}, 'vs'),
          h('div', { style: { '--c': color(def) } }, h('div', { class: 'n' }, s.armies[ui.target]), h('div', { class: 't' }, `${T[ui.target].name} · ${def.name}`)),
        ));
        const dice = h('div', { class: 'dice-choice', role: 'group', 'aria-label': 'Attack dice' });
        for (let d = 1; d <= 3; d++) dice.append(btn(`${d} ${d === 1 ? 'die' : 'dice'}`, () => { ui.dice = d; renderAction(); }, 'small', { 'aria-pressed': String(ui.dice === d), disabled: d > maxDice }));
        box.append(dice);
        box.append(h('div', { class: 'btns' },
          btn('Attack', () => attack('attack'), 'primary'),
          btn('Blitz', () => attack('blitz'), 'danger', { title: 'Keep attacking until the territory falls or you are down to 1 army' }),
        ));
        box.append(h('div', { class: 'btns' }, btn('Change target', () => { ui.target = -1; render(); }, 'small quiet'), btn('Done attacking', () => dispatch({ type: 'endAttack', player: me }), 'small quiet')));
      }
      break;
    }
    case 'occupy': {
      const { from, to, min, max } = s.pending;
      ui.occupyN = Math.min(max, Math.max(min, ui.occupyN || max));
      const out = h('b', {}, ui.occupyN);
      const range = h('input', { type: 'range', min, max, value: ui.occupyN, 'aria-label': 'Armies to move in', oninput: (e) => { ui.occupyN = +e.target.value; out.textContent = ui.occupyN; } });
      box.append(
        h('p', {}, h('b', {}, T[to].name), ' captured! Move troops in from ', T[from].name, '.'),
        h('label', { class: 'range' }, range, out),
        h('div', { class: 'btns' },
          btn(`Move ${min}`, () => dispatch({ type: 'occupy', player: me, n: min }), 'small'),
          btn('Move', () => dispatch({ type: 'occupy', player: me, n: ui.occupyN }), 'primary'),
          btn(`Move all ${max}`, () => dispatch({ type: 'occupy', player: me, n: max }), 'small')),
      );
      break;
    }
    case 'fortify': {
      const endBtn = btn('End turn', () => dispatch({ type: 'endTurn', player: me }), ui.fortTo >= 0 ? 'quiet' : 'primary');
      if (ui.sel < 0) {
        box.append(h('p', {}, 'Move troops once: pick a territory to move from, then where to. ', s.settings.fortify === 'adjacent' ? 'Only to a neighbour.' : 'Any territory linked through yours.'), h('div', { class: 'btns' }, endBtn));
      } else if (ui.fortTo < 0) {
        box.append(h('p', {}, 'Moving from ', h('b', {}, T[ui.sel].name), '. Pick a destination.'), h('div', { class: 'btns' }, btn('Cancel', () => { ui.sel = -1; render(); }), endBtn));
      } else {
        const max = s.armies[ui.sel] - 1;
        ui.moveN = Math.min(max, Math.max(1, ui.moveN));
        const out = h('b', {}, ui.moveN);
        const range = h('input', { type: 'range', min: 1, max, value: ui.moveN, 'aria-label': 'Armies to move', oninput: (e) => { ui.moveN = +e.target.value; out.textContent = ui.moveN; } });
        box.append(
          h('p', {}, T[ui.sel].name, ' → ', h('b', {}, T[ui.fortTo].name)),
          h('label', { class: 'range' }, range, out),
          h('div', { class: 'btns' },
            btn('Cancel', () => { ui.fortTo = -1; render(); }, 'small'),
            btn('Move and end turn', () => dispatch({ type: 'fortify', player: me, from: ui.sel, to: ui.fortTo, n: ui.moveN }), 'primary')),
          h('div', { class: 'btns' }, endBtn),
        );
      }
      break;
    }
  }
}

function renderDice() {
  const s = session.state;
  const tray = $('#dice');
  tray.innerHTML = '';
  const b = s.battle || shownBattle;
  if (!b) return;
  const T = board.map.territories;
  const ac = color(s.players[b.attacker]), dc = color(s.players[b.defender]);
  const n = Math.min(b.att.length, b.def.length);
  const row = (lbl, dice, c, other, attackerSide) => h('div', { class: 'dice-row' },
    h('span', { class: 'lbl' }, lbl),
    dice.map((v, i) => {
      const lost = i < n && (attackerSide ? v <= other[i] : v < other[i]);
      return h('span', { class: 'die' + (lost ? ' lost' : ''), style: { '--c': c } }, v);
    }));
  tray.append(row('Attack', b.att, ac, b.def, true), row('Defence', b.def, dc, b.att, false));
  const summary = b.rounds > 1
    ? `${b.rounds} rounds: attacker lost ${b.attLoss}, defender lost ${b.defLoss}.`
    : `Attacker lost ${b.attLoss}, defender lost ${b.defLoss}.`;
  tray.append(h('div', { class: 'dice-result' }, `${T[b.from].name} → ${T[b.to].name}. ${summary}`, b.conquered ? h('b', {}, ' Captured!') : ''));
}

const CARD_ICON = [
  '<svg viewBox="0 0 34 30"><rect x="2" y="5" width="30" height="20" rx="1" fill="none" stroke="currentColor" stroke-width="2"/><path d="M2 5L32 25M32 5L2 25" stroke="currentColor" stroke-width="2"/></svg>',
  '<svg viewBox="0 0 34 30"><rect x="2" y="5" width="30" height="20" rx="1" fill="none" stroke="currentColor" stroke-width="2"/><rect x="8" y="10" width="18" height="10" rx="5" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
  '<svg viewBox="0 0 34 30"><rect x="2" y="5" width="30" height="20" rx="1" fill="none" stroke="currentColor" stroke-width="2"/><path d="M7 10L17 15L7 20ZM27 10L17 15L27 20Z" fill="currentColor"/></svg>',
  '<svg viewBox="0 0 34 30"><path d="M17 3l3.6 7.4 8.1 1.2-5.9 5.7 1.4 8.1L17 21.6l-7.2 3.8 1.4-8.1-5.9-5.7 8.1-1.2z" fill="currentColor"/></svg>',
];

function renderHand() {
  const s = session.state;
  const box = $('#hand');
  box.innerHTML = '';
  const mine = session.mySeats();
  const me = actor();
  const p = me >= 0 ? me : (mine.length === 1 ? mine[0] : -1);
  if (p < 0 || s.phase === 'gameover') return;
  const hand = s.players[p].cards;
  if (!hand.length && s.phase !== 'reinforce') return;
  const canTrade = me === p && s.phase === 'reinforce';
  const T = board.map.territories;
  const sel = [...ui.cards];
  const value = sel.length === 3 ? setValue(sel.map((i) => hand[i].kind)) : 0;
  const extra = value ? sel.filter((i) => hand[i].t >= 0 && s.owner[hand[i].t] === p).length * 2 : 0;
  box.append(h('div', { class: 'hand-head' }, h('h2', { class: 'sub' }, `Cards (${hand.length})`), hand.length >= 3 && canTrade ? btn('Best set', () => {
    const b = bestSet(board.map, s, p);
    if (!b) { toast('No set in your hand yet: you need three of a kind, one of each, or a Special Ops card with a pair.'); return; }
    ui.cards = new Set(b.idx); renderHand(); coach.update();
  }, 'small quiet') : ''));
  if (!hand.length) { box.append(h('p', { class: 'hint' }, 'Capture at least one territory in a turn to earn a card.')); return; }
  const row = h('div', { class: 'cards' });
  hand.forEach((c, i) => {
    const ownsIt = c.t >= 0 && s.owner[c.t] === p;
    const el = h('button', {
      type: 'button', class: 'card', 'aria-pressed': String(ui.cards.has(i)), disabled: !canTrade,
      title: c.t >= 0 ? `${CARD_NAMES[c.kind]} · ${T[c.t].name}${ownsIt ? ' (you hold it: +2 when traded)' : ''}` : 'Special Ops: counts as any unit',
      onclick: () => { if (ui.cards.has(i)) ui.cards.delete(i); else if (ui.cards.size < 3) ui.cards.add(i); renderHand(); coach.update(); },
    });
    el.innerHTML = `<span class="kind">${CARD_NAMES[c.kind]}</span>${CARD_ICON[c.kind]}<span class="${ownsIt ? 'own' : ''}">${c.t >= 0 ? esc(T[c.t].name) : 'Any unit'}</span>`;
    row.append(el);
  });
  box.append(row);
  if (canTrade) {
    box.append(h('div', { class: 'btns', style: { display: 'flex', gap: '6px', alignItems: 'center' } },
      btn(value ? `Trade for ${value + extra} armies` : 'Pick 3 cards to trade', () => dispatch({ type: 'trade', player: p, cards: sel }), value ? 'primary' : '', { disabled: !value })));
  }
}

function renderPlayers() {
  const s = session?.state;
  if (!s) return;
  const list = $('#players');
  list.innerHTML = '';
  const mine = session.mySeats();
  s.players.forEach((pl, i) => {
    const terr = owned(s, i);
    const armies = terr.reduce((a, t) => a + s.armies[t], 0);
    const tags = [];
    if (pl.bot) tags.push(pl.clientId ? 'computer stand-in' : 'computer');
    else if (mine.includes(i) && session.role !== 'local') tags.push('you');
    if (session.role !== 'local' && !pl.bot && pl.clientId && !session.online.has(pl.clientId)) tags.push('offline');
    let action = null;
    if (session.role === 'host' && pl.alive && pl.clientId && pl.clientId !== CLIENT_ID) {
      if (!pl.bot && !session.online.has(pl.clientId)) action = btn('Let the computer play', () => session.setBot(i, true), 'small quiet takeover');
      else if (pl.bot && session.online.has(pl.clientId)) action = btn('Give back control', () => session.setBot(i, false), 'small quiet takeover');
    }
    list.append(h('li', { class: (i === s.turn && s.phase !== 'gameover' ? 'current ' : '') + (pl.alive ? '' : 'dead'), style: { '--c': color(pl) } },
      h('span', { class: 'bar' }),
      h('div', { style: { minWidth: 0 } }, h('div', { class: 'nm' }, pl.name), h('div', { class: 'meta' }, tags.join(' · ') || (pl.alive ? '' : 'eliminated')), action),
      h('div', { class: 'stat' }, h('b', {}, terr.length), ' terr · ', h('b', {}, armies), ' armies', h('br'), plural(pl.cards.length, 'card')),
    ));
  });
}

function renderContinents() {
  const s = session.state;
  const map = board.map;
  const list = $('#continents');
  list.innerHTML = '';
  for (const c of map.continents) {
    const holder = c.territories.every((t) => s.owner[t] === s.owner[c.territories[0]]) ? s.owner[c.territories[0]] : -1;
    const meter = h('span', { class: 'meter' }, c.territories.map((t) => h('i', { style: { '--c': color(s.players[s.owner[t]]) }, title: map.territories[t].name })));
    list.append(h('li', {},
      h('span', { class: holder >= 0 ? 'held' : '' }, c.name, holder >= 0 ? ` · ${s.players[holder].name}` : ''),
      meter,
      h('b', {}, `+${c.bonus}`)));
  }
}

function renderLog() {
  const s = session.state;
  const list = $('#log');
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 30;
  list.innerHTML = '';
  for (const e of feed.slice(-120)) {
    if (e.chat) {
      const c = e.color >= 0 ? COLORS[e.color]?.hex : null;
      list.append(e.name ? h('li', { class: 'chat', style: { '--c': c } }, h('b', {}, e.name + ': '), e.text) : h('li', { class: 'sys' }, e.text));
    } else {
      const c = e.p >= 0 && s.players[e.p] ? color(s.players[e.p]) : null;
      list.append(h('li', { style: c ? { '--c': c } : {} }, e.text));
    }
  }
  if (atBottom || feed.length < 12) list.scrollTop = list.scrollHeight;
}

function showGameOver(s) {
  const d = $('#gameover');
  const w = s.players[s.winner];
  const mine = session?.mySeats() || [];
  $('#gameover-title').textContent = mine.includes(s.winner) ? (mine.length > 1 ? `${w.name} wins!` : 'Victory!') : `${w.name} wins`;
  const body = $('#gameover-body');
  body.innerHTML = '';
  body.append(h('p', {}, `${w.name} took the whole world in ${plural(s.round, 'round')}.`));
  const table = h('table', { class: 'results' }, h('tr', {}, h('th', {}, 'General'), h('th', {}, 'Captured'), h('th', {}, 'Lost'), h('th', {}, 'Armies destroyed')));
  s.players.forEach((pl, i) => table.append(h('tr', {},
    h('td', {}, h('span', { style: { color: color(pl) } }, '■ '), pl.name),
    h('td', {}, s.stats[i].conquered), h('td', {}, s.stats[i].lost), h('td', {}, s.stats[i].armiesKilled))));
  body.append(table);
  if (!d.open) d.showModal();
}

// keyboard shortcuts
document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, select, textarea, dialog') || app.dataset.screen !== 'game') return;
  const s = session?.state;
  const me = actor();
  if (e.key === 'Escape') { ui.sel = -1; ui.target = -1; ui.fortTo = -1; if (s) render(); }
  if (!s || me < 0) return;
  if (e.key === 'Enter') {
    if (s.phase === 'attack' && ui.target >= 0) attack('attack');
    else if (s.phase === 'occupy') dispatch({ type: 'occupy', player: me, n: ui.occupyN || s.pending.max });
  } else if (e.key === 'b' && s.phase === 'attack' && ui.target >= 0) attack('blitz');
  else if (e.key === 'e') {
    if (s.phase === 'attack') dispatch({ type: 'endAttack', player: me });
    else if (s.phase === 'fortify') dispatch({ type: 'endTurn', player: me });
  }
});

// ---------------------------------------------------------------- boot

function boot() {
  $('#my-name').value = localStorage.getItem(NAME_KEY) || '';
  initLocalSeats();
  renderLocalSeats();
  optionsForm($('#local-options'), local, true, (k, v) => applyOption(local, k, v));
  ensureBoard('earth');
  board.update(null, []);
  const join = new URLSearchParams(location.search).get('join');
  if (join) {
    selectTab('online');
    $('#join-code').value = cleanCode(join);
    $('#join-btn').focus();
  }
  showResume();
  setScreen('home');
}

boot();
