// Transports: PeerJS (WebRTC, real online play) and a BroadcastChannel stand-in for testing in one browser.
// Both expose the same tiny interface:
//   host(code)    -> Promise<{ onConnection(cb), close() }>
//   connect(code) -> Promise<Conn>
//   Conn: { send(msg), onData(cb), onClose(cb), close() }

const PREFIX = 'conquista-v1-';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function newRoomCode() {
  let s = '';
  const buf = new Uint32Array(5);
  crypto.getRandomValues(buf);
  for (const x of buf) s += ALPHABET[x % ALPHABET.length];
  return s;
}

export function cleanCode(s) {
  return (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}

function wrapPeerConn(conn) {
  const data = [], closes = [];
  conn.on('data', (d) => data.forEach((f) => f(d)));
  conn.on('close', () => closes.forEach((f) => f()));
  conn.on('error', () => closes.forEach((f) => f()));
  return {
    send: (m) => { if (conn.open) conn.send(m); },
    onData: (f) => data.push(f),
    onClose: (f) => closes.push(f),
    close: () => conn.close(),
  };
}

function peerError(err) {
  const map = {
    'unavailable-id': 'That room code is already in use.',
    'peer-unavailable': 'No game found with that code. Check the code, and that the host still has the game open.',
    network: 'Could not reach the matchmaking server. Check your connection.',
    'server-error': 'The matchmaking server had a problem. Try again in a moment.',
    'browser-incompatible': 'This browser does not support online play (WebRTC).',
  };
  const e = new Error(map[err.type] || err.message || 'Connection failed.');
  e.type = err.type;
  return e;
}

export const PeerTransport = {
  name: 'peer',
  available: () => typeof window !== 'undefined' && !!window.Peer,
  host(code) {
    return new Promise((resolve, reject) => {
      const peer = new window.Peer(PREFIX + code, { debug: 0 });
      const cbs = [];
      let opened = false;
      peer.on('open', () => {
        opened = true;
        resolve({
          onConnection: (f) => cbs.push(f),
          close: () => peer.destroy(),
        });
      });
      peer.on('connection', (conn) => {
        conn.on('open', () => { const w = wrapPeerConn(conn); cbs.forEach((f) => f(w)); });
      });
      peer.on('disconnected', () => { if (!peer.destroyed) setTimeout(() => !peer.destroyed && peer.reconnect(), 1500); });
      peer.on('error', (err) => { if (!opened) { peer.destroy(); reject(peerError(err)); } });
    });
  },
  connect(code) {
    return new Promise((resolve, reject) => {
      const peer = new window.Peer({ debug: 0 });
      let done = false;
      const timer = setTimeout(() => { if (!done) { done = true; peer.destroy(); reject(new Error('Timed out connecting to the host.')); } }, 15000);
      peer.on('open', () => {
        const conn = peer.connect(PREFIX + code, { reliable: true, serialization: 'json' });
        conn.on('open', () => {
          if (done) return;
          done = true; clearTimeout(timer);
          const w = wrapPeerConn(conn);
          const close = w.close;
          w.close = () => { close(); peer.destroy(); };
          w.onClose(() => peer.destroy());
          resolve(w);
        });
      });
      peer.on('error', (err) => { if (!done) { done = true; clearTimeout(timer); peer.destroy(); reject(peerError(err)); } });
    });
  },
};

// Same-browser transport over BroadcastChannel (open the game in two tabs with ?transport=local).
export const LocalTransport = {
  name: 'local',
  available: () => typeof BroadcastChannel !== 'undefined',
  host(code) {
    return new Promise((resolve) => {
      const lobby = new BroadcastChannel(PREFIX + code);
      const cbs = [];
      lobby.onmessage = (e) => {
        if (e.data?.t !== 'knock') return;
        const ch = new BroadcastChannel(PREFIX + code + '-' + e.data.id);
        const data = [], closes = [];
        ch.onmessage = (ev) => {
          if (ev.data?.from !== 'g') return;
          if (ev.data.bye) closes.forEach((f) => f());
          else data.forEach((f) => f(ev.data.m));
        };
        const conn = {
          send: (m) => ch.postMessage({ from: 'h', m }),
          onData: (f) => data.push(f),
          onClose: (f) => closes.push(f),
          close: () => { ch.postMessage({ from: 'h', bye: true }); ch.close(); },
        };
        ch.postMessage({ from: 'h', hi: true });
        cbs.forEach((f) => f(conn));
      };
      resolve({ onConnection: (f) => cbs.push(f), close: () => lobby.close() });
    });
  },
  connect(code) {
    return new Promise((resolve, reject) => {
      const id = Math.random().toString(36).slice(2);
      const ch = new BroadcastChannel(PREFIX + code + '-' + id);
      const data = [], closes = [];
      const timer = setTimeout(() => { ch.close(); reject(new Error('No game found with that code.')); }, 3000);
      ch.onmessage = (ev) => {
        if (ev.data?.from !== 'h') return;
        if (ev.data.hi) {
          clearTimeout(timer);
          resolve({
            send: (m) => ch.postMessage({ from: 'g', m }),
            onData: (f) => data.push(f),
            onClose: (f) => closes.push(f),
            close: () => { ch.postMessage({ from: 'g', bye: true }); ch.close(); },
          });
        } else if (ev.data.bye) closes.forEach((f) => f());
        else data.forEach((f) => f(ev.data.m));
      };
      const lobby = new BroadcastChannel(PREFIX + code);
      lobby.postMessage({ t: 'knock', id });
      lobby.close();
    });
  },
};

export function pickTransport() {
  const q = new URLSearchParams(location.search).get('transport');
  return q === 'local' ? LocalTransport : PeerTransport;
}
