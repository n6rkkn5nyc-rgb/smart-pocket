const express = require("express");
const WebSocket = require("ws");
const path = require("path");
const crypto = require("crypto");
const app = express();
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.TWELVEDATA_API_KEY;
const SCREEN_INGEST_TOKEN = process.env.SCREEN_INGEST_TOKEN || "";
let latestScreenFrame = null;
const screenUploadHits = new Map();
app.disable("x-powered-by");
app.set("trust proxy",1);
app.use((req,res,next)=>{
 res.setHeader("X-Content-Type-Options","nosniff");
 res.setHeader("X-Frame-Options","DENY");
 res.setHeader("Referrer-Policy","strict-origin-when-cross-origin");
 res.setHeader("Permissions-Policy","camera=(), microphone=(), geolocation=()");
 if(req.path.startsWith("/api/") || req.path==="/" || req.path==="/index.html" || req.path==="/sw.js" || req.path==="/manifest.json")res.setHeader("Cache-Control","no-store, max-age=0, must-revalidate");
 next();
});
app.use(express.json({limit:"4mb",strict:true}));
app.use("/ingest/screen",(req,res,next)=>{
  if(!SCREEN_INGEST_TOKEN || SCREEN_INGEST_TOKEN.length<32)return res.status(503).json({ok:false,error:"Screen receiver is not configured."});
  const supplied=String(req.get("authorization")||"").replace(/^Bearer\\s+/i,"");
  const a=Buffer.from(supplied),b=Buffer.from(SCREEN_INGEST_TOKEN);
  if(a.length!==b.length || !crypto.timingSafeEqual(a,b))return res.status(401).json({ok:false,error:"Unauthorized."});
  const ip=String(req.ip||req.socket.remoteAddress||"unknown"),t=Date.now();
  const bucket=screenUploadHits.get(ip);
  if(bucket&&t-bucket.start<60000&&bucket.count>=120)return res.status(429).json({ok:false,error:"Upload rate limit exceeded."});
  if(!bucket||t-bucket.start>=60000)screenUploadHits.set(ip,{start:t,count:1});else bucket.count++;
  if(screenUploadHits.size>2000)for(const [key,value] of screenUploadHits)if(t-value.start>60000)screenUploadHits.delete(key);
  next();
});
app.use(express.static(path.join(__dirname, "public"),{etag:true,maxAge:"5m"}));

const ASSETS = ["EUR/USD"];
const INTERVALS = new Set(["1min","5min","15min","1h","4h","1day"]);
const EXPIRIES = [5,15];
const cache = new Map(), pending = new Map(), apiHits = new Map();
let scanCursor = 0, scanBusy = false;
const scanState = {results:{},updatedAt:null,lastSymbol:null,nextScanAt:null};
// Basic per-IP protection for the public API and the provider quota.
app.use("/api", (req,res,next) => {
  const ip=String(req.ip||req.socket.remoteAddress||"unknown");
  const t=Date.now(), windowMs=60000, max=30;
  let bucket=apiHits.get(ip);
  if(!bucket||t-bucket.start>=windowMs)bucket={start:t,count:0};
  bucket.count++;apiHits.set(ip,bucket);
  if(bucket.count>max)return res.status(429).json({signal:"WAIT",error:"تم تجاوز حد الطلبات المؤقت؛ حاول بعد دقيقة.",retryAfterSeconds:Math.max(1,Math.ceil((windowMs-(t-bucket.start))/1000))});
  if(apiHits.size>2000)for(const [key,value] of apiHits)if(t-value.start>windowMs)apiHits.delete(key);
  next();
});
const now = () => new Date().toISOString();
const hasFreshLiveTick = () => Boolean(liveTick && Date.now()-liveTick.receivedAt<=15000 && Date.now()-liveTick.timestamp*1000>=-5000 && Date.now()-liveTick.timestamp*1000<=15000);
const intervalMs = i => ({ "1min":60000,"5min":300000,"15min":900000,"1h":3600000,"4h":14400000,"1day":86400000 }[i] || 300000);

