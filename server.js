const express = require("express");
const path = require("path");
const app = express();
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.TWELVEDATA_API_KEY;
app.use(express.static(path.join(__dirname, "public")));
app.get("/api/health", (_req, res) => res.json({ok:true, mode:"demo-only", providerConfigured:Boolean(API_KEY)}));

const candleCache = new Map();
const candleRequests = new Map();
async function candles(interval, outputsize=150) {
  if (!API_KEY) throw new Error("مفتاح بيانات السوق غير مضبوط على الخادم.");
  const cacheKey = interval + ":" + outputsize;
  const cached = candleCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 60_000) return {values:cached.values, fetchedAt:new Date(cached.at).toISOString()};
  if (candleRequests.has(cacheKey)) return candleRequests.get(cacheKey);
  const request = (async () => {
    const url = new URL("https://api.twelvedata.com/time_series");
    for (const [k,v] of Object.entries({symbol:"EUR/USD", interval, outputsize:String(outputsize), apikey:API_KEY})) url.searchParams.set(k,v);
    const response = await fetch(url);
    const data = await response.json();
    if (!response.ok || data.status==="error" || !Array.isArray(data.values)) throw new Error(data.message || "تعذر جلب بيانات السوق.");
    const values = data.values.slice().reverse().map(x=>({time:x.datetime,open:+x.open,high:+x.high,low:+x.low,close:+x.close}))
      .filter(x=>[x.open,x.high,x.low,x.close].every(Number.isFinite));
    const fetchedAt = Date.now();
    candleCache.set(cacheKey, {at:fetchedAt, values});
    return {values, fetchedAt:new Date(fetchedAt).toISOString()};
  })().finally(() => candleRequests.delete(cacheKey));
  candleRequests.set(cacheKey, request);
  return request;
}
function ema(a,n) {
  if(a.length<n) return null;
  const k=2/(n+1); let v=a.slice(0,n).reduce((s,x)=>s+x,0)/n;
  for(const x of a.slice(n)) v=x*k+v*(1-k);
  return v;
}
function rsi(a,n=14) {
  if(a.length<n+1) return null;
  let up=0,down=0;
  for(let i=a.length-n;i<a.length;i++){const d=a[i]-a[i-1]; if(d>0)up+=d;else down-=d;}
  if(down===0)return 100;
  return 100-100/(1+(up/n)/(down/n));
}
function atr(c,n=14) {
  if(c.length<n+1)return null;
  const ranges=[];
  for(let i=c.length-n;i<c.length;i++){
    const p=c[i-1].close, x=c[i];
    ranges.push(Math.max(x.high-x.low,Math.abs(x.high-p),Math.abs(x.low-p)));
  }
  return ranges.reduce((s,x)=>s+x,0)/n;
}
function analyze(h1,m15,m5) {
  const h=h1.values.map(x=>x.close), q=m15.values.map(x=>x.close), m=m5.values.map(x=>x.close);
  const e20h=ema(h,20),e50h=ema(h,50),e20q=ema(q,20),e50q=ema(q,50),e20m=ema(m,20);
  const momentum=rsi(m), volatility=atr(m), last=m5.values[m5.values.length-1],prev=m5.values[m5.values.length-2];
  const price=last.close, range=Math.max(last.high-last.low,1e-9), body=Math.abs(last.close-last.open)/range;
  const bullish=last.close>last.open, bearish=last.close<last.open;
  const atrPct=volatility && price ? volatility/price : null;
  const valid=[e20h,e50h,e20q,e50q,e20m,momentum,atrPct].every(x=>x!==null&&Number.isFinite(x));
  let signal="WAIT",reason="الشروط غير مكتملة. الانتظار أفضل من الدخول القسري.";
  const checks=[];
  if(valid){
    const up1=e20h>e50h,up15=e20q>e50q,down1=e20h<e50h,down15=e20q<e50q;
    const volOk=atrPct>=0.00003&&atrPct<=0.0015;
    const callChecks=[up1,up15,price>e20m,momentum>=52&&momentum<=67,bullish&&body>=0.45,volOk];
    const putChecks=[down1,down15,price<e20m,momentum<=48&&momentum>=33,bearish&&body>=0.45,volOk];
    const callN=callChecks.filter(Boolean).length,putN=putChecks.filter(Boolean).length;
    if(callN===6){signal="CALL";reason="اتجاه H1 وM15 صاعد، تأكيد M5 والزخم والشمعة والتذبذب متوافقة.";}
    else if(putN===6){signal="PUT";reason="اتجاه H1 وM15 هابط، تأكيد M5 والزخم والشمعة والتذبذب متوافقة.";}
    else reason="انتظار: لم تجتمع كل شروط الاتجاه والزخم والشمعة والتذبذب.";
    checks.push({name:"اتجاه H1",ok:up1||down1},{name:"تأكيد M15",ok:(up1&&up15)||(down1&&down15)},{name:"السعر مقابل EMA20 M5",ok:price>e20m||price<e20m},{name:"RSI ضمن النطاق",ok:(momentum>=52&&momentum<=67)||(momentum<=48&&momentum>=33)},{name:"شمعة تأكيد",ok:(bullish||bearish)&&body>=0.45},{name:"التذبذب مناسب",ok:volOk});
  }
  return {symbol:"EUR/USD",signal,reason,price,priceProvider:"Twelve Data",feedFetchedAt:m5.fetchedAt,providerCandleTime:last?.time||null,rsi:+momentum?.toFixed(2),atr:volatility?+volatility.toFixed(6):null,atrPercent:atrPct?+(atrPct*100).toFixed(4):null,ema20H1:e20h?+e20h.toFixed(5):null,ema50H1:e50h?+e50h.toFixed(5):null,ema20M15:e20q?+e20q.toFixed(5):null,ema50M15:e50q?+e50q.toFixed(5):null,ema20M5:e20m?+e20m.toFixed(5):null,checks,timeframe:"H1 + M15 + M5",expiryMinutes:5,mode:"demo-only",calculatedAt:new Date().toISOString(),candleTime:last?.time||null};
}
app.get("/api/signal",async(_req,res)=>{
 try{
  const [h1,m15,m5]=await Promise.all([candles("1h",120),candles("15min",120),candles("5min",100)]);
  if(h1.values.length<60||m15.values.length<60||m5.values.length<30)throw new Error("البيانات المتاحة غير كافية؛ الإشارة WAIT.");
  res.json(analyze(h1,m15,m5));
 }catch(e){res.status(503).json({mode:"demo-only",signal:"WAIT",error:e.message});}
});
app.listen(PORT,()=>console.log("SMART POCKET listening on "+PORT));
