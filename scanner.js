// Бесплатный сканер разниц цен между криптобиржами (как Arbix).
// Запуск: node scanner.js   → открой http://localhost:3000
// Нужен Node.js 18+ (у тебя уже стоит — ставили для Expo). Ничего устанавливать не надо.
// Сканер только СМОТРИТ цены (публичные данные бирж). Он не торгует и не знает твоих паролей.

const http = require('http');
const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const CFG_FILE = path.join(DIR, 'config.json');
const DEFAULT_CFG = {
  port: 3000,
  intervalSec: 20,            // как часто обновлять цены
  quote: 'USDT',              // считаем только пары к USDT
  telegram: {
    enabled: false,
    botToken: '',             // токен от @BotFather
    chatId: '',               // @имя_канала или числовой id
    minNetPercent: 1.0,       // присылать, если чистая разница больше
    maxNetPercent: 15,        // всё, что больше — почти всегда ловушка
    minVolumeUsd: 50000,      // минимальный объём торгов за сутки на ОБЕИХ биржах
    repeatMinutes: 30         // не повторять одну и ту же связку чаще
  }
};

function loadCfg() {
  try {
    const c = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8'));
    return { ...DEFAULT_CFG, ...c, telegram: { ...DEFAULT_CFG.telegram, ...(c.telegram || {}) } };
  } catch (e) {
    fs.writeFileSync(CFG_FILE, JSON.stringify(DEFAULT_CFG, null, 2));
    return DEFAULT_CFG;
  }
}
let CFG = loadCfg();

// ---------- биржи: публичные цены (без ключей) ----------
const num = v => { const n = parseFloat(v); return isFinite(n) ? n : 0; };

async function getJson(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'free-spread-scanner' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(timer); }
}

// Каждая функция возвращает массив { base, bid, ask, vol, funding? }  (vol — объём за 24ч в USDT)
const Q = () => CFG.quote;
const SPOT = {
  Binance: async () => (await getJson('https://api.binance.com/api/v3/ticker/24hr'))
    .filter(x => x.symbol.endsWith(Q()))
    .map(x => ({ base: x.symbol.slice(0, -Q().length), bid: num(x.bidPrice), ask: num(x.askPrice), vol: num(x.quoteVolume) })),
  Bybit: async () => (await getJson('https://api.bybit.com/v5/market/tickers?category=spot')).result.list
    .filter(x => x.symbol.endsWith(Q()))
    .map(x => ({ base: x.symbol.slice(0, -Q().length), bid: num(x.bid1Price), ask: num(x.ask1Price), vol: num(x.turnover24h) })),
  OKX: async () => (await getJson('https://www.okx.com/api/v5/market/tickers?instType=SPOT')).data
    .filter(x => x.instId.endsWith('-' + Q()))
    .map(x => ({ base: x.instId.split('-')[0], bid: num(x.bidPx), ask: num(x.askPx), vol: num(x.volCcy24h) })),
  Gate: async () => (await getJson('https://api.gateio.ws/api/v4/spot/tickers'))
    .filter(x => x.currency_pair.endsWith('_' + Q()))
    .map(x => ({ base: x.currency_pair.split('_')[0], bid: num(x.highest_bid), ask: num(x.lowest_ask), vol: num(x.quote_volume) })),
  KuCoin: async () => (await getJson('https://api.kucoin.com/api/v1/market/allTickers')).data.ticker
    .filter(x => x.symbol.endsWith('-' + Q()))
    .map(x => ({ base: x.symbol.split('-')[0], bid: num(x.buy), ask: num(x.sell), vol: num(x.volValue) })),
  MEXC: async () => (await getJson('https://api.mexc.com/api/v3/ticker/24hr'))
    .filter(x => x.symbol.endsWith(Q()))
    .map(x => ({ base: x.symbol.slice(0, -Q().length), bid: num(x.bidPrice), ask: num(x.askPrice), vol: num(x.quoteVolume) })),
  Bitget: async () => (await getJson('https://api.bitget.com/api/v2/spot/market/tickers')).data
    .filter(x => x.symbol.endsWith(Q()))
    .map(x => ({ base: x.symbol.slice(0, -Q().length), bid: num(x.bidPr), ask: num(x.askPr), vol: num(x.quoteVolume) })),
};

