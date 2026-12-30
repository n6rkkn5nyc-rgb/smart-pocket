# SMART POCKET SIGNALS v2.0

Arabic-first, mobile-friendly market analysis dashboard. It is an independent research tool and does not connect to Pocket Option accounts or place trades.

## Runtime
- Node.js 18.17+
- Express 4
- Twelve Data candles through the server-side `TWELVEDATA_API_KEY` environment variable.
- The API key is never sent to the browser.

## API
- `GET /api/health` — service status, provider configuration, supported assets and expiry choices.
- `GET /api/assets` — supported symbols.
- `GET /api/signal?symbol=EUR%2FUSD&expiry=0` — H1/M15/M5 technical confluence. Expiry accepts 1, 2, 5 or 15 minutes; 0 selects a rule-based duration.
- `GET /api/scan?limit=4` — quota-conscious rotating scan batch (maximum four symbols per request).
- `GET /api/backtest?symbol=EUR%2FUSD&expiry=5&outputsize=3000` — historical one-minute simulation. Payout is an assumption and results are not broker-verified.
- `GET /api/history?symbol=EUR%2FUSD&interval=5min` — historical candles.

## Safety and methodology
- The application returns WAIT when required data is unavailable or filters do not align.
- The latest unfinished candle is excluded from signal calculation to reduce repainting.
- The backtest uses only candles available at signal time, enters at the next candle open, and exits at the selected expiry candle close.
- Backtest results are historical simulations, not forward validation or a promise of future performance.
- External market data are not Pocket Option OTC quotes. OTC pricing may differ materially.
- The signal score measures technical-condition confluence, not probability of profit.
- No automated execution, broker login, account credentials, or martingale logic is used.

## Known limitations
- The rotating scanner evaluates a batch, not the entire symbol universe in one request, to limit provider quota usage.
- The backtest is a single historical sample and does not yet include spread, slippage, broker payout verification, walk-forward testing, or out-of-sample validation.
- Economic-calendar filtering and server-push notifications are not configured.
- Browser notifications are not reliable background push alerts after the app is closed.
- Signal history is stored locally in the browser, not in a server-side user account.

## Deployment
Set `TWELVEDATA_API_KEY` in the hosting provider's secret environment variables and deploy with `npm install` / `npm start`. Do not commit provider keys.
