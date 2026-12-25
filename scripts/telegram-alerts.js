'use strict';
const path = require('path');
const fs = require('fs');

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TELEGRAM_CHAT_ID   = process.env.TELEGRAM_CHAT_ID   || '';
const APP_PORT = Number(process.env.PORT || 4600);


function istNow() { return new Date(Date.now() + 5.5 * 3600 * 1000); }
function fmt(v) { return v !== null && v !== undefined && !isNaN(v) ? String(v) : '-'; }
function fmtMoney(v) { return v !== null && v !== undefined && !isNaN(v) ? 'Rs ' + fmt(v) : 'Rs -'; }

async function sendTelegram(text) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
    console.warn('[telegram-alerts] missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID');
    return;
  }
  const api = 'https://api.telegram.org/bot' + TELEGRAM_BOT_TOKEN + '/sendMessage';
  const res = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, text, parse_mode: 'HTML' }) });
  const body = await res.text();
  if (!res.ok) {
    console.error('[telegram-alerts] Telegram API error', res.status, body);
  } else {
    console.log('[telegram-alerts] Telegram message sent');
  }
}

const SORTS = ['MAX_GAINS', 'SETUP_SCORE', 'STRONGEST_FLOW'];
const SIDES = ['BULL', 'BEAR'];
const STATE_FILE = path.join(__dirname, '..', 'data', 'telegram_state.json');
const SIGS_FILE  = path.join(__dirname, '..', 'data', 'telegram_last_sigs.json');

function loadJSON(file, def) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return def; } }
function saveJSON(file, obj) { const dir = path.dirname(file); if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(obj, null, 2)); }

function shouldSendOpening() {
  const state = loadJSON(STATE_FILE, { openedToday: false, date: '' });
  const now = istNow();
  const dateStr = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
  if (state.date !== dateStr) { state.openedToday = false; state.date = dateStr; saveJSON(STATE_FILE, state); }
  const istMinutes = (now.getUTCHours() * 60 + now.getUTCMinutes()) + 330;
  const istHour = Math.floor(istMinutes / 60);
  const istMin = istMinutes % 60;
  return state.openedToday === false && istHour === 9 && istMin >= 20 && istMin < 23;
}

async function fetchSnapshot(sort, side) {
  const url = 'http://127.0.0.1:' + APP_PORT + '/api/ob/live/snapshot?sort=' + sort + '&side=' + side;
  const res = await fetch(url);
  if (!res.ok) throw new Error('Snapshot ' + sort + '/' + side + ' failed: ' + res.status);
  return res.json();
}

function buildSignature(top3) {
  return top3.map(s => {
    const ob = s.g === 'BULL' ? s.bestBullOB : s.bestBearOB;
    const kl = s.keyLevels || {};
    return s.s + '|' + fmt(s.c) + '|' + (ob ? fmt(ob.bot) : '-') + '|' + (ob ? fmt(ob.top) : '-') + '|' + fmt(kl.s1) + '|' + fmt(kl.r1) + '|' + fmt(kl.r2) + '|' + fmt(kl.s2);
  }).join('|');
}

function buildStockLine(s, side) {
  const ob = s.g === 'BULL' ? s.bestBullOB : s.bestBearOB;
  const kl = s.keyLevels || {};
  let levels = '';
  if (side === 'BULL') {
    levels = 'S1 ' + fmtMoney(kl.s1) + ' R1 ' + fmtMoney(kl.r1) + ' R2 ' + fmtMoney(kl.r2) + ' S2 ' + fmtMoney(kl.s2);
  } else {
    levels = 'R1 ' + fmtMoney(kl.r1) + ' S1 ' + fmtMoney(kl.s1) + ' S2 ' + fmtMoney(kl.s2);
  }
  return s.s + ' (+' + fmt(s.c) + '%) ZONE ' + fmtMoney(ob && ob.bot) + fmtMoney(ob && ob.top) + ' ' + levels;
}

async function buildOpeningMessage() {
  const lines = [];
  const now = istNow();
  lines.push('Market Open - ' + now.toISOString().slice(0, 10) + ' 09:20 IST');
  lines.push('');
  for (const sort of SORTS) {
    const sortName = { MAX_GAINS: 'Max Gains', SETUP_SCORE: 'Setup Score', STRONGEST_FLOW: 'Strongest Flow' }[sort] || sort;
    const bullSnap = await fetchSnapshot(sort, 'BULL');
    const bearSnap = await fetchSnapshot(sort, 'BEAR');
    const bull = (bullSnap.stocks || []).slice(0, 3);
    const bear = (bearSnap.stocks || []).slice(0, 3);
    lines.push('BULLISH - ' + sortName + ' (top 3)');
    for (let i = 0; i < bull.length; i++) lines.push((i + 1) + '. ' + buildStockLine(bull[i], 'BULL'));
    lines.push('BEARISH - ' + sortName + ' (top 3)');
    for (let i = 0; i < bear.length; i++) lines.push((i + 1) + '. ' + buildStockLine(bear[i], 'BEAR'));
    lines.push('');
  }
  return lines.join('\n');
}

(async () => {
  console.log('[telegram-alerts] running');
  console.log('[telegram-alerts] config', JSON.stringify({ hasToken: Boolean(TELEGRAM_BOT_TOKEN), chatId: TELEGRAM_CHAT_ID, port: APP_PORT }));
  let lastSigs = loadJSON(SIGS_FILE, {});
  setInterval(async () => {
    try {
      if (shouldSendOpening()) {
        const msg = await buildOpeningMessage();
        await sendTelegram(msg);
        const state = loadJSON(STATE_FILE, { openedToday: false, date: '' });
        state.openedToday = true;
        state.date = istNow().getFullYear() + '-' + String(istNow().getMonth() + 1).padStart(2, '0') + '-' + String(istNow().getDate()).padStart(2, '0');
        saveJSON(STATE_FILE, state);
        console.log('[telegram-alerts] opening message sent');
      }
      let anyChanged = false;
      const currentSigs = {};
      for (const sort of SORTS) {
        for (const side of SIDES) {
          const snap = await fetchSnapshot(sort, side);
          const sig = buildSignature((snap.stocks || []).slice(0, 3));
          currentSigs[sort + '|' + side] = sig;
          if (lastSigs[sort + '|' + side] !== sig) anyChanged = true;
        }
      }
      saveJSON(SIGS_FILE, currentSigs);
      if (anyChanged) {
        let text = 'Change detected';
        for (const sort of SORTS) {
          for (const side of SIDES) {
            if (lastSigs[sort + '|' + side] !== currentSigs[sort + '|' + side]) {
              const snap = await fetchSnapshot(sort, side);
              const top3 = (snap.stocks || []).slice(0, 3);
              const list = top3.map(s => s.s + ' (' + fmt(s.c) + '%)').join(', ');
              text += '\n' + sort + ' ' + (side === 'BULL' ? 'BULLISH' : 'BEARISH') + ': ' + list;
            }
          }
        }
        await sendTelegram(text);
        console.log('[telegram-alerts] change message sent');
      }
    } catch (err) {
      console.error('[telegram-alerts] error:', err.message);
    }
  }, 60000);
})();