// Бессрочные фьючерсы (perpetual) — на них можно «продать монету, которой нет» (шорт)
const PERP = {
  Binance: async () => {
    const [book, prem, day] = await Promise.all([
      getJson('https://fapi.binance.com/fapi/v1/ticker/bookTicker'),
      getJson('https://fapi.binance.com/fapi/v1/premiumIndex'),
      getJson('https://fapi.binance.com/fapi/v1/ticker/24hr')]);
    const fund = Object.fromEntries(prem.map(p => [p.symbol, num(p.lastFundingRate)]));
    const vol = Object.fromEntries(day.map(p => [p.symbol, num(p.quoteVolume)]));
    return book.filter(x => x.symbol.endsWith(Q()))
      .map(x => ({ base: x.symbol.slice(0, -Q().length), bid: num(x.bidPrice), ask: num(x.askPrice), vol: vol[x.symbol] || 0, funding: fund[x.symbol] }));
  },
  Bybit: async () => (await getJson('https://api.bybit.com/v5/market/tickers?category=linear')).result.list
    .filter(x => x.symbol.endsWith(Q()))
    .map(x => ({ base: x.symbol.slice(0, -Q().length), bid: num(x.bid1Price), ask: num(x.ask1Price), vol: num(x.turnover24h), funding: num(x.fundingRate) })),
  Gate: async () => (await getJson('https://api.gateio.ws/api/v4/futures/usdt/tickers'))
    .filter(x => x.contract.endsWith('_' + Q()))
    .map(x => ({ base: x.contract.split('_')[0], bid: num(x.highest_bid), ask: num(x.lowest_ask), vol: num(x.volume_24h_quote), funding: num(x.funding_rate) })),
  OKX: async () => (await getJson('https://www.okx.com/api/v5/market/tickers?instType=SWAP')).data
    .filter(x => x.instId.endsWith('-' + Q() + '-SWAP'))
    .map(x => ({ base: x.instId.split('-')[0], bid: num(x.bidPx), ask: num(x.askPx), vol: num(x.volCcy24h) * num(x.last) })),
};

// ---------- состояние ----------
const state = { updated: null, status: {}, spot: {}, perp: {} };

async function pull(group, store, kind) {
  await Promise.all(Object.entries(group).map(async ([ex, fn]) => {
    const t0 = Date.now();
    try {
      const rows = (await fn()).filter(r => r.base && r.bid > 0 && r.ask > 0 && r.ask >= r.bid * 0.98);
      store[ex] = rows;
      state.status[kind + ':' + ex] = { ok: true, n: rows.length, ms: Date.now() - t0 };
    } catch (e) {
      state.status[kind + ':' + ex] = { ok: false, err: String(e.message || e).slice(0, 80) };
    }
  }));
}

// Связки: купить по ASK там, где дёшево → продать по BID там, где дорого
function buildPairs(buyStore, sellStore, buyKind, sellKind) {
  const byBase = {};
  for (const [ex, rows] of Object.entries(buyStore)) for (const r of rows) (byBase[r.base] ||= { buy: [], sell: [] }).buy.push({ ex, ...r });
  for (const [ex, rows] of Object.entries(sellStore)) for (const r of rows) (byBase[r.base] ||= { buy: [], sell: [] }).sell.push({ ex, ...r });
  const out = [];
  for (const [base, { buy, sell }] of Object.entries(byBase)) {
    for (const b of buy) for (const s of sell) {
      if (buyKind === sellKind && b.ex === s.ex) continue;
      const gross = (s.bid / b.ask - 1) * 100;
      if (gross <= 0.05) continue;
      out.push({ base, buyEx: b.ex, buyKind, ask: b.ask, buyVol: b.vol, sellEx: s.ex, sellKind, bid: s.bid, sellVol: s.vol,
                 funding: s.funding ?? null, gross: +gross.toFixed(3) });
    }
  }
  return out.sort((a, b) => b.gross - a.gross).slice(0, 600);
}

function opportunities() {
  return {
    spotSpot: buildPairs(state.spot, state.spot, 'spot', 'spot'),
    spotPerp: buildPairs(state.spot, state.perp, 'spot', 'perp'),
    funding: Object.entries(state.perp).flatMap(([ex, rows]) => rows.filter(r => r.funding != null)
      .map(r => ({ base: r.base, ex, funding: r.funding, vol: r.vol, price: r.bid })))
      .sort((a, b) => Math.abs(b.funding) - Math.abs(a.funding)).slice(0, 300),
  };
}

