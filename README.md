# SMART POCKET

Mobile-first demo-only EUR/USD analysis dashboard.

- Multi-timeframe alignment: H1 + M15 + M5
- EMA trend, RSI momentum, ATR volatility and candle-body confirmation
- Conservative CALL / PUT / WAIT rules; all filters must align
- PWA install support and permission-based notifications while the app remains open
- Local manual outcome log on the user's device

## Run
Node.js 18+, `npm install`, set `TWELVEDATA_API_KEY`, then `npm start`.

## Important limitations
This is an experimental analysis aid, not a prediction system. It does not connect to Pocket Option or place trades. Twelve Data prices may differ from the broker feed. Browser notifications poll every five minutes only while the app is open and active; this release does not provide reliable push alerts after the app is closed. No win rate is claimed. Use demo mode only.
