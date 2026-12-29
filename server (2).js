const http = require('http'), fs = require('fs'), crypto = require('crypto');
const { WebSocketServer } = require('ws');
const TOKEN = process.env.BOT_TOKEN, APP = process.env.APP_NAME || 'durak', PORT = process.env.PORT || 3000;
if (!TOKEN) throw new Error('BOT_TOKEN kerak');

const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(fs.readFileSync(__dirname + '/index.html'));
});

// Telegram foydalanuvchisini tekshirish
function auth(initData) {
  const p = new URLSearchParams(initData), hash = p.get('hash');
  p.delete('hash');
  const str = [...p].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const key = crypto.createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  if (crypto.createHmac('sha256', key).update(str).digest('hex') !== hash) return null;
  if (Date.now() / 1000 - p.get('auth_date') > 86400) return null;
  return JSON.parse(p.get('user'));
}

const rooms = new Map();
const R = '6 7 8 9 10 J Q K A'.split(' '), S = ['♠', '♥', '♦', '♣'];
const rank = c => R.indexOf(c.slice(0, -1)), suit = c => c.slice(-1);
const beats = (a, d, t) => suit(a) === suit(d) ? rank(d) > rank(a) : suit(d) === t;
const nextIn = (g, i) => { for (let k = 1; k <= g.players.length; k++) { const j = (i + k) % g.players.length; if (g.players[j].hand.length) return j; } return i; };

function start(g) {
  const deck = S.flatMap(s => R.map(r => r + s));
  for (let i = deck.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [deck[i], deck[j]] = [deck[j], deck[i]]; }
  g.players.forEach(p => p.hand = deck.splice(0, 6));
  g.trumpCard = deck[0] || g.players.at(-1).hand.at(-1);
  g.trump = suit(g.trumpCard);
  g.deck = deck;
  let best = 99; g.att = 0;
  g.players.forEach((p, i) => p.hand.forEach(c => { if (suit(c) === g.trump && rank(c) < best) { best = rank(c); g.att = i; } }));
  g.state = 'play'; g.loser = null;
  newRound(g);
}
function newRound(g) {
  g.def = nextIn(g, g.att); g.table = []; g.passed = new Set();
  g.limit = Math.min(6, g.players[g.def].hand.length);
}
function endRound(g, took) {
  const d = g.players[g.def], n = g.players.length;
  if (took) d.hand.push(...g.table.flat().filter(Boolean));
  const order = [g.att, ...g.players.map((_, k) => (g.att + k) % n).filter(i => i !== g.att && i !== g.def), g.def];
  for (const i of order) while (g.players[i].hand.length < 6 && g.deck.length) g.players[i].hand.push(g.deck.pop());
  const left = g.players.filter(p => p.hand.length);
  if (left.length < 2) { g.state = 'end'; g.table = []; g.loser = left[0]?.name || null; return; }
  g.att = !took && d.hand.length ? g.def : nextIn(g, g.def);
  newRound(g);
}

function act(g, i, m) {
  if (m.type === 'start') { if (g.state !== 'play' && g.players.length > 1) start(g); return; }
  if (g.state !== 'play') return;
  const p = g.players[i], open = g.table.findIndex(x => !x[1]);
  if (m.type === 'card' && p.hand.includes(m.card)) {
    if (i === g.def) {
      const at = g.table.findIndex(x => !x[1] && beats(x[0], m.card, g.trump));
      if (at < 0) return;
      g.table[at][1] = m.card;
    } else {
      const ranks = g.table.flat().filter(Boolean).map(rank);
      if (g.table.length ? !ranks.includes(rank(m.card)) : i !== g.att) return;
      if (g.table.length >= g.limit) return;
      g.table.push([m.card, null]);
    }
    p.hand.splice(p.hand.indexOf(m.card), 1);
    g.passed.clear();
  } else if (m.type === 'take' && i === g.def && g.table.length) return endRound(g, true);
  else if (m.type === 'pass' && i !== g.def && g.table.length && open < 0) g.passed.add(i);
  else return;
  const allBeaten = g.table.length && g.table.every(x => x[1]);
  const waiting = g.players.some((q, k) => k !== g.def && q.hand.length && !g.passed.has(k));
  if (allBeaten && (!waiting || !g.players[g.def].hand.length || g.table.length >= g.limit)) endRound(g, false);
}

function send(g) {
  g.players.forEach((p, i) => p.ws?.readyState === 1 && p.ws.send(JSON.stringify({
    state: g.state, me: i, hand: p.hand, table: g.table, trump: g.trumpCard, deck: g.deck?.length,
    att: g.att, def: g.def, loser: g.loser,
    players: g.players.map(q => ({ name: q.name, count: q.hand.length, online: q.ws?.readyState === 1 }))
  })));
}

new WebSocketServer({ server, maxPayload: 8192 }).on('connection', ws => {
  let g, id;
  ws.on('error', () => {});
  ws.on('message', raw => {
    try {
      const m = JSON.parse(raw);
      if (m.type === 'join') {
        const u = auth(m.initData), room = String(m.room || '').slice(0, 64);
        if (!u || !room) return ws.send(JSON.stringify({ error: "O'yinni bot orqali oching." }));
        if (!rooms.has(room)) rooms.set(room, { players: [], state: 'lobby', table: [] });
        const r = rooms.get(room);
        let p = r.players.find(q => q.id === u.id);
        if (!p) {
          if (r.state === 'play' || r.players.length >= 6) return ws.send(JSON.stringify({ error: "O'yin boshlangan yoki joy qolmagan." }));
          r.players.push(p = { id: u.id, name: u.first_name, hand: [] });
        }
        p.ws = ws; g = r; id = u.id;
      } else if (g) act(g, g.players.findIndex(q => q.id === id), m);
      if (g) send(g);
    } catch (e) { console.error(e.message); }
  });
  ws.on('close', () => g && send(g));
});

// Bot
const api = (method, body) => fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
}).then(r => r.json());

async function bot() {
  const me = (await api('getMe', {})).result;
  let offset = 0;
  for (;;) {
    try {
      const res = await api('getUpdates', { offset, timeout: 30 });
      if (!res.ok) await new Promise(r => setTimeout(r, 3000));
      for (const u of res.result || []) {
        offset = u.update_id + 1;
        const msg = u.message;
        if (!/^\/(start|durak)(@|\s|$)/.test(msg?.text || '')) continue;
        const link = `https://t.me/${me.username}/${APP}?startapp=${crypto.randomBytes(6).toString('hex')}`;
        await api('sendMessage', {
          chat_id: msg.chat.id, message_thread_id: msg.is_topic_message ? msg.message_thread_id : undefined,
          text: "🃏 Durak! Ovozli chatga qo'shiling va o'yinga kiring.",
          reply_markup: { inline_keyboard: [
            [{ text: "O'yinga kirish", url: link }],
            [{ text: "Do'stlarni chaqirish", url: `https://t.me/share/url?url=${encodeURIComponent(link)}` }]
          ] }
        });
      }
    } catch (e) { console.error(e.message); await new Promise(r => setTimeout(r, 3000)); }
  }
}
server.listen(PORT, () => bot().catch(e => console.error(e.message)));
