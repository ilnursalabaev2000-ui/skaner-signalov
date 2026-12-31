// Облачный запуск: один проход сканера → сигналы в Telegram → выход.
// Запускается GitHub Actions каждые 15 минут (см. .github/workflows/scan.yml).
// Токен берётся из секрета TELEGRAM_TOKEN, канал — из переменной TELEGRAM_CHAT. В коде их нет.

const fs = require('fs');
const path = require('path');
const S = require('./scanner.js');

const STATE = path.join(__dirname, '.state', 'sent.json');
const env = process.env;
const T = {
  botToken: env.TELEGRAM_TOKEN || '',
  chatId: env.TELEGRAM_CHAT || '',
  minNetPercent: +(env.MIN_NET || 1.0),
  maxNetPercent: +(env.MAX_NET || 15),
  minVolumeUsd: +(env.MIN_VOL || 50000),
  repeatMinutes: +(env.REPEAT_MIN || 120),
};

function loadSent() { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch (e) { return {}; } }
function saveSent(s) { fs.mkdirSync(path.dirname(STATE), { recursive: true }); fs.writeFileSync(STATE, JSON.stringify(s)); }

async function tg(text) {
  const r = await fetch(`https://api.telegram.org/bot${T.botToken}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: T.chatId, text, parse_mode: 'HTML', disable_web_page_preview: true }) });
  const j = await r.json();
  if (!j.ok) throw new Error(j.description || 'Telegram error');
}

(async () => {
  if (!T.botToken || !T.chatId) { console.log('Нет TELEGRAM_TOKEN или TELEGRAM_CHAT — добавь их в настройках репозитория.'); process.exit(1); }
  await Promise.all([S.pull(S.SPOT, S.state.spot, 'spot'), S.pull(S.PERP, S.state.perp, 'perp')]);
  const st = Object.entries(S.state.status);
  console.log('Биржи:', st.map(([k, v]) => `${k}=${v.ok ? 'ok' : 'нет'}`).join(', '));

  if (env.TEST_MESSAGE === 'true') {
    await tg(`✅ Облачный сканер подключён.\nБиржи на связи: ${st.filter(([, v]) => v.ok).map(([k]) => k.replace('spot:', 'спот ').replace('perp:', 'фьюч ')).join(', ')}`);
    console.log('Тестовое сообщение отправлено'); return;
  }

  const opps = S.opportunities();
  const now = Date.now(), sent = loadSent();
  for (const k of Object.keys(sent)) if (now - sent[k] > 24 * 3600e3) delete sent[k];
  const list = [...opps.spotSpot, ...opps.spotPerp]
    .map(o => ({ ...o, net: o.gross - (o.sellKind === 'perp' ? 4 : 2) * 0.1 }))
    .filter(o => o.net >= T.minNetPercent && o.net <= T.maxNetPercent && o.buyVol >= T.minVolumeUsd && o.sellVol >= T.minVolumeUsd)
    .slice(0, 15);
  let n = 0; const perCoin = {};
  for (const o of list) {
    if ((perCoin[o.base] = (perCoin[o.base] || 0) + 1) > 2) continue; // не больше 2 сигналов на монету
    const key = `${o.base}|${o.buyEx}|${o.sellEx}|${o.sellKind}`;
    if (sent[key] && now - sent[key] < T.repeatMinutes * 60e3) continue;
    const kind = o.sellKind === 'perp' ? 'спот → фьючерс (шорт)' : 'спот → спот';
    const v = x => x >= 1e6 ? (x / 1e6).toFixed(1) + ' млн $' : Math.round(x / 1000) + ' тыс $';
    await tg(`🔎 <b>${o.base}</b> · ${kind}\nКупить: <b>${o.buyEx}</b> по ${o.ask}\nПродать: <b>${o.sellEx}</b> по ${o.bid}\n` +
      `Разница: <b>${o.gross.toFixed(2)}%</b> · после комиссий ≈ ${o.net.toFixed(2)}%\nОбъём 24ч: ${v(o.buyVol)} / ${v(o.sellVol)}\n` +
      `⚠️ Проверь: та же монета? ввод/вывод открыт? хватит объёма?\n📝 Сначала — на бумаге.`);
    sent[key] = now; if (++n >= 5) break;
  }
  saveSent(sent);
  console.log(`Связок найдено: ${list.length}, отправлено: ${n}`);
})().catch(e => { console.error(e); process.exit(1); });