// ---------- Telegram ----------
const sentAt = {};
function fmtVol(v) { return v >= 1e6 ? (v / 1e6).toFixed(1) + ' млн $' : Math.round(v / 1000) + ' тыс $'; }
async function tgSend(text) {
  const t = CFG.telegram;
  const r = await fetch(`https://api.telegram.org/bot${t.botToken}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: t.chatId, text, parse_mode: 'HTML', disable_web_page_preview: true }) });
  const j = await r.json();
  if (!j.ok) throw new Error(j.description || 'Telegram error');
}
async function telegramSignals(opps) {
  const t = CFG.telegram;
  if (!t.enabled || !t.botToken || !t.chatId) return;
  const now = Date.now();
  const list = [...opps.spotSpot, ...opps.spotPerp]
    .map(o => ({ ...o, net: o.gross - (o.sellKind === 'perp' ? 4 : 2) * 0.1 }))  // ≈0,1% за каждую сделку
    .filter(o => o.net >= t.minNetPercent && o.net <= t.maxNetPercent && o.buyVol >= t.minVolumeUsd && o.sellVol >= t.minVolumeUsd)
    .slice(0, 5);
  for (const o of list) {
    const key = `${o.base}|${o.buyEx}|${o.sellEx}|${o.sellKind}`;
    if (sentAt[key] && now - sentAt[key] < t.repeatMinutes * 60000) continue;
    sentAt[key] = now;
    const kind = o.sellKind === 'perp' ? 'спот → фьючерс (шорт)' : 'спот → спот';
    const text = `🔎 <b>${o.base}</b> · ${kind}\n` +
      `Купить: <b>${o.buyEx}</b> по ${o.ask}\nПродать: <b>${o.sellEx}</b> по ${o.bid}\n` +
      `Разница: <b>${o.gross.toFixed(2)}%</b> · после комиссий ≈ ${o.net.toFixed(2)}%\n` +
      `Объём 24ч: ${fmtVol(o.buyVol)} / ${fmtVol(o.sellVol)}\n` +
      `⚠️ Перед входом: та же ли это монета? открыт ли ввод/вывод? хватит ли объёма?`;
    try { await tgSend(text); console.log('Telegram: отправлено', key); }
    catch (e) { console.log('Telegram ошибка:', e.message); }
  }
}

// ---------- цикл ----------
let busy = false;
async function tick() {
  if (busy) return; busy = true;
  try {
    CFG = loadCfg();
    await Promise.all([pull(SPOT, state.spot, 'spot'), pull(PERP, state.perp, 'perp')]);
    state.updated = new Date().toISOString();
    const ok = Object.values(state.status).filter(s => s.ok).length;
    console.log(new Date().toLocaleTimeString(), `обновлено, бирж на связи: ${ok}/${Object.keys(state.status).length}`);
    await telegramSignals(opportunities());
  } finally { busy = false; }
}

// ---------- веб-страница ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api/data') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ updated: state.updated, status: state.status, ...opportunities() }));
  }
  if (url.pathname === '/api/price') {
    const store = url.searchParams.get('kind') === 'perp' ? state.perp : state.spot;
    const r = (store[url.searchParams.get('ex')] || []).find(x => x.base === url.searchParams.get('base'));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(r ? { bid: r.bid, ask: r.ask } : null));
  }
  if (url.pathname === '/api/test-telegram' && req.method === 'POST') {
    try { await tgSend('✅ Сканер подключён. Сюда будут приходить сигналы.'); res.end('ok'); }
    catch (e) { res.writeHead(400); res.end(e.message); }
    return;
  }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(fs.readFileSync(path.join(DIR, 'index.html')));
  }
  res.writeHead(404); res.end('not found');
});

if (require.main === module) {
  server.listen(CFG.port, '127.0.0.1', () => {
    console.log(`\nСканер запущен: открой в браузере  http://localhost:${CFG.port}\n(закрыть — Ctrl+C)\n`);
    tick(); setInterval(tick, Math.max(10, CFG.intervalSec) * 1000);
  });
}
module.exports = { buildPairs, state, SPOT, PERP, pull, opportunities };
