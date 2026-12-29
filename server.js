const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.TWELVEDATA_API_KEY;

app.use(express.static(path.join(__dirname, "public")));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, mode: "demo-only", providerConfigured: Boolean(API_KEY) });
});

async function candles(interval, outputsize = 120) {
  if (!API_KEY) throw new Error("أضف TWELVEDATA_API_KEY في إعدادات الخدمة أولاً.");
  const url = new URL("https://api.twelvedata.com/time_series");
  url.searchParams.set("symbol", "EUR/USD");
  url.searchParams.set("interval", interval);
  url.searchParams.set("outputsize", String(outputsize));
  url.searchParams.set("apikey", API_KEY);
  const response = await fetch(url);
  const data = await response.json();
  if (!response.ok || data.status === "error" || !Array.isArray(data.values)) {
    throw new Error(data.message || "تعذر جلب بيانات السوق.");
  }
  return data.values.slice().reverse().map(x => ({
    time: x.datetime,
    close: Number(x.close),
    high: Number(x.high),
    low: Number(x.low)
  })).filter(x => Number.isFinite(x.close));
}

function ema(values, period) {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let result = values.slice(0, period).reduce((a,b) => a+b, 0) / period;
  for (const value of values.slice(period)) result = value * k + result * (1-k);
  return result;
}
function rsi(values, period = 14) {
  if (values.length <= period) return null;
  let gains = 0, losses = 0;
  for (let i = values.length-period; i < values.length; i++) {
    const change = values[i] - values[i-1];
    if (change > 0) gains += change; else losses -= change;
  }
  if (losses === 0) return 100;
  const rs = (gains/period) / (losses/period);
  return 100 - 100/(1+rs);
}
function analyze(h1, m5) {
  const h = h1.map(x => x.close), m = m5.map(x => x.close);
  const fast = ema(h,20), slow = ema(h,50), entryEma = ema(m,20), momentum = rsi(m);
  const price = m[m.length-1];
  let signal = "WAIT", reason = "لا توجد شروط دخول متوافقة حالياً.";
  if (fast && slow && entryEma && momentum !== null) {
    if (fast > slow && price > entryEma && momentum >= 50 && momentum <= 68) {
      signal = "CALL"; reason = "اتجاه H1 صاعد والسعر أعلى EMA20 على M5 مع زخم إيجابي.";
    } else if (fast < slow && price < entryEma && momentum <= 50 && momentum >= 32) {
      signal = "PUT"; reason = "اتجاه H1 هابط والسعر أسفل EMA20 على M5 مع زخم سلبي.";
    }
  }
  return {
    symbol:"EUR/USD", signal, reason, price,
    rsi: momentum === null ? null : Number(momentum.toFixed(2)),
    ema20H1: fast === null ? null : Number(fast.toFixed(5)),
    ema50H1: slow === null ? null : Number(slow.toFixed(5)),
    ema20M5: entryEma === null ? null : Number(entryEma.toFixed(5)),
    timeframe:"H1 + M5", expiryMinutes:5, mode:"demo-only",
    calculatedAt:new Date().toISOString()
  };
}
app.get("/api/signal", async (_req, res) => {
  try {
    const [h1, m5] = await Promise.all([candles("1h"), candles("5min")]);
    if (h1.length < 60 || m5.length < 25) throw new Error("البيانات المتاحة غير كافية للتحليل.");
    res.json(analyze(h1,m5));
  } catch (error) {
    res.status(503).json({ mode:"demo-only", error:error.message, signal:"WAIT" });
  }
});
app.listen(PORT, () => console.log("SMART POCKET listening on " + PORT));