// Authenticated receiver for a future iOS ReplayKit companion. Frames are memory-only.
app.post("/ingest/screen/frame",(req,res)=>{
  const mime=String(req.body?.mimeType||"");
  const encoded=String(req.body?.imageBase64||"");
  const capturedAt=Number(req.body?.capturedAt||Date.now());
  if(!["image/jpeg","image/png","image/webp"].includes(mime))return res.status(415).json({ok:false,error:"Unsupported image type."});
  if(!encoded||encoded.length>3_000_000||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))return res.status(413).json({ok:false,error:"Invalid or oversized frame."});
  if(!Number.isFinite(capturedAt)||capturedAt>Date.now()+5000||Date.now()-capturedAt>60000)return res.status(400).json({ok:false,error:"Frame timestamp is outside the accepted window."});
  const bytes=Buffer.from(encoded,"base64");
  if(!bytes.length||bytes.length>2_250_000)return res.status(413).json({ok:false,error:"Frame is too large."});
  latestScreenFrame={mimeType:mime,imageBase64:encoded,capturedAt,receivedAt:Date.now(),bytes:bytes.length};
  res.status(202).json({ok:true,receivedAt:latestScreenFrame.receivedAt,bytes:latestScreenFrame.bytes});
});
app.get("/ingest/screen/status",(_req,res)=>res.json({
  ok:true,configured:true,hasFrame:Boolean(latestScreenFrame),
  lastFrameAgeSeconds:latestScreenFrame?Math.max(0,Math.floor((Date.now()-latestScreenFrame.receivedAt)/1000)):null,
  note:"Frames are held in memory only and are not persisted."
}));
app.get("/ingest/screen/latest",(_req,res)=>{
  if(!latestScreenFrame)return res.status(404).json({ok:false,error:"No screen frame received yet."});
  res.json(latestScreenFrame);
});
app.get("/api/health", (_req,res) => res.json({
   ok:true, version:"2.2.6", provider:"Twelve Data", providerKeyConfigured:Boolean(API_KEY),
  providerStatus:!API_KEY?"missing_key":(liveStreamStatus==="live"&&hasFreshLiveTick()?"live":liveStreamStatus),
  liveStreamStatus, liveTickFresh:hasFreshLiveTick(), liveTickCount,
  liveTickAgeSeconds:liveTick?Math.max(0,Math.floor((Date.now()-liveTick.receivedAt)/1000)):null,
  providerTickAgeSeconds:liveTick?Math.floor((Date.now()-liveTick.timestamp*1000)/1000):null,
  lastLiveTickAt:liveTick?new Date(liveTick.timestamp*1000).toISOString():null,
  serverTime:now(), observedTickCount, staleTickCount,
  lastObservedTickAt:lastObservedTick?new Date(lastObservedTick.timestamp*1000).toISOString():null,
  lastObservedReceivedAt:lastObservedTick?new Date(lastObservedTick.receivedAt).toISOString():null,
  lastObservedProviderAgeSeconds:lastObservedTick?Math.floor((Date.now()-lastObservedTick.timestamp*1000)/1000):null,
  lastObservedReceiptAgeSeconds:lastObservedTick?Math.max(0,Math.floor((Date.now()-lastObservedTick.receivedAt)/1000)):null,
  lastRejectedStaleTickAt:lastRejectedStaleTick?new Date(lastRejectedStaleTick.timestamp*1000).toISOString():null,
  lastRejectedStaleProviderAgeSeconds:lastRejectedStaleTick?Math.floor((Date.now()-lastRejectedStaleTick.timestamp*1000)/1000):null,
  lastLiveError, mode:API_KEY?"configured":"unavailable",
  scanner:{mode:"EUR_USD_every_five_minutes",lastAsset:scanState.lastSymbol,lastUpdatedAt:scanState.updatedAt},
  assets:ASSETS, supportedExpiries:[5,15], updatedAt:now(),
  disclaimer:"External market feed; not Pocket Option OTC quotes."
}));
app.get("/api/assets", (_req,res) => res.json({assets:ASSETS,notice:"هذه أصول السوق العادي؛ لا تمثل أسعار OTC الخاصة بالوسيط."}));
app.get("/api/tick",(_req,res)=>{const ageSeconds=liveTick?Math.max(0,Math.floor((Date.now()-liveTick.receivedAt)/1000)):null;const providerAgeSeconds=liveTick?Math.floor((Date.now()-liveTick.timestamp*1000)/1000):null;const isFresh=Boolean(liveTick&&ageSeconds<=15&&providerAgeSeconds>=-5&&providerAgeSeconds<=15);const delayedAgeSeconds=lastObservedTick?Math.floor((Date.now()-lastObservedTick.timestamp*1000)/1000):null;const delayedTick=lastObservedTick&&delayedAgeSeconds>=15&&delayedAgeSeconds<=600?lastObservedTick:null;res.json({symbol:"EUR/USD",tick:isFresh?liveTick:null,delayedTick,delayedAgeSeconds,streamStatus:liveStreamStatus,ageSeconds,providerAgeSeconds,isFresh,lastTickAt:liveTick?new Date(liveTick.timestamp*1000).toISOString():null,provider:"Twelve Data",note:"External forex feed; not Pocket Option OTC. Both receipt age and provider timestamp must be within 15 seconds."});});
app.get("/api/ticks", (req,res) => {
  res.setHeader("Content-Type","text/event-stream");
  res.setHeader("Cache-Control","no-cache, no-transform");
  res.setHeader("Connection","keep-alive");
  res.flushHeaders?.();
  res.write("retry: 5000\n\n");
  liveClients.add(res);
  res.write("event: status\ndata: "+JSON.stringify({status:liveStreamStatus})+"\n\n");
  if(liveTick)res.write("event: price\ndata: "+JSON.stringify(liveTick)+"\n\n");
  if(lastObservedTick&&Date.now()-lastObservedTick.timestamp*1000>=15000&&Date.now()-lastObservedTick.timestamp*1000<=600000)res.write("event: delayed_price\ndata: "+JSON.stringify(lastObservedTick)+"\n\n");
  const keepAlive=setInterval(()=>{try{res.write(": keepalive\n\n");}catch{}},20000);
  req.on("close",()=>{clearInterval(keepAlive);liveClients.delete(res);});
});

