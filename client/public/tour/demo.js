// A self-contained, fictional session. No account, order, notification or model clients.
"use strict";
const $ = id => document.getElementById(id);
const icons = {
  candles:"M6 3v4m0 9v5M3 7h6v9H3zM17 2v3m0 8v7m-3-15h6v8h-6z",
  call:"M3 4h18v13H9l-6 4zM7 9h10M7 13h6",
  bell:"M4 17h16l-2-4V9a6 6 0 0 0-12 0v4zM10 20q2 3 4 0M12 3V2",
  trade:"M6 3v6m0 6v6M3 9h6v6H3zM15 5h6M15 12h6M15 19h6",
  manage:"M3 6h6m4 0h8M3 18h10m4 0h4M3 12h2m4 0h12M9 4h4v4H9zM5 10h4v4H5zM13 16h4v4h-4z",
  review:"M3 3v18h18M7 16v-4m6 4V8m6 8V4",
  link:"M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2",
  expand:"M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6",
  close:"M5 5l14 14M5 19 19 5",
  reset:"M4 4v6h6M4 10a8 8 0 1 1 1 7",
  fib:"M3 4h18M3 10h14M3 14h18M3 20h12M3 20 21 4",
  vwap:"M2 17c6-15 10 5 20-12M2 21C9 10 14 22 22 12",
  profile:"M3 3v18M6 5h5m-5 4h11m-11 4h15M6 17h9M6 21h2",
  cursor:"M4 3l15 10-7 1-3 7z",
  plane:"M2 11 22 3l-5 18-6-5-4 3 1-6 9-6-7 8",
  ai:"M10 3c0 6-2 9-8 9 6 0 8 3 8 9 0-6 2-9 8-9-6 0-8-3-8-9zM19 2v6m-3-3h6",
};
const icon = name => `<svg aria-hidden="true" class="ico" viewBox="0 0 24 24"><path d="${icons[name]}"/></svg>`;
const chapters = [["candles","Chart"],["call","Call sheet"],["bell","Alerts"],["trade","Execution"],["manage","Management"],["review","Journal & AI"]];
const frames = ["5m","15m","1h"];
const studies = [
  ["fib","Fib","Retracement from the swing low to the high. The shaded band spans .618 to .786."],
  ["vwap","AVWAP","Volume-weighted average price anchored at the swing low."],
  ["profile","Profile","Volume traded by price across this range."],
];
const readings = [
  ["15m","Pullback",-2,13,25], ["1h","Rising",3,13,25],
  ["4h","Uptrend",5,13,25], ["1D","Uptrend",4,13,25],
];
const price = n => Math.round(n).toLocaleString("en-US");
const rText = n => (n>0?"+":"")+Number(n.toFixed(2))+"R";
const cash = n => "$"+n.toLocaleString("en-US",{minimumFractionDigits:Number.isInteger(n)?0:2,maximumFractionDigits:2});
const signed = n => (n>0?"+":n<0?"−":"")+cash(Math.abs(n));
const entry = 67485, startStop = 66985, mark = 68335;
const venues = ["Hyperliquid","Ownit"];
const fresh = () => ({
  step:0, tf:"15m", fib:true, vwap:true, profile:true, pin:null, hover:null,
  alert:68020, fired:false, source:true, risk:[100,50], enabled:[true,true],
  preview:false, filled:false, stop:startStop, target:68985, units:"R",
});
let state = fresh();
const risk = () => state.risk.reduce((sum,n,i)=>sum+(state.enabled[i]?n:0),0);
const validRisk = () => state.enabled.some(Boolean) && state.risk.every((v,i)=>!state.enabled[i] || (Number.isInteger(v) && v>0 && v<=1000));
const phase = () => state.step>=4 ? 2 : state.step===2 && state.fired || state.step===3 ? 1 : 0;
const last = () => phase()===2 ? mark : phase()===1 ? entry : 68230;
const rr = n => (n-entry)/(entry-startStop);

