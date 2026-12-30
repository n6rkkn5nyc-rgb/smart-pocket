const express = require("express");
const path = require("path");
const app = express();
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.TWELVEDATA_API_KEY;
app.use(express.static(path.join(__dirname, "public")));

const ASSETS = ["EUR/USD","GBP/USD","USD/JPY","AUD/USD","USD/CAD","USD/CHF","NZD/USD","EUR/JPY","GBP/JPY","EUR/GBP","XAU/USD","BTC/USD"];
const INTERVALS = new Set(["1min","5min","15min","1h","4h","1day"]);
const cache = new Map(), pending = new Map();
const now = () => new Date().toISOString();
app.get("/api/health", (_req,res) => res.json({ok:true,provider:API_KEY?"Twelve Data":"not_configured",mode:API_KEY?"live_external_market_data":"unavailable",assets:ASSETS,updatedAt:now()}));
app.get("/api/assets", (_req,res) => res.json({assets:ASSETS,notice:"هذه أصول السوق العادي؛ لا تمثل أسعار OTC الخاصة بالوسيط."}));

async function candles(symbol, interval, outputsize=180) {
  if (!API_KEY) throw new Error("مفتاح Twelve Data غير مضبوط على الخادم.");
  if (!ASSETS.includes(symbol)) throw new Error("الأصل غير مدعوم.");
  if (!INTERVALS.has(interval)) throw new Error("الإطار الزمني غير مدعوم.");
  const key = [symbol,interval,outputsize].join(":");
  const old=cache.get(key);
  if(old && Date.now()-old.at<30000) return {...old,cacheHit:true};
  if(pending.has(key)) return pending.get(key);
  const task=(async()=>{
    const u=new URL("https://api.twelvedata.com/time_series");
    for(const [k,v] of Object.entries({symbol,interval,outputsize:String(outputsize),apikey:API_KEY}))u.searchParams.set(k,v);
    const response=await fetch(u,{signal:AbortSignal.timeout(15000)});
    const data=await response.json();
    if(!response.ok || data.status==="error" || !Array.isArray(data.values)) throw new Error(data.message||"مزود البيانات لم يرجع شموعاً صالحة.");
    const values=data.values.slice().reverse().map(x=>({time:x.datetime,open:Number(x.open),high:Number(x.high),low:Number(x.low),close:Number(x.close)}))
      .filter(x=>[x.open,x.high,x.low,x.close].every(Number.isFinite));
    if(values.length<55) throw new Error("عدد الشموع غير كافٍ للتحليل.");
    const result={values,fetchedAt:now(),provider:"Twelve Data",interval,symbol};
    cache.set(key,{...result,at:Date.now()}); return result;
  })().finally(()=>pending.delete(key));
  pending.set(key,task); return task;
}
function ema(a,n){if(a.length<n)return null;const k=2/(n+1);let v=a.slice(0,n).reduce((s,x)=>s+x,0)/n;for(const x of a.slice(n))v=x*k+v*(1-k);return v;}
function rsi(a,n=14){if(a.length<n+1)return null;let g=0,l=0;for(let i=a.length-n;i<a.length;i++){const d=a[i]-a[i-1];if(d>0)g+=d;else l-=d;}if(l===0)return 100;return 100-100/(1+(g/n)/(l/n));}
function atr(c,n=14){if(c.length<n+1)return null;const tr=[];for(let i=c.length-n;i<c.length;i++){const p=c[i-1].close,x=c[i];tr.push(Math.max(x.high-x.low,Math.abs(x.high-p),Math.abs(x.low-p)));}return tr.reduce((s,x)=>s+x,0)/n;}
function macd(a){const fast=ema(a,12),slow=ema(a,26);if(fast===null||slow===null)return null;const line=fast-slow;const series=[];for(let i=26;i<=a.length;i++){const f=ema(a.slice(0,i),12),s=ema(a.slice(0,i),26);if(f!==null&&s!==null)series.push(f-s);}const signal=ema(series,9);return signal===null?{line,histogram:null,signal:null}:{line,signal,histogram:line-signal};}
function bands(a,n=20){if(a.length<n)return null;const x=a.slice(-n),mean=x.reduce((s,v)=>s+v,0)/n,sd=Math.sqrt(x.reduce((s,v)=>s+(v-mean)**2,0)/n);return {middle:mean,upper:mean+2*sd,lower:mean-2*sd};}
function analyze(symbol,h1,m15,m5){
 const H=h1.values.map(x=>x.close),Q=m15.values.map(x=>x.close),M=m5.values.map(x=>x.close);
 const e20h=ema(H,20),e50h=ema(H,50),e20q=ema(Q,20),e50q=ema(Q,50),e9=ema(M,9),e21=ema(M,21),e50=ema(M,50);
 const momentum=rsi(M),vol=atr(m5.values),m=macd(M),bb=bands(M),last=m5.values.at(-1),price=last.close;
 const range=Math.max(last.high-last.low,1e-12),body=Math.abs(last.close-last.open)/range;
 const bull=last.close>last.open,bear=last.close<last.open,atrPct=vol/price;
 const enough=[e20h,e50h,e20q,e50q,e9,e21,e50,momentum,vol,m?.histogram,bb?.upper].every(Number.isFinite);
 const upH=e20h>e50h,upQ=e20q>e50q,downH=e20h<e50h,downQ=e20q<e50q;
 const volatilityOk=atrPct>=0.00002&&atrPct<=0.002;
 const call=[upH,upQ,price>e21,momentum>=52&&momentum<=68,bull&&body>=0.45,m?.histogram>0,volatilityOk];
 const put=[downH,downQ,price<e21,momentum<=48&&momentum>=32,bear&&body>=0.45,m?.histogram<0,volatilityOk];
 const callScore=call.filter(Boolean).length,putScore=put.filter(Boolean).length;
 let signal="WAIT",reason="الشروط غير مكتملة أو متضاربة؛ لا توجد إشارة دخول.";
 if(enough&&callScore===7){signal="CALL";reason="اتجاه H1 وM15 صاعد، مع تأكيد EMA وRSI وMACD والشمعة والتذبذب.";}
 else if(enough&&putScore===7){signal="PUT";reason="اتجاه H1 وM15 هابط، مع تأكيد EMA وRSI وMACD والشمعة والتذبذب.";}
 const score=signal==="WAIT"?Math.max(callScore,putScore):100;
 const checks=[
  {name:"اتجاه H1",ok:upH||downH},{name:"تأكيد اتجاه M15",ok:(upH&&upQ)||(downH&&downQ)},
  {name:"EMA 9/21/50 على M5",ok:(e9>e21&&e21>e50)||(e9<e21&&e21<e50)},
  {name:"RSI 14",ok:(momentum>=52&&momentum<=68)||(momentum<=48&&momentum>=32)},
  {name:"MACD",ok:signal==="CALL"?m?.histogram>0:signal==="PUT"?m?.histogram<0:false},
  {name:"شمعة تأكيد",ok:body>=0.45&&(bull||bear)},{name:"التذبذب مناسب",ok:volatilityOk}
 ];
 return {symbol,signal,reason,technicalScore:score,scoreMeaning:"درجة توافق الشروط وليست احتمال ربح",price,priceProvider:"Twelve Data",mode:"live_external_market_data",feedFetchedAt:m5.fetchedAt,providerCandleTime:last.time,rsi:+momentum.toFixed(2),atr:+vol.toFixed(6),atrPercent:+(atrPct*100).toFixed(4),ema9:+e9.toFixed(6),ema21:+e21.toFixed(6),ema50:+e50.toFixed(6),ema20H1:+e20h.toFixed(6),ema50H1:+e50h.toFixed(6),ema20M15:+e20q.toFixed(6),ema50M15:+e50q.toFixed(6),macd:m?{line:+m.line.toFixed(7),signal:m.signal===null?null:+m.signal.toFixed(7),histogram:m.histogram===null?null:+m.histogram.toFixed(7)}:null,bollinger:bb,checks,timeframe:"H1 + M15 + M5",expiryMinutes:5,calculatedAt:now(),candleTime:last.time,otcWarning:"هذه بيانات السوق الخارجي وليست أسعار OTC الموثقة من Pocket Option."};
}
app.get("/api/signal",async(req,res)=>{
 const symbol=String(req.query.symbol||"EUR/USD").toUpperCase();
 try{if(!ASSETS.includes(symbol))return res.status(400).json({signal:"WAIT",error:"الأصل غير مدعوم."});
 const [h1,m15,m5]=await Promise.all([candles(symbol,"1h",140),candles(symbol,"15min",140),candles(symbol,"5min",140)]);
 res.json(analyze(symbol,h1,m15,m5));
 }catch(e){res.status(503).json({mode:"unavailable",signal:"WAIT",error:e.message,calculatedAt:now()});}
});
app.get("/api/history",async(req,res)=>{
 const symbol=String(req.query.symbol||"EUR/USD").toUpperCase(),interval=String(req.query.interval||"5min");
 try{const d=await candles(symbol,interval,Math.min(500,Math.max(60,Number(req.query.outputsize)||200)));res.json({symbol,interval,provider:d.provider,fetchedAt:d.fetchedAt,values:d.values});}
 catch(e){res.status(503).json({error:e.message,mode:"unavailable"});}
});
app.listen(PORT,()=>console.log("SMART POCKET listening on "+PORT));
