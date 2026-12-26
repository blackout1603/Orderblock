'use strict';
const path = require('path');
const fs = require('fs');
const { getMarketStatus } = require('../src/market/hours.js');

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TELEGRAM_CHAT_ID   = process.env.TELEGRAM_CHAT_ID   || '';
const APP_PORT = Number(process.env.PORT || 4600);

function istNow() { return new Date(Date.now() + 5.5 * 3600 * 1000); }
function pad2(n) { return String(n).padStart(2, '0'); }
function fmtPct(v) { const n = Number(v); return Number.isFinite(n) ? (n >= 0 ? '+' : '') + n.toFixed(2) : '-'; }
function fmtPrice(v) { const n = Number(v); return Number.isFinite(n) ? n.toFixed(2) : '-'; }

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

const SORTS = ['MAX_GAINS', 'SETUP_SCORE', 'FLOW_SCORE'];
const SORT_NAMES = { MAX_GAINS: 'Max Gains', SETUP_SCORE: 'Setup Score', FLOW_SCORE: 'Strongest Flow' };
const SIDES = ['BULL', 'BEAR'];
const STATE_FILE = path.join(__dirname, '..', 'data', 'telegram_state.json');
const SIGS_FILE  = path.join(__dirname, '..', 'data', 'telegram_last_sigs.json');

function loadJSON(file, def) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return def; } }
function saveJSON(file, obj) { const dir = path.dirname(file); if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(obj, null, 2)); }

function istHM() {
  const now = istNow();
  return pad2(now.getUTCHours()) + ':' + pad2(now.getUTCMinutes());
}
function istDate() {
  const now = istNow();
  return now.getUTCFullYear() + '-' + pad2(now.getUTCMonth() + 1) + '-' + pad2(now.getUTCDate());
}
function isAfterOpenWindow() {
  const now = istNow();
  return (now.getUTCHours() * 60 + now.getUTCMinutes()) >= 9 * 60 + 20;
}

function isTradingDayNow() {
  try {
    return getMarketStatus(new Date()).isTradingDay;
  } catch { return false; }
}

function shouldSendOpening() {
  const state = loadJSON(STATE_FILE, { openedToday: false, date: '' });
  const dateStr = istDate();
  if (state.date !== dateStr) { state.openedToday = false; state.date = dateStr; saveJSON(STATE_FILE, state); }
  const now = istNow();
  const hh = now.getUTCHours();
  const mm = now.getUTCMinutes();
  return state.openedToday === false && hh === 9 && mm >= 20 && mm < 23 && isTradingDayNow();
}
function markOpeningSent() {
  const state = loadJSON(STATE_FILE, { openedToday: false, date: '' });
  state.openedToday = true;
  state.date = istDate();
  saveJSON(STATE_FILE, state);
}

async function fetchTop3(sort) {
  const url = 'http://127.0.0.1:' + APP_PORT + '/api/ob/live/snapshot?sort=' + encodeURIComponent(sort) + '&side=ALL';
  const res = await fetch(url);
  if (!res.ok) throw new Error('Snapshot ' + sort + ' failed: ' + res.status);
  const json = await res.json();
  const stocks = json.stocks || [];
  const bull = stocks.filter(s => String(s.g).toLowerCase() === 'bull').slice(0, 3);
  const bear = stocks.filter(s => String(s.g).toLowerCase() === 'bear').slice(0, 3);
  return { bull, bear };
}

function buildSignature(top3) {
  return top3.map(s => s.s).join(',');
}

function buildStockLine(s, side) {
  const x = s.x || {};
  const z = Array.isArray(x.z) ? x.z : [];
  const t = Array.isArray(x.t) ? x.t : [];
  const parts = [];
  if (z.length >= 2) parts.push('ZONE ' + fmtPrice(z[0]) + '-' + fmtPrice(z[1]));
  if (side === 'BULL') {
    if (x.sl !== null && x.sl !== undefined) parts.push('S1 ' + fmtPrice(x.sl));
    if (t[0] !== null && t[0] !== undefined) parts.push('R1 ' + fmtPrice(t[0]));
    if (t[1] !== null && t[1] !== undefined) parts.push('R2 ' + fmtPrice(t[1]));
  } else {
    if (x.sl !== null && x.sl !== undefined) parts.push('R1 ' + fmtPrice(x.sl));
    if (t[0] !== null && t[0] !== undefined) parts.push('S1 ' + fmtPrice(t[0]));
    if (t[1] !== null && t[1] !== undefined) parts.push('S2 ' + fmtPrice(t[1]));
  }
  return s.s + ' (' + fmtPct(s.c) + '%) ' + parts.join(' | ');
}

