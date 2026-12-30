# SMART POCKET SIGNALS v2.1.0

Arabic-first, mobile-friendly market analysis dashboard. Independent from Pocket Option; it does not connect to broker accounts or execute trades.

## Runtime
- Node.js 18.17+ and Express 4.
- Twelve Data candles via server-side `TWELVEDATA_API_KEY`. The secret is not exposed to the browser.
- Render free service: the service can sleep when idle; its in-memory scanner and cache pause/reset on restarts.

## API
- `GET /api/health` — service and provider-key configuration status.
- `GET /api/assets` — supported symbols.
- `GET /api/signal?symbol=EUR%2FUSD&expiry=0` — H1/M15/M5 technical confluence. Expiry: 1, 2, 5, 15 minutes; 0 selects a rule-based duration.
- `GET /api/scan` — current state of the rotating automatic scanner.
- `GET /api/backtest?symbol=EUR%2FUSD&expiry=5&outputsize=5000&payout=0.8` — historical multi-timeframe replay with chronological development/out-of-sample split.
- `GET /api/history?symbol=EUR%2FUSD&interval=5min` — historical candles.

## Signal methodology
- EMA, Wilder RSI, Wilder ATR, MACD, Bollinger Bands, H1/M15/M5 trend alignment, candle body confirmation, volatility filters, support/resistance context and engulfing-pattern context.
- The latest unfinished candle is excluded.
- Stale market feeds are downgraded to WAIT; the API exposes freshness age and market regime.
- Score is technical confluence, not a probability of profit.
- WAIT is returned when conditions do not align or data are unavailable/stale.

## Automatic scanning and quotas
- Background scanner evaluates one asset per minute, rotating through the 12 configured symbols. A complete rotation takes about 12 minutes while the service remains awake.
- The scanner is deliberately conservative about Twelve Data request quotas. Exact plan limits vary; verify usage with the provider.
- Render's free service may sleep after inactivity. The in-memory scan state/cache resets after a restart.

## Historical simulation
- Uses the same H1/M15/M5 signal rules as the live signal endpoint.
- Builds H1/M15/M5 candles from minute history.
- Indicators only use fully closed candles available at signal time.
- Entry is the next one-minute candle open; exit is the close after the chosen expiry.
- One open position at a time.
- Reports chronological 70% development and 30% out-of-sample metrics separately, including win rate, expectancy, profit factor and max drawdown.
- Payout is a user-supplied assumption, not broker-verified.

## Risk and news controls
- Browser-local daily loss limit and consecutive-loss lockout, based on manually recorded outcomes in risk units.
- Manual high-impact news blackout window stored locally in the browser.
- These local controls are not connected to broker balances or an authenticated trading account.

## Important limitations
- No verified live API key test is implied by the presence of the environment variable; successful signal requests confirm actual provider access.
- External market data are not Pocket Option OTC quotes. OTC pricing may differ materially.
- Backtests do not model broker spread, slippage, OTC price formation, payout changes, outages, or execution latency.
- The out-of-sample segment is a historical holdout, not a guarantee or a substitute for forward demo testing. The current 5,000 one-minute candle cap covers only a few days; the app marks the sample insufficient unless it spans at least 30 days and contains at least 30 out-of-sample trades.
- Economic calendar is not connected to a live provider; news blackout is manual.
- Browser notifications and automatic refresh work while the app is open. Reliable background push after closing the app requires VAPID credentials and persistent subscription storage, which are not configured.
- Signal history, risk results, and news schedule are stored in browser localStorage and are not server-synced.
- No broker login, account credentials, automated execution, martingale, or loss-chasing behavior is used.

## Deployment
Set `TWELVEDATA_API_KEY` as a secret environment variable in the hosting provider. Deploy using `npm install` and `npm start`. Never commit API keys.