// One tape at 5m, resampled for all views. The final legs touch the limit and recover.
function makeTape(){
  const points = [[0,67750],[7,68010],[13,67530],[19,67660],[26,66900],[31,67200],[34,67110],[42,67890],[47,67760],[53,68350],[58,68080],[64,68370],[69,69140],[73,69020],[79,69900],[82,69500],[85,69630],[92,68820],[96,68980],[101,68450],[106,68780],[111,68230],[116,67485],[119,67740],[123,67680],[127,68170],[130,68010],[135,68335]];
  let seed=191, old=67740;
  const rand=()=> (seed=seed*16807%2147483647)/2147483647;
  const bars=[];
  for(let i=0;i<points.length-1;i++){
    const [a,p]=points[i], [b,q]=points[i+1];
    for(let n=a*3+1;n<=b*3;n++){
      const c=n===b*3?q:Math.round(p+(q-p)*(n-3*a)/(3*(b-a))+(rand()-.5)*166);
      const h=Math.min(69995,Math.max(c,old)+18+rand()*65);
      const l=Math.max(66805,Math.min(c,old)-17-rand()*64);
      bars.push({o:old,c,h:n===237?70000:h,l:n===78?66800:l,v:Math.round(15+rand()*60+Math.abs(old-c)*.41),n});
      old=c;
    }
  }
  return bars;
}
const tape = makeTape();
// Seed the longer frames with a fictional prior session, then sample each
// timeframe's EMA at the end of the visible bars, including the forming bar.
function averages(bars,index,period){
  const size=[3,12,48,288][index], k=2/(period+1);
  let prior=[67740,67500,67200,67000][index]-(period-13)*20;
  const samples=tape.map(b=>{
    const value=prior+(b.c-prior)*k;
    if((b.n+96)%size===0)prior=value;
    return value;
  });
  return bars.map(b=>samples[b.n-1]);
}
function market(){
  const size={"5m":1,"15m":3,"1h":12}[state.tf];
  const raw=tape.slice(0,[333,348,405][phase()]);
  let volume=0, amount=0;
  const rows=[];
  for(let i=0;i<raw.length;i+=size){
    const group=raw.slice(i,i+size);
    for(const b of group) if(b.n>=78){ volume+=b.v; amount+=b.v*(b.h+b.l+b.c)/3; }
    rows.push({o:group[0].o,c:group.at(-1).c,h:Math.max(...group.map(x=>x.h)),l:Math.min(...group.map(x=>x.l)),
      v:group.reduce((v,b)=>v+b.v,0),n:group.at(-1).n,avg:volume?amount/volume:null});
  }
  return rows;
}
const time = n => new Date((n*5+480)*60000).toISOString().slice(11,16);
let geom, dragging=null;
function draw(){
  if(state.step===5) return;
  const w=$("plot").clientWidth,h=$("plot").clientHeight;
  if(!w||!h) return;
  const width=w-68, top=24, base=h-42, small=w<520;
  const all=market();
  const data=state.tf==="5m"?all.slice(small?-66:-145):all;
  const dx=width/(data.length+Math.ceil(data.length*.07)), x=i=>Math.round((i+.6)*dx)+.5;
  const hi=70250,lo=66550;
  const y=p=>Math.round(top+(hi-p)*(base-top)/(hi-lo))+.5;
  const inv=py=>Math.round((hi-(py-top)*(hi-lo)/(base-top))/5)*5;
  geom={x,y,inv,dx,data,width};
  const text=(x,y,s,fill="#8d9cb2",anchor="start")=>`<text x="${x}" y="${y}" fill="${fill}" text-anchor="${anchor}">${s}</text>`;
  const line=(x,y,u,v,c,d="")=>`<path d="M${x} ${y}L${u} ${v}" stroke="${c}" stroke-dasharray="${d}"/>`;
  const rect=(x,y,w,h,fill,rx=0)=>`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}"/>`;
  let svg=`<defs><clipPath id="window"><rect width="${width}" height="${base+12}"/></clipPath></defs>`;
  const labels=[],overlay=[];
  for(let p=67000;p<=hi;p+=small?1000:500){
    svg+=line(0,y(p),width,y(p),"#202735");
    labels.push([p,price(p)]);
  }
  const jump=Math.ceil(data.length/(small?4:7));
  for(let i=Math.max(2,Math.ceil(24/dx));i<data.length;i+=jump){
    svg+=line(x(i),0,x(i),h-24,"#1a212e")+text(x(i),h-8,time(data[i].n),"#8290a7","middle");
  }
  const level=(p,tag,c,d="",from=0)=>{
    if(!overlay.some(l=>l.p===p))overlay.push({p,c});
    svg+=line(from,y(p),width,y(p),c,d);
    if(tag) svg+=rect(from+4,y(p)-11,tag.length*7.35+14,21,"#0e1420",4)+text(from+10,y(p)+4,tag,c);
  };
  svg+='<g clip-path="url(#window)">';
  if(state.profile && state.step<3){
    const bins=Array(48).fill(0);
    data.forEach(b=>{ const k=Math.floor((b.c-lo)/(hi-lo)*bins.length); if(k>=0&&k<bins.length)bins[k]+=b.v; });
    const high=Math.max(...bins);
    bins.forEach((v,i)=>{const a=width*v/high*.145;
      svg+=rect(width-a,top+(base-top)*(47-i)/48,a,Math.max(1,(base-top)/48-1),v===high?"#668ffd77":"#678ad438");
    });
  }
  if(state.fib && state.step<3){
    const a=Math.max(0,data.findIndex(b=>b.n>=78));
    svg+=rect(x(a),y(68022),width-x(a),y(entry)-y(68022),"#426bfb17");
    for(const [p,l] of [[68022,".618"],[entry,".786"]]){
      svg+=line(x(a),y(p),width,y(p),"#698fff99","5 4");
      if(state.step===0) svg+=text(width-5,y(p)-6,l,"#93afff","end");
    }
  }
  if(state.step>=3){
    const a=width*.61;
    svg+=rect(a,y(state.target),width-a,y(Math.max(state.stop,entry))-y(state.target),"#3cd8a51a");
    if(state.stop<entry)svg+=rect(a,y(entry),width-a,y(state.stop)-y(entry),"#ff65731a");
  }
  function trace(values,color){
    let d="";
    values.slice(-data.length).forEach((v,i)=>{if(v!=null)d+=(d?"L":"M")+x(i)+" "+y(v)});
    svg+=`<path d="${d}" fill="none" stroke="${color}" stroke-width="1.65" stroke-linejoin="round"/>`;
  }
  if(state.vwap) trace(data.map(b=>b.avg),"#efa95c");
  const read=state.hover??state.pin;
  if(read!=null && state.step===0){
    const [, , ,fast,slow]=readings[read];
    [fast,slow].forEach((period,j)=>{
      trace(averages(data,read,period),j?"#b494ff":"#53dbc0");
    });
  }
  const maxVol=Math.max(...data.map(b=>b.v));
  data.forEach((b,i)=>{
    const c=b.c>=b.o?"#d5e0f3":"#4378ff",bw=Math.max(1,dx*.72),v=b.v/maxVol*29;
    svg+=line(x(i),y(b.h),x(i),y(b.l),c)+rect(x(i)-bw/2,Math.min(y(b.c),y(b.o)),bw,Math.max(1,Math.abs(y(b.c)-y(b.o))),c);
    svg+=rect(x(i)-bw/2,base+11-v,bw,v,c+"55");
  });
  svg+="</g>";
  if(state.step===1 || state.step>=3){
    const drag=state.step===4;
    level(state.target,drag?"":"TP","#50dbab");
    level(state.stop,drag?"":"SL","#ff878f");
    level(entry,drag?"Entry":state.step===1?"Limit":"Buy limit","#ffba71","5 3",drag?width*.4:0);
  }
  if(state.step===2)level(state.alert,state.fired?"Triggered":"Telegram","#87aaff","5 4");
  if(last()!==entry || state.step===2) level(last(),"","#88a7ff","2 4",width*.38);
  for(const [p,s] of labels) if(!overlay.some(l=>Math.abs(y(l.p)-y(p))<(small?33:22)))svg+=text(width+8,y(p)+4,s);
  // Separate nearby price markers even when the stop is at breakeven.
  let edge=-11;
  for(const {p,c} of overlay.sort((a,b)=>b.p-a.p)){
    const pos=Math.max(edge+22,y(p)); edge=pos;
    svg+=line(width-5,y(p),width,pos,c)+rect(width,pos-10,65,21,c,3)+text(width+32,pos+4,price(p),"#081020","middle");
  }
  if(read!=null&&state.step===0){
    const [tf,,,fast,slow]=readings[read];
    svg+=rect(6,5,205,23,"#101724",4)+text(12,21,tf)+text(56,21,"EMA "+fast,"#53dbc0")+text(130,21,"EMA "+slow,"#c6adff");
  }
  $("chart").innerHTML=svg;
  $("chart").setAttribute("aria-label",`Simulated BTC USD, ${state.tf}, last ${price(last())}.${state.step>=3?` Long at ${price(entry)}, stop ${price(state.stop)}, target ${price(state.target)}.`:""}`);
  for(const el of $("draggers").children){
    const key=el.dataset.level;
    el.style.top=y(state[key])+"px";
    el.setAttribute("aria-valuenow",state[key]);
    el.setAttribute("aria-valuetext",price(state[key])+" · "+rText(rr(state[key])));
    el.textContent="⠿ "+(key==="stop"?"SL ":"TP ")+rText(rr(state[key]));
  }
}