function buildOpeningMessage(allTop) {
  const lines = [];
  lines.push('Market Open - ' + istDate() + ' ' + istHM() + ' IST');
  lines.push('');
  for (const sort of SORTS) {
    const { bull, bear } = allTop[sort];
    lines.push('BULLISH - ' + (SORT_NAMES[sort] || sort) + ' (top 3)');
    bull.forEach((s, i) => lines.push((i + 1) + '. ' + buildStockLine(s, 'BULL')));
    lines.push('BEARISH - ' + (SORT_NAMES[sort] || sort) + ' (top 3)');
    bear.forEach((s, i) => lines.push((i + 1) + '. ' + buildStockLine(s, 'BEAR')));
    lines.push('');
  }
  return lines.join('\n');
}

function buildChangeMessage(changedKeys, allTop) {
  const lines = ['Change detected - ' + istDate() + ' ' + istHM() + ' IST'];
  for (const sort of SORTS) {
    for (const side of SIDES) {
      const key = sort + '|' + side;
      if (!changedKeys.includes(key)) continue;
      const top3 = side === 'BULL' ? allTop[sort].bull : allTop[sort].bear;
      lines.push('');
      lines.push((SORT_NAMES[sort] || sort).toUpperCase() + ' ' + (side === 'BULL' ? 'BULLISH' : 'BEARISH'));
      top3.forEach((s, i) => lines.push((i + 1) + '. ' + buildStockLine(s, side)));
    }
  }
  return lines.join('\n');
}

(async () => {
  console.log('[telegram-alerts] running');
  console.log('[telegram-alerts] config', JSON.stringify({ hasToken: Boolean(TELEGRAM_BOT_TOKEN), chatId: TELEGRAM_CHAT_ID, port: APP_PORT }));
  let lastSigs = loadJSON(SIGS_FILE, {});
  let baselineReady = Object.keys(lastSigs).length > 0;

  setInterval(async () => {
    try {
      if (!isTradingDayNow()) { return; }
      const allTop = {};
      for (const sort of SORTS) allTop[sort] = await fetchTop3(sort);

      const currentSigs = {};
      for (const sort of SORTS) {
        for (const side of SIDES) {
          const list = side === 'BULL' ? allTop[sort].bull : allTop[sort].bear;
          currentSigs[sort + '|' + side] = buildSignature(list);
        }
      }

      if (!baselineReady) {
        saveJSON(SIGS_FILE, currentSigs);
        lastSigs = currentSigs;
        baselineReady = true;
        console.log('[telegram-alerts] baseline saved');
      }

      if (shouldSendOpening()) {
        const msg = buildOpeningMessage(allTop);
        await sendTelegram(msg);
        markOpeningSent();
        saveJSON(SIGS_FILE, currentSigs);
        lastSigs = currentSigs;
        console.log('[telegram-alerts] opening message sent');
        return;
      }

      if (!isAfterOpenWindow()) {
        // Before 09:20: silently track the current list so we don't fire a change alert later for pre-open drift
        saveJSON(SIGS_FILE, currentSigs);
        lastSigs = currentSigs;
        return;
      }

      const changedKeys = [];
      for (const sort of SORTS) {
        for (const side of SIDES) {
          const key = sort + '|' + side;
          if (lastSigs[key] !== currentSigs[key]) changedKeys.push(key);
        }
      }
      if (changedKeys.length > 0) {
        const text = buildChangeMessage(changedKeys, allTop);
        await sendTelegram(text);
        saveJSON(SIGS_FILE, currentSigs);
        lastSigs = currentSigs;
        console.log('[telegram-alerts] change message sent');
      }
    } catch (err) {
      console.error('[telegram-alerts] error:', err.message);
    }
  }, 60000);
})();