async function candles(symbol, interval, outputsize=180) {
  if (!API_KEY) throw new Error("مفتاح Twelve Data غير مضبوط على الخادم.");
  if (!ASSETS.includes(symbol)) throw new Error("الأصل غير مدعوم.");
  if (!INTERVALS.has(interval)) throw new Error("الإطار الزمني غير مدعوم.");
  const key=[symbol,interval,outputsize].join(":");
  const old=cache.get(key);
  if(old && Date.now()-old.at<90000) return {...old.data,cacheHit:true};
  if(pending.has(key)) return pending.get(key);
  const task=(async()=>{
    const u=new URL("https://api.twelvedata.com/time_series");
    for(const [k,v] of Object.entries({symbol,interval,outputsize:String(outputsize),timezone:"UTC",apikey:API_KEY}))u.searchParams.set(k,v);
    const response=await fetch(u,{signal:AbortSignal.timeout(15000)});
    const data=await response.json();
    if(!response.ok || data.status==="error" || !Array.isArray(data.values)) throw new Error(data.message||"مزود البيانات لم يرجع شموعاً صالحة.");
    let values=data.values.slice().reverse().map(x=>({time:x.datetime,open:Number(x.open),high:Number(x.high),low:Number(x.low),close:Number(x.close)}))
      .filter(x=>[x.open,x.high,x.low,x.close].every(Number.isFinite) && x.high>=Math.max(x.open,x.close,x.low) && x.low<=Math.min(x.open,x.close,x.high));
    if(values.length<55) throw new Error("عدد الشموع غير كافٍ للتحليل.");
    // Remove the still-forming candle to prevent intrabar repainting.
    const duration=intervalMs(interval), current=Date.now();
    while(values.length>2) {
      const t=Date.parse(values[values.length-1].time);
      if(Number.isFinite(t) && t+duration>current) values.pop(); else break;
    }
    if(values.length<55) throw new Error("لا توجد شموع مكتملة كافية للتحليل.");
    const result={values,fetchedAt:now(),provider:"Twelve Data",interval,symbol};
    cache.set(key,{data:result,at:Date.now()}); return result;
  })().finally(()=>pending.delete(key));
  pending.set(key,task); return task;
}
function emaSeries(a,n){
 const out=Array(a.length).fill(null);if(a.length<n)return out;
 const k=2/(n+1);let v=a.slice(0,n).reduce((s,x)=>s+x,0)/n;out[n-1]=v;
 for(let i=n;i<a.length;i++){v=a[i]*k+v*(1-k);out[i]=v;}return out;
}
function ema(a,n){const x=emaSeries(a,n);return x.at(-1)??null;}
function rsi(a,n=14){
 if(a.length<n+1)return null;let gain=0,loss=0;
 for(let i=1;i<=n;i++){const d=a[i]-a[i-1];if(d>0)gain+=d;else loss-=d;}
 let avgGain=gain/n,avgLoss=loss/n;
 for(let i=n+1;i<a.length;i++){const d=a[i]-a[i-1],g=Math.max(0,d),l=Math.max(0,-d);avgGain=(avgGain*(n-1)+g)/n;avgLoss=(avgLoss*(n-1)+l)/n;}
 if(avgLoss===0)return 100;const rs=avgGain/avgLoss;return 100-100/(1+rs);
}
function atr(c,n=14){
 if(c.length<n+1)return null;const tr=[];
 for(let i=1;i<c.length;i++){const p=c[i-1].close,x=c[i];tr.push(Math.max(x.high-x.low,Math.abs(x.high-p),Math.abs(x.low-p)));}
 if(tr.length<n)return null;let v=tr.slice(0,n).reduce((s,x)=>s+x,0)/n;
 for(const x of tr.slice(n))v=(v*(n-1)+x)/n;return v;
}
function macd(a){
 if(a.length<34)return null;const fast=emaSeries(a,12),slow=emaSeries(a,26),lines=[];
 for(let i=0;i<a.length;i++)if(fast[i]!==null&&slow[i]!==null)lines.push(fast[i]-slow[i]);
 const signalSeries=emaSeries(lines,9),line=lines.at(-1),signal=signalSeries.at(-1);
 return signal===null?{line,histogram:null,signal:null}:{line,signal,histogram:line-signal};
}
function aggregateCandles(minuteCandles,minutes){
 const width=minutes*60000,groups=new Map();
 for(const x of minuteCandles){
  const t=Date.parse(x.time);if(!Number.isFinite(t))continue;
  const start=Math.floor(t/width)*width;
  let g=groups.get(start);
  if(!g){g={time:new Date(start).toISOString(),startTime:start,endTime:start+width,open:x.open,high:x.high,low:x.low,close:x.close,count:1};groups.set(start,g);}
  else{g.high=Math.max(g.high,x.high);g.low=Math.min(g.low,x.low);g.close=x.close;g.count++;}
 }
 const lastTime=Date.parse(minuteCandles.at(-1)?.time||"");
 const completeThrough=Number.isFinite(lastTime)?lastTime+60000:0;
 return [...groups.values()].filter(x=>x.count===minutes&&x.endTime<=completeThrough).sort((a,b)=>a.startTime-b.startTime);
}
function summarizeTrades(trades,payout){
 const wins=trades.filter(x=>x.result==="WIN").length,losses=trades.filter(x=>x.result==="LOSS").length,draws=trades.filter(x=>x.result==="DRAW").length;
 const decisive=wins+losses,net=wins*payout-losses,grossWin=wins*payout,grossLoss=losses;
 let equity=0,peak=0,maxDrawdown=0,streak=0,maxLossStreak=0;
 for(const t of trades){equity+=t.result==="WIN"?payout:t.result==="LOSS"?-1:0;peak=Math.max(peak,equity);maxDrawdown=Math.max(maxDrawdown,peak-equity);streak=t.result==="LOSS"?streak+1:0;maxLossStreak=Math.max(maxLossStreak,streak);}
 return {trades:trades.length,wins,losses,draws,winRate:decisive?+(wins/decisive*100).toFixed(2):null,netUnits:+net.toFixed(2),expectancy:trades.length?+(net/trades.length).toFixed(4):null,profitFactor:grossLoss?+(grossWin/grossLoss).toFixed(3):(grossWin?null:0),maxDrawdownUnits:+maxDrawdown.toFixed(2),maxConsecutiveLosses:maxLossStreak};
}
function bands(a,n=20){if(a.length<n)return null;const x=a.slice(-n),mean=x.reduce((s,v)=>s+v,0)/n,sd=Math.sqrt(x.reduce((s,v)=>s+(v-mean)**2,0)/n);return {middle:mean,upper:mean+2*sd,lower:mean-2*sd};}
function analyze(symbol,h1,m15,m5,m1=null,requestedExpiry=0,historical=false){
 const H=h1.values.map(x=>x.close),Q=m15.values.map(x=>x.close),M=m5.values.map(x=>x.close);
 const e20h=ema(H,20),e50h=ema(H,50),e20q=ema(Q,20),e50q=ema(Q,50),e9=ema(M,9),e21=ema(M,21),e50=ema(M,50),e200=ema(M,200);
 const momentum=rsi(M),vol=atr(m5.values),m=macd(M),bb=bands(M),last=m5.values.at(-1),price=last.close;
 const range=Math.max(last.high-last.low,1e-12),body=Math.abs(last.close-last.open)/range,bull=last.close>last.open,bear=last.close<last.open,atrPct=vol/price;
 const confirmBar=m1?.values?.at(-1),confirmRange=confirmBar?Math.max(confirmBar.high-confirmBar.low,1e-12):null,confirmBody=confirmBar?Math.abs(confirmBar.close-confirmBar.open)/confirmRange:0;
 const confirmAgeMs=confirmBar?Math.max(0,Date.now()-(Date.parse(confirmBar.time)+60000)):Infinity;
 const confirmFresh=Boolean(historical?confirmBar:(confirmBar&&confirmAgeMs<=120000));
 const confirmCall=Boolean(confirmFresh&&confirmBar.close>confirmBar.open&&confirmBody>=0.35);
 const confirmPut=Boolean(confirmFresh&&confirmBar.close<confirmBar.open&&confirmBody>=0.35);
 const enough=[e20h,e50h,e20q,e50q,e9,e21,e50,momentum,vol,m?.histogram,bb?.upper].every(Number.isFinite);
 const upH=e20h>e50h,upQ=e20q>e50q,downH=e20h<e50h,downQ=e20q<e50q;
 const volatilityOk=atrPct>=0.00002&&atrPct<=0.002,trendStrength=Math.abs((e20h-e50h)/price),trendOk=trendStrength>=0.00015;
 const call=[upH,upQ,price>e21,price>e50,momentum>=52&&momentum<=68,bull&&body>=0.45,m?.histogram>0,volatilityOk,trendOk];
 const put=[downH,downQ,price<e21,price<e50,momentum<=48&&momentum>=32,bear&&body>=0.45,m?.histogram<0,volatilityOk,trendOk];
 const callScore=call.filter(Boolean).length,putScore=put.filter(Boolean).length;
 let signal="WAIT",reason="الشروط غير مكتملة أو متضاربة؛ لا توجد إشارة دخول.";
 if(enough&&upH&&upQ&&callScore>=7&&confirmCall){signal="CALL";reason=`اتجاه H1 وM15 صاعد، وتحقق ${callScore} من 9 شروط فنية، مع تأكيد شمعة M1 صاعدة؛ لا يعني ذلك ضمان الربح.`;}
 else if(enough&&downH&&downQ&&putScore>=7&&confirmPut){signal="PUT";reason=`اتجاه H1 وM15 هابط، وتحقق ${putScore} من 9 شروط فنية، مع تأكيد شمعة M1 هابطة؛ لا يعني ذلك ضمان الربح.`;}
 const alignedStack=signal==="CALL"?(e9>e21&&e21>e50&&e50>e200):signal==="PUT"?(e9<e21&&e21<e50&&e50<e200):false;
 const momentumQuality=signal==="CALL"?Math.max(0,1-Math.abs(momentum-60)/20):signal==="PUT"?Math.max(0,1-Math.abs(momentum-40)/20):0;
 const bodyQuality=Math.min(1,body/0.8);
 const trendQuality=Math.min(1,trendStrength/0.001);
 const score=signal==="WAIT"?Math.max(callScore,putScore):Math.round(80+5*Number(alignedStack)+5*momentumQuality+5*bodyQuality+5*trendQuality);
 const smartExpiry=trendStrength>0.0008&&body>0.6?15:5;
 const expiryMinutes=EXPIRIES.includes(Number(requestedExpiry))?Number(requestedExpiry):smartExpiry;
 const checks=[
  {name:"اتجاه H1",ok:upH||downH},{name:"تأكيد اتجاه M15",ok:(upH&&upQ)||(downH&&downQ)},
  {name:"السعر مقابل EMA 21",ok:signal==="CALL"?price>e21:signal==="PUT"?price<e21:false},
  {name:"السعر مقابل EMA 50",ok:signal==="CALL"?price>e50:signal==="PUT"?price<e50:false},
  {name:"RSI 14",ok:(momentum>=52&&momentum<=68)||(momentum<=48&&momentum>=32)},
  {name:"MACD",ok:signal==="CALL"?m?.histogram>0:signal==="PUT"?m?.histogram<0:false},
  {name:"شمعة تأكيد",ok:body>=0.45&&(bull||bear)},{name:"التذبذب مناسب",ok:volatilityOk},{name:"الاتجاه ليس جانبياً",ok:trendOk}
 ];
 const recent=m5.values.slice(-50),support=Math.min(...recent.map(x=>x.low)),resistance=Math.max(...recent.map(x=>x.high));
 const previous=m5.values.at(-2),bullishEngulfing=Boolean(previous&&last.close>last.open&&previous.close<previous.open&&last.open<=previous.close&&last.close>=previous.open);
 const bearishEngulfing=Boolean(previous&&last.close<last.open&&previous.close>previous.open&&last.open>=previous.close&&last.close<=previous.open);
 const ageMs=Math.max(0,Date.now()-(Date.parse(last.time)+intervalMs("5min")));
 const freshness=ageMs<=180000?"fresh":ageMs<=900000?"delayed":"stale";
 if(!historical&&freshness!=="fresh"){signal="WAIT";reason=freshness==="delayed"?"بيانات الشموع متأخرة؛ تم إيقاف الإشارة حتى تصل بيانات حديثة.":"آخر شمعة مكتملة قديمة؛ تم إيقاف الإشارة لتجنب استخدام سعر غير حديث.";}
 if(!historical&&!confirmFresh){signal="WAIT";reason="شمعة التأكيد على إطار الدقيقة قديمة أو غير متاحة؛ لا توجد توصية دخول.";}
 if(!historical&&[1,2].includes(Number(requestedExpiry))){signal="WAIT";reason="مدة 1 أو 2 دقيقة غير مدعومة حالياً بتحليل مستقل على إطار الدقيقة؛ تم تعطيل إشارة الدخول لهذه المدة.";}
 const marketRegime=atrPct>0.002?"high_volatility":trendStrength<0.00015?"sideways": "trending";
 const zonePad=vol*0.10;const zoneA=signal==="CALL"?e9-zonePad:signal==="PUT"?e21-zonePad:null;const zoneB=signal==="CALL"?e21+zonePad:signal==="PUT"?e9+zonePad:null;const entryZone=signal==="WAIT"?null:{low:+Math.min(zoneA,zoneB).toFixed(6),high:+Math.max(zoneA,zoneB).toFixed(6),basis:"EMA9/EMA21 pullback band ± 0.10 ATR",validated:false};
 return {symbol,signal,signalStatus:signal==="WAIT"?"WAIT":freshness==="delayed"?"DELAYED":"LIVE",reason,technicalScore:signal==="WAIT"?(freshness==="stale"?0:Math.round(Math.max(callScore,putScore)/9*100)):score,scoreMeaning:"درجة توافق الشروط وليست احتمال ربح",price,entryPrice:price,entryZone,entryCandleTime:last.time,confirmation1m:{fresh:confirmFresh,direction:confirmCall?"CALL":confirmPut?"PUT":"NONE",bodyRatio:+confirmBody.toFixed(3),candleTime:confirmBar?.time||null},priceProvider:"Twelve Data",mode:"live_external_market_data",feedFetchedAt:m5.fetchedAt,providerCandleTime:last.time,latestCandleComplete:true,
  feedAgeSeconds:Math.round(ageMs/1000),freshness,marketRegime,support:+support.toFixed(6),resistance:+resistance.toFixed(6),candlePatterns:{bullishEngulfing,bearishEngulfing,bodyRatio:+body.toFixed(3)},
  rsi:+momentum.toFixed(2),atr:+vol.toFixed(6),atrPercent:+(atrPct*100).toFixed(4),ema9:+e9.toFixed(6),ema21:+e21.toFixed(6),ema50:+e50.toFixed(6),ema200:e200===null?null:+e200.toFixed(6),
  ema20H1:+e20h.toFixed(6),ema50H1:+e50h.toFixed(6),ema20M15:+e20q.toFixed(6),ema50M15:+e50q.toFixed(6),
  macd:m?{line:+m.line.toFixed(7),signal:m.signal===null?null:+m.signal.toFixed(7),histogram:m.histogram===null?null:+m.histogram.toFixed(7)}:null,
  bollinger:bb,checks,timeframe:"H1 + M15 + M5",expiryMinutes,expirySource:requestedExpiry?"manual":"volatility_and_trend_rule",expiresAt:new Date(Date.now()+expiryMinutes*60000).toISOString(),
  calculatedAt:now(),candleTime:last.time,otcWarning:"هذه بيانات السوق الخارجي وليست أسعار OTC الموثقة من Pocket Option."};
}
async function signalFor(symbol,expiry=0){
 const [h1,m15,m5,m1]=await Promise.all([candles(symbol,"1h",220),candles(symbol,"15min",220),candles(symbol,"5min",220),candles(symbol,"1min",220)]);
 return analyze(symbol,h1,m15,m5,m1,expiry);
}
app.get("/api/signal",async(req,res)=>{
 const symbol=String(req.query.symbol||"EUR/USD").toUpperCase(),expiry=Number(req.query.expiry)||0;
 try{if(!ASSETS.includes(symbol))return res.status(400).json({signal:"WAIT",error:"الأصل غير مدعوم."});
 if(expiry&&![5,15].includes(expiry))return res.status(400).json({signal:"WAIT",error:"المدد المتاحة حالياً للتحليل المباشر هي 5 أو 15 دقيقة؛ 1 و2 دقيقة معطلتان حتى يتوفر تحليل مستقل موثوق."});
 const d=await signalFor(symbol,expiry);if(!hasFreshLiveTick()){d.signal="WAIT";d.signalStatus="WAIT";d.technicalScore=0;d.reason="لا يوجد tick لحظي حديث خلال آخر 15 ثانية؛ تم إيقاف إشارة الدخول حتى يعود البث."; }res.json(d);
 }catch(e){res.status(503).json({mode:"unavailable",signal:"WAIT",error:e.message,calculatedAt:now()});}
});
// Background scanner evaluates the single supported asset every five minutes.
async function scanNextAsset(){
 if(scanBusy||!API_KEY)return;
 scanBusy=true;
 const symbol="EUR/USD";
 try{const result=await signalFor(symbol);const rawSignal=result.signal,rawReason=result.reason,tickFresh=hasFreshLiveTick();if(!tickFresh){result.signal="WAIT";result.signalStatus="WAIT";result.technicalScore=0;result.reason="لا يوجد tick لحظي حديث خلال آخر 15 ثانية؛ تم إيقاف نتيجة الفحص."; }scanState.results[symbol]=result;scanState.results[symbol].scanStatus="scanned";console.log("Background scan",symbol,"raw="+rawSignal,"final="+result.signal,"freshness="+(result.freshness||"unknown"),"tickFresh="+tickFresh,"rsi="+(result.rsi??"n/a"),"score="+(result.technicalScore??"n/a"),"reason="+String(rawReason||result.reason||"").slice(0,180));}
 catch(e){scanState.results[symbol]={symbol,signal:"WAIT",technicalScore:0,error:e.message,mode:"unavailable",scanStatus:"error",calculatedAt:now()};console.warn("Background scan unavailable",symbol);}
 scanState.lastSymbol=symbol;scanState.updatedAt=now();scanCursor=0;
 scanState.nextScanAt=new Date(Date.now()+300000).toISOString();
 scanBusy=false;
}
app.get("/api/scan",(_req,res)=>{
 const results=ASSETS.map(symbol=>scanState.results[symbol]||{symbol,signal:"WAIT",technicalScore:0,scanStatus:API_KEY?"pending":"unavailable"});
 const ranked=results.filter(x=>x.signal!=="WAIT"&&x.freshness==="fresh").sort((a,b)=>b.technicalScore-a.technicalScore);
 const scanned=results.filter(x=>x.scanStatus==="scanned"||x.scanStatus==="error").length;
 res.json({scanned,totalAssets:ASSETS.length,completeUniverse:scanned===ASSETS.length,results,bestOpportunity:ranked[0]||null,updatedAt:scanState.updatedAt,lastSymbol:scanState.lastSymbol,nextScanAt:scanState.nextScanAt,scanIntervalSeconds:300,mode:"EUR_USD_background_scan_every_five_minutes",note:"يتم فحص EUR/USD كل خمس دقائق لتقليل استهلاك حصة مزود البيانات. قد يتوقف الفحص أثناء نوم الخدمة المجانية؛ لا تُعد النتائج المعلقة فرصاً."});
});
// Historical simulation: signal uses data through candle i only; entry is next candle open, exit after expiry bars.
app.get("/api/backtest",async(req,res)=>{
 const symbol=String(req.query.symbol||"EUR/USD").toUpperCase(),expiry=Number(req.query.expiry)||5,payout=Number(req.query.payout??0.8),requested=Number(req.query.outputsize)||5000;
 if(!ASSETS.includes(symbol))return res.status(400).json({error:"الأصل غير مدعوم."});
 if(!EXPIRIES.includes(expiry)||!Number.isFinite(payout)||payout<=0||payout>1.5)return res.status(400).json({error:"تحقق من المدة ونسبة العائد."});
 try{
  const d=await candles(symbol,"1min",Math.min(5000,Math.max(1000,requested))),minute=d.values;
  const m5=aggregateCandles(minute,5),m15=aggregateCandles(minute,15),h1=aggregateCandles(minute,60),m1=minute;
  if(m5.length<230||m15.length<55||h1.length<52)throw new Error("التاريخ المتاح لا يكفي لاختبار متعدد الأطر؛ نحتاج فترة تاريخية أطول.");
  const splitTime=Date.parse(minute[Math.floor(minute.length*0.7)].time),all=[];
  let nextAllowed=0;
  for(let j=220;j<m5.length-1;j++){
   const sigBar=m5[j],signalEnd=sigBar.endTime;
   if(signalEnd<nextAllowed)continue;
   const h=h1.filter(x=>x.endTime<=signalEnd),q=m15.filter(x=>x.endTime<=signalEnd),m=m5.slice(0,j+1);
   if(h.length<50||q.length<50)continue;
   const m1History=m1.filter(x=>Date.parse(x.time)+60000<=signalEnd);\n   const dSignal=analyze(symbol,{values:h},{values:q},{values:m},{values:m1History},0,true);
   if(dSignal.signal==="WAIT")continue;
   const entryIndex=minute.findIndex(x=>Date.parse(x.time)===signalEnd);
   if(entryIndex<0||entryIndex+expiry>minute.length)continue;
   let contiguous=true;for(let k=entryIndex+1;k<entryIndex+expiry;k++)if(Date.parse(minute[k].time)!==Date.parse(minute[k-1].time)+60000){contiguous=false;break;}
   if(!contiguous)continue;
   const entry=minute[entryIndex].open,exitBar=minute[entryIndex+expiry-1],exit=exitBar.close;
   const win=dSignal.signal==="CALL"?exit>entry:exit<entry;
   const result=exit===entry?"DRAW":win?"WIN":"LOSS";
   all.push({signalTime:sigBar.time,entryTime:minute[entryIndex].time,exitTime:exitBar.time,direction:dSignal.signal,entry:+entry.toFixed(6),exit:+exit.toFixed(6),result,period:Date.parse(sigBar.time)<splitTime?"development":"out_of_sample"});
   nextAllowed=Date.parse(exitBar.time)+60000;
  }
  const development=all.filter(x=>x.period==="development"),outOfSample=all.filter(x=>x.period==="out_of_sample");
  res.json({symbol,provider:d.provider,mode:"historical_multi_timeframe_simulation",intervals:["H1","M15","M5"],executionResolution:"1min",expiryMinutes:expiry,payoutAssumption:payout,sourceFetchedAt:d.fetchedAt,firstCandle:minute[0].time,lastCandle:minute.at(-1).time,candles:minute.length,split:{developmentPercent:70,outOfSamplePercent:30,splitTime:new Date(splitTime).toISOString()}, historySpanDays:+((Date.parse(minute.at(-1).time)-Date.parse(minute[0].time))/86400000).toFixed(2),validationQuality:outOfSample.length<30||((Date.parse(minute.at(-1).time)-Date.parse(minute[0].time))/86400000)<30?"insufficient_history_or_out_of_sample_sample":"minimum_sample_reached",total:summarizeTrades(all,payout),development:summarizeTrades(development,payout),outOfSample:summarizeTrades(outOfSample,payout),methodology:"The same H1/M15/M5 signal rules are replayed chronologically. Indicators use only fully closed candles available at signal time. Entry is the next one-minute candle open; exit is the close after the selected number of minutes. Only one position is open at a time. The final 30% is reported separately and is not used to tune parameters.",limitations:["لا تشمل النتائج فروق الأسعار أو الانزلاق أو انقطاع البيانات.","نسبة العائد افتراض يدوي وليست نسبة موثقة من الوسيط.","بيانات السوق الخارجي لا تحاكي أسعار OTC الخاصة بالوسيط.","الاختبار التاريخي لا يثبت الأداء المستقبلي؛ يلزم اختبار تجريبي مستقبلي."],sample:all.slice(-100)});
 }catch(e){res.status(503).json({error:e.message,mode:"unavailable"});}
});
app.get("/api/history",async(req,res)=>{
 const symbol=String(req.query.symbol||"EUR/USD").toUpperCase(),interval=String(req.query.interval||"5min");
 try{const d=await candles(symbol,interval,Math.min(500,Math.max(60,Number(req.query.outputsize)||200)));res.json({symbol,interval,provider:d.provider,fetchedAt:d.fetchedAt,values:d.values});}
 catch(e){res.status(503).json({error:e.message,mode:"unavailable"});}
});

