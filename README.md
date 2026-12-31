# skaner-signalov

Бесплатный сканер разниц цен между криптобиржами + сигналы в Telegram.

- **Облако:** GitHub Actions запускает `cloud.js` каждые 15 минут (`.github/workflows/scan.yml`).
- **Ноутбук:** `Запустить сканер.bat` → http://localhost:3000 (все вкладки, бумажный журнал).

Токен бота хранится в Settings → Secrets → `TELEGRAM_TOKEN`, канал — в Variables → `TELEGRAM_CHAT`. В коде их нет.

Сканер только читает публичные цены. Не торгует. Это обучение, не инвестиционный совет.