const row=(name,value,tone="")=>`<div class="row flex"><span class="dim">${name}</span><strong class="${tone}">${value}</strong></div>`;
const tip=(i,s)=>`<div class="tip">${icon(i)}<span>${s}</span></div>`;
const segments=(id,labels,on)=>`<div id="${id}" class="seg flex">${labels.map((s,i)=>`<button aria-pressed="${i===on}">${s}</button>`).join("")}</div>`;
function panel(title,lead,body,next,category=chapters[state.step][1]){
  $("panel").innerHTML=`<div><div class="eyebrow">${category}</div><h2 tabindex="-1">${title}</h2><p>${lead}</p></div>${body}
    <div class="actions flex">${state.step?'<button class="outlined" id="back">Back</button>':""}<button class="primary" id="next">${next}</button></div>`;
  if($("back"))$("back").onclick=()=>go(state.step-1);
  $("next").onclick=()=>go(state.step+1);
}
function readChapter(){
  panel("Find the pullback.","Bitcoin is pulling back inside a larger uptrend. Where would you look for a long?",
    `<div class="box" id="read"><div class="flex row"><strong>Market Read</strong><span></span><small>Strength</small></div>
      ${readings.map(([tf,d,n],i)=>`<button class="row flex" aria-pressed="false" title="Show ${tf} moving averages" aria-label="${tf} ${d}, strength ${Math.abs(n)} of 5. Show moving averages"><strong>${tf}</strong><span class="${n>0?"up":"down"}">${d}</span>
      <span class="strength ${n>0?"up":"down"}">${Array.from({length:5},(_,k)=>`<i class="${k>=Math.abs(n)?"empty":""}"></i>`).join("")}</span></button>`).join("")}</div>`+
    tip("cursor","Hover a timeframe to reveal its moving averages on the chart. Tap to pin them."),"Inspect the Discord call","Custom indicators");
  const buttons=[...$("read").querySelectorAll("button")];
  const sync=()=>{ buttons.forEach((b,i)=>b.setAttribute("aria-pressed",i===state.pin)); draw(); };
  buttons.forEach((b,i)=>{
    b.onpointerenter=e=>{if(e.pointerType==="mouse"){state.hover=i;draw()}};
    b.onpointerleave=b.onblur=()=>{state.hover=null;draw()};
    b.onfocus=()=>{state.hover=i;draw()};
    b.onclick=()=>{state.pin=i===state.pin?null:i;state.hover=null;sync()};
  });
  sync();
}
function callChapter(){
  panel("Check the source.","A coach posts in Discord. Edgeline puts the setup on your chart and keeps the original beside it.",
    segments("source",["Discord post","Parsed plan"],state.source?0:1)+
    `<div class="box padded" id="message"></div>`+
    `<details><summary>Would it trade?</summary>${row("Pilot · paper","Waiting for limit")}${row("Propr · rules","Review condition","warm")}<small>Sample decision. Check the inferred swing low before following the call.</small></details>`,"Set a Telegram alert");
  const buttons=[...$("source").children];
  function message(){
    buttons.forEach((b,i)=>b.setAttribute("aria-pressed",state.source===!i));
    $("message").innerHTML=state.source?`<div class="flex"><span class="avatar">C</span><strong>Coach</strong><small>#btc · 15m</small></div>
      <blockquote>“BTC long on the first pullback. Limit 67,485 at the .786, stop 66,985, take profit 68,985. Cancel if we lose the swing low first.”</blockquote>`:
      `<strong>BTC · Long limit</strong>${row("Entry, stop and target","Explicit","warm")}${row("Timeframe","15m")}<p class="meta">“Swing low” needs interpretation. The chart suggests 66,800. Check that condition before acting.</p>`;
  }
  buttons.forEach((b,i)=>b.onclick=()=>{state.source=i===0;message()});
  message();
}
function alertChapter(){
  panel("Let price come to you.","Choose where Telegram should warn you as BTC falls toward the limit.",
    `<div><label for="trigger" class="row flex">Crossing down <strong id="level" class="blue"></strong></label>
    <input id="trigger" class="track" type="range" min="67550" max="68150" step="10" value="${state.alert}"></div>
    <div class="box padded" aria-live="polite" id="phone"></div>
    <button class="outlined" id="fire"></button>`,"Build the ticket","Telegram alerts");
  function sync(){
    $("level").textContent=price(state.alert);
    $("phone").innerHTML=`<div class="flex blue">${icon("plane")}<strong>Edgeline</strong><span class="grow"></span><small>${state.fired?"Simulated · now":"Preview"}</small></div>
      <blockquote>BTC crossed below ${price(state.alert)}. Your .786 limit is ${price(state.alert-entry)} lower.</blockquote>`;
    $("fire").textContent=state.fired?"Reset price":"Replay the price drop";
    draw();
  }
  $("trigger").oninput=e=>{state.alert=+e.target.value;state.fired=false;sync()};
  $("fire").onclick=()=>{state.fired=!state.fired;sync()};
  sync();
}
function ticketChapter(){
  const preview=state.preview;
  const list=venues.map((v,i)=>preview?
    state.enabled[i]?row(v,cash(state.risk[i])+" risk"):"":
    `<div class="row flex"><label class="flex"><input type="checkbox" ${state.enabled[i]?"checked":""}>${v}</label>
      <label>$ <input type="number" aria-label="${v} risk in dollars" min="1" max="1000" step="1" value="${state.risk[i]}" ${state.enabled[i]?"":"disabled"}></label></div>`).join("");
  panel(preview?"Review the order.":"One plan, two venues.",preview?"Each venue uses the levels on the chart. Confirm to simulate a fill.":"Choose a venue and set the dollars at risk on each. Edgeline sizes the entries from the stop.",
    `<div class="box" id="venues">${list}<div class="row flex"><strong>Total risk</strong><strong id="risk"></strong></div></div>`+
    tip("trade","Hyperliquid connects directly. Ownit uses a browser add-on for prop trades. Submission alone never proves a fill."),
    preview?"Simulate fill":"Preview order","Multi-venue execution");
  function sync(){
    $("risk").textContent=validRisk()?cash(risk()):"Select risk of $1–1,000";
    $("next").disabled=!validRisk();
  }
  if(!preview) [...$("venues").querySelectorAll(".row")].slice(0,2).forEach((el,i)=>{
    const [on,amount]=el.querySelectorAll("input");
    on.onchange=()=>{state.enabled[i]=on.checked;amount.disabled=!on.checked;sync()};
    amount.oninput=()=>{state.risk[i]=Number(amount.value);sync()};
  });
  sync();
  if(preview)$("back").onclick=()=>{state.preview=false;ticketChapter();$("next").focus()};
  $("next").onclick=()=>{
    if(!validRisk())return;
    if(preview){state.filled=true;go(4)} else {state.preview=true;ticketChapter();$("next").focus()}
  };
}
function syncManagement(){
  $("stopValue").textContent=signed(risk()*rr(state.stop));
  $("stopValue").className=state.stop===entry?"":state.stop<entry?"down":"up";
  $("targetValue").textContent=signed(risk()*rr(state.target));
  draw();
}
function manageChapter(){
  panel("Manage from the chart.","The limit filled in this replay. Drag SL or TP and watch the combined outcome change before fees.",
    `<div class="box">${venues.map((v,i)=>state.enabled[i]?row(v+" · open",signed(state.risk[i]*rr(mark)),"up"):"").join("")}
      <div class="row flex">At stop <strong id="stopValue"></strong></div><div class="row flex">At target <strong id="targetValue" class="up"></strong></div></div>
    <div class="seg flex"><button id="be">Breakeven</button><button id="undo">Reset levels</button></div>`+
    tip("manage","Try a stop at entry, then close at the current price to record the result."),"Close & review","Simulated position");
  $("be").onclick=()=>{state.stop=entry;syncManagement()};
  $("undo").onclick=()=>{state.stop=startStop;state.target=68985;syncManagement()};
  syncManagement();
}
function journalChapter(){
  const rs=[-.7,1.3,-1,2.1,-.5,.4,1.8,-1,-.3,1.4,.6,-1,2.3,-.6,1.1,-1,.4,1.2,-.4,rr(mark)];
  const equity=[0];
  for(const r of rs)equity.push(equity.at(-1)+r);
  const win=rs.filter(r=>r>0).length;
  const max=Math.max(...equity),min=Math.min(...equity);
  const pts=equity.map((n,i)=>[i*40,177-(n-min)/(max-min)*160]);
  const path="M"+pts.map(pair=>pair.join(",")).join(" L");
  const fmt=n=>state.units==="R"?rText(n):signed(n*risk());
  $("stats").innerHTML=`<div class="flex"><h2>Performance</h2><span class="grow"></span>${segments("units",["R","USD"],state.units==="R"?0:1)}</div>
    <div class="metrics"><div><small>Net result</small><strong class="up">${fmt(equity.at(-1))}</strong></div><div><small>Win rate</small><strong>${win/rs.length*100|0}%</strong></div><div><small>Trades</small><strong>${rs.length}</strong></div></div>
    <svg class="equity" role="img" aria-label="Simulated cumulative results across 20 trades" viewBox="0 0 800 200" preserveAspectRatio="none">
      <defs><linearGradient id="wash" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#487fff" stop-opacity=".4"/><stop offset="1" stop-color="#487fff" stop-opacity="0"/></linearGradient></defs>
      <path d="M0 10H800M0 55H800M0 100H800M0 145H800M0 190H800" stroke="#252f3e" stroke-dasharray="4 5"/>
      <path d="${path} L800 200H0Z" fill="url(#wash)"/><path d="${path}" fill="none" stroke="#668eff" stroke-width="3" vector-effect="non-scaling-stroke"/></svg>
    <small>20 simulated trades · ${cash(risk())} initial risk each · Before fees</small>
    <div class="row flex"><strong>BTC · Long</strong><span class="dim">${venues.filter((v,i)=>state.enabled[i]).join(" + ")}</span><strong class="up">${fmt(rr(mark))}</strong></div>`;
  [...$("units").children].forEach((b,i)=>b.onclick=()=>{state.units=i?"USD":"R";journalChapter();$("units").children[i].focus()});
  const gap=rr(state.target)-rr(mark);
  panel("Review the exit.","The journal keeps your setup, fills and exit together. Compare the decision with the original plan.",
    `<div class="box padded"><strong class="flex blue">${icon("ai")}AI insight <small>Sample</small></strong>
    <blockquote>You closed at ${rText(rr(mark))}. Your last target was ${rText(rr(state.target))}. That gap is potential upside, not a missed profit. Check how often price reached target before stop after you exited.</blockquote></div>
    <details><summary>Review the trade</summary>${row("Initial target","+3R")}${row("Last stop",rText(rr(state.stop)))}${row("To last target",fmt(gap))}</details>
    <a class="outlined" target="_blank" rel="noopener noreferrer" href="https://edgeline-sizb.onrender.com/chart?s=BTC&tf=15m">${icon("candles")}Try the full chart</a>`,"Replay tour","Journal & AI");
  $("next").onclick=reset;
}

let noticeTimer;
function notify(s){
  clearTimeout(noticeTimer);
  $("notice").textContent=s;
  noticeTimer=setTimeout(()=>$("notice").textContent="",3000);
}
function toggleBig(on){
  document.body.classList.toggle("big",on);
  const el=$("expand");
  el.innerHTML=icon(on?"close":"expand");
  el.setAttribute("aria-label",el.title=on?"Restore chart":"Expand chart");
  $("panel").inert=$("chapters").inert=document.querySelector("header").inert=on;
  draw();
}
function tools(){
  [...$("frames").children].forEach((el,i)=>el.setAttribute("aria-pressed",state.tf===frames[i]));
  [...$("studies").children].forEach((el,i)=>{
    el.setAttribute("aria-pressed",state[studies[i][0]]);
    el.hidden=state.step>=3 && i!==1;
  });
  $("chartLink").href="https://edgeline-sizb.onrender.com/chart?s=BTC&tf="+state.tf;
  $("hint").textContent=state.step===4?"Drag SL or TP · Arrow keys adjust":state.step===2?"Crossing down · Telegram":state.step===1?"Orange marks the coach’s limit":state.vwap?"AVWAP · Swing low":state.fib?"Fib · .618 to .786":"BTC · Simulated";
  draw();
}
const limits={stop:[66700,68100],target:[68500,69400]};
function handles(){
  $("draggers").replaceChildren();
  if(state.step!==4)return;
  for(const [key,[min,max]] of Object.entries(limits)){
    const el=document.createElement("button");
    el.dataset.level=key;
    el.setAttribute("role","slider");
    el.setAttribute("aria-orientation","vertical");
    el.setAttribute("aria-label",key);
    el.setAttribute("aria-valuemin",min);
    el.setAttribute("aria-valuemax",max);
    el.className="handle "+(key==="stop"?"down":"up");
    const change=n=>{state[key]=Math.max(min,Math.min(max,n));syncManagement()};
    el.onpointerdown=e=>{dragging=key;el.setPointerCapture(e.pointerId);$("cursor").hidden=true};
    el.onpointermove=e=>{if(dragging===key)change(geom.inv(e.clientY-$("plot").getBoundingClientRect().top))};
    el.onlostpointercapture=()=>{dragging=null};
    el.onkeydown=e=>{
      if(!["ArrowUp","ArrowRight","ArrowDown","ArrowLeft","Home","End"].includes(e.key))return;
      e.preventDefault();e.stopPropagation();
      change(e.key==="Home"?min:e.key==="End"?max:state[key]+(e.shiftKey?100:25)*(["ArrowUp","ArrowRight"].includes(e.key)?1:-1));
    };
    $("draggers").append(el);
  }
}
function go(n,initial=false){
  if(n<0 || n>=chapters.length)return;
  const before=state.step;
  if(n>=4 && !validRisk()) { notify("Choose a venue and a valid risk to continue."); n=3; }
  if(n>=4 && !state.filled){state.filled=true;notify("Showing a sample fill at the limit.")}
  if(n===3 && before!==3){state.preview=false;state.filled=false;state.stop=startStop;state.target=68985}
  state.step=n;state.hover=null;dragging=null;
  $("cursor").hidden=true;
  $("canvas").hidden=n===5;
  $("stats").hidden=n!==5;
  const button=$("chapters").children[n];
  for(const el of $("chapters").children)el.removeAttribute("aria-current");
  button.setAttribute("aria-current","step");
  handles();
  [readChapter,callChapter,alertChapter,ticketChapter,manageChapter,journalChapter][n]();
  tools();
  if(!initial){
    $("panel").querySelector("h2").focus({preventScroll:true});
    $("chapters").scrollLeft=button.offsetLeft-$("chapters").offsetLeft-15;
    if($("chapters").getBoundingClientRect().top<0)$("chapters").scrollIntoView({block:"start"});
  }
}
function reset(){
  state=fresh();
  go(0);
  window.scrollTo(0,0);
}
document.querySelectorAll("[data-icon]").forEach(el=>el.insertAdjacentHTML("afterbegin",icon(el.dataset.icon)));
chapters.forEach(([i,title],n)=>{
  const el=document.createElement("button");
  el.innerHTML=icon(i)+title;
  el.onclick=()=>go(n);
  $("chapters").append(el);
});
frames.forEach(tf=>{
  const el=document.createElement("button");
  el.textContent=tf;
  el.title="Show "+tf+" candles";
  el.onclick=()=>{state.tf=tf;tools()};
  $("frames").append(el);
});
studies.forEach(([key,title,desc])=>{
  const el=document.createElement("button");
  el.innerHTML=icon(key)+title;
  el.title=desc;
  el.setAttribute("aria-label",title+" · "+desc);
  el.onclick=()=>{state[key]=!state[key];tools()};
  $("studies").append(el);
});
$("expand").onclick=()=>toggleBig(!document.body.classList.contains("big"));
$("restart").onclick=reset;
$("share").onclick=async()=>{
  const url=location.origin+location.pathname+(!$("modes").hidden && !$("walkthrough").hidden ? "?view=guide" : "");
  try {
    if(location.protocol==="file:")return notify("Share the hosted tour or send this HTML file.");
    await navigator.clipboard.writeText(url);
    notify("Tour link copied");
  } catch { window.prompt("Copy the tour link",url); }
};
$("plot").onpointermove=e=>{
  if(!geom || dragging || e.target.closest(".handle") || e.pointerType!=="mouse")return;
  const r=$("plot").getBoundingClientRect();
  const x=e.clientX-r.left,y=e.clientY-r.top;
  const b=geom.data[Math.floor(x/geom.dx)];
  const el=$("cursor");
  el.hidden=!b;
  if(!b)return;
  el.style.setProperty("--x",x+"px");el.style.setProperty("--y",y+"px");
  el.innerHTML=`<span style="left:${x>r.width/2?6:r.width-153}px;top:7px">${time(b.n)} UTC · ${state.tf}
O ${price(b.o)}  H ${price(b.h)}
C ${price(b.c)}  L ${price(b.l)}</span>`;
};
$("plot").onpointerleave=()=>$("cursor").hidden=true;
document.onkeydown=e=>{
  if($("walkthrough").hidden)return;
  if(e.key==="Escape")toggleBig(false);
  if(e.altKey||e.ctrlKey||e.metaKey||e.target.matches("input")||document.body.classList.contains("big"))return;
  if(e.key==="ArrowRight"||e.key==="ArrowLeft"){e.preventDefault();go(state.step+(e.key==="ArrowRight"?1:-1))}
};
go(0,true);
new ResizeObserver(draw).observe($("plot"));