let liveSocket=null,liveTick=null,lastObservedTick=null,lastRejectedStaleTick=null,observedTickCount=0,staleTickCount=0,liveStreamStatus="disconnected",liveClients=new Set(),liveHeartbeat=null,liveReconnect=null,liveRetryMs=5000,liveFirstTickLogged=false,liveTickCount=0,lastLiveError=null;
function publishLiveEvent(event,payload){
  const line="event: "+event+"\ndata: "+JSON.stringify(payload)+"\n\n";
  for(const client of liveClients){try{client.write(line);}catch{liveClients.delete(client);}}
}
function connectLivePriceStream(){
  if(!API_KEY){liveStreamStatus="missing_api_key";return;}
  if(liveSocket&&(liveSocket.readyState===WebSocket.OPEN||liveSocket.readyState===WebSocket.CONNECTING))return;
  clearTimeout(liveReconnect);
  liveStreamStatus="connecting";publishLiveEvent("status",{status:liveStreamStatus});
  const socket=new WebSocket("wss://ws.twelvedata.com/v1/quotes/price?apikey="+encodeURIComponent(API_KEY));
  liveSocket=socket;
  socket.on("open",()=>{
    liveRetryMs=5000;liveStreamStatus="subscribing";
    socket.send(JSON.stringify({action:"subscribe",params:{symbols:"EUR/USD"}}));
    liveHeartbeat=setInterval(()=>{if(socket.readyState===WebSocket.OPEN)socket.send(JSON.stringify({action:"heartbeat"}));},10000);
    publishLiveEvent("status",{status:liveStreamStatus});
    console.log("Twelve Data WebSocket connected; subscribing EUR/USD");
  });
  socket.on("message",(raw)=>{
    let msg;try{msg=JSON.parse(raw.toString());}catch{return;}
    if(msg.event==="subscribe-status"){
      const ok=Array.isArray(msg.success)&&msg.success.some(x=>x.symbol==="EUR/USD");
      liveStreamStatus=ok?"subscribed":(msg.status==="error"?"subscription_error":"subscription_pending");
      publishLiveEvent("status",{status:liveStreamStatus,details:msg.fails||[]});
      console.log("Twelve Data subscription",liveStreamStatus);
    }else if(msg.event==="price"&&msg.symbol==="EUR/USD"&&Number.isFinite(Number(msg.price))&&Number.isFinite(Number(msg.timestamp))){
      const providerAgeMs=Date.now()-Number(msg.timestamp)*1000;
      if(providerAgeMs< -5000||providerAgeMs>600000){liveStreamStatus="stale_tick";publishLiveEvent("status",{status:liveStreamStatus,providerAgeSeconds:Math.floor(providerAgeMs/1000)});return;}
      const observed={symbol:"EUR/USD",price:Number(msg.price),timestamp:Number(msg.timestamp),receivedAt:Date.now(),provider:"Twelve Data",type:msg.type||"Forex"};lastObservedTick=observed;observedTickCount++;
      if(providerAgeMs>15000){staleTickCount++;lastRejectedStaleTick=observed;liveStreamStatus="stale_tick";publishLiveEvent("delayed_price",observed);publishLiveEvent("status",{status:liveStreamStatus,providerAgeSeconds:Math.floor(providerAgeMs/1000)});return;}
      liveTick=observed;liveTickCount++;lastLiveError=null;
      if(!liveFirstTickLogged){liveFirstTickLogged=true;console.log("First live EUR/USD tick received",liveTick.price,new Date(liveTick.timestamp*1000).toISOString());}
      liveStreamStatus="live";publishLiveEvent("price",liveTick);
    }else if(msg.event==="status"){
      publishLiveEvent("status",{status:msg.status||"provider_status",message:msg.message||""});
    }
  });
  socket.on("error",(err)=>{liveStreamStatus="connection_error";lastLiveError=String(err.message||err);console.warn("Twelve Data WebSocket error:",lastLiveError);publishLiveEvent("status",{status:liveStreamStatus});});
  socket.on("close",()=>{
    clearInterval(liveHeartbeat);liveHeartbeat=null;
    liveSocket=null;liveStreamStatus="disconnected";publishLiveEvent("status",{status:liveStreamStatus});
    liveReconnect=setTimeout(connectLivePriceStream,liveRetryMs);
    liveRetryMs=Math.min(60000,liveRetryMs*2);
  });
}

app.listen(PORT,()=>{
 console.log("SMART POCKET listening on "+PORT);
 connectLivePriceStream();
 const first=setTimeout(()=>scanNextAsset().catch(e=>console.error("Initial scan:",e.message)),30000);first.unref?.();
 const timer=setInterval(()=>scanNextAsset().catch(e=>console.error("Background scan:",e.message)),300000);timer.unref?.();
});