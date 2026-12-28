// The exported guide runs independently. Only the Edgeline /tour page
// requests the server's fixed public projection, without session cookies.
(() => {
  if (!/^\/tour\/?$/.test(location.pathname)) return;
  const guide = new URLSearchParams(location.search).get("view") === "guide";
  const direction = p => p.side === "long" ? 1 : -1;
  const color = r => r>0?"up":r<0?"down":"";
  const reasons = {stop:"Stop reached",target:"Target reached",coach:"Coach exit",time:"Time exit"};
  let examples=[], selected=0, step=0, timer=null, pinned=null, hovered=null;
  const current = () => examples[selected];

  function mode(replay) {
    pause();
    $("replays").hidden=!replay;
    $("walkthrough").hidden=replay;
    $("real").setAttribute("aria-pressed", replay);
    $("guided").setAttribute("aria-pressed", !replay);
    document.querySelector(".sim").textContent=replay?"Paper":"Simulation";
    $("restart").onclick=replay?()=>select(0):reset;
    if (replay) render();
    else draw();
  }
  function select(index) {
    pause();
    selected=index;
    pinned=hovered=null;
    const p=current(), c=p.chart;
    step=c?c.points.length-c.entryIndex:0;
    $("instrument").textContent=p.symbol+" · "+(p.side==="long"?"Long":"Short");
    $("story").textContent=p.inferred?"Inferred levels":"Coach’s levels";
    $("reading").textContent=(p.inferred?"Pilot inferred part of the setup.":"Pilot used levels supplied by the coach.")+
      (p.chase?" It filled at market after the coach entered.":"");
    $("playback").hidden=!c;
    $("archiveChart").toggleAttribute("hidden",!c);
    if (!c) {
      $("archiveChart").replaceChildren();
      $("archiveChart").removeAttribute("aria-label");
    }
    $("missing").hidden=!!c;
    $("seek").max=step;
    $("atEntry").replaceChildren();
    if (c?.reads.length) {
      $("atEntry").innerHTML='<div class="box"><div class="flex row"><strong>Market Read</strong><small>Before entry</small></div></div>';
      for(const [i,r] of c.reads.entries()) {
        const button=document.createElement("button");
        button.className="flex row";
        button.setAttribute("aria-pressed",false);
        button.title="Show EMA 13, 25 and 32 at entry";
        const label=r.score>=15?"Bullish":r.score<=-15?"Bearish":"Mixed";
        button.innerHTML=`<span>${r.minutes===60?"1h":r.minutes+"m"}</span><strong class="${Math.abs(r.score)>=15?color(r.score):""}">${label} · ${r.score}</strong>`;
        button.onpointerenter=e=>{if(e.pointerType==="mouse"){hovered=i;paint()}};
        button.onfocus=()=>{hovered=i;paint()};
        button.onpointerleave=button.onblur=()=>{hovered=null;paint()};
        button.onclick=()=>{
          pinned=pinned===i?null:i;
          hovered=null;
          $("atEntry").querySelectorAll("button").forEach((el,k)=>el.setAttribute("aria-pressed",k===pinned));
          paint();
        };
        $("atEntry").firstChild.append(button);
      }
      $("atEntry").insertAdjacentHTML("beforeend","<small>Hover or tap for the moving averages at entry.</small>");
    }
    [...$("examples").children].forEach((el,k)=>el.setAttribute("aria-pressed",k===selected));
    render();
  }

  function paint() {
    const p=current(), c=p?.chart;
    const w=$("screen").clientWidth,h=$("screen").clientHeight;
    if(!w || !h || !c || $("replays").hidden) return;
    const points=c.points, side=direction(p);
    const target=p.target, stop=-side;
    const finished=step===points.length-c.entryIndex;
    const ema=c.reads[hovered??pinned]?.levels;
    const bounds=[0,stop,target??0,p.exit??0,...points.flat(),...(ema??[])];
    const high=Math.max(...bounds),low=Math.min(...bounds);
    const right=w-66, dx=right/(points.length+3);
    const x=i=>Math.round((i+1)*dx)+.5;
    const y=n=>Math.round(28+(high-n)*(h-76)/(high-low))+.5;
    const tag=(x,y,text,fill="#9facbf",align="start")=>`<text x="${x}" y="${y}" fill="${fill}" text-anchor="${align}">${text}</text>`;
    const line=(x,y,u,v,color,dash="")=>`<path d="M${x} ${y}L${u} ${v}" stroke="${color}" stroke-dasharray="${dash}"/>`;
    const block=(x,y,w,h,fill)=>`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`;
    const ix=x(c.entryIndex);
    let s="";
    for(let i=1;i<7;i++)s+=line(right*i/7,0,right*i/7,h-25,"#1b2432");
    const levels=[{v:0,name:"Entry",color:"#ffba71"},{v:stop,name:"SL",color:"#ff878f"}];
    if(target!=null && target*side>0)levels.push({v:target,name:"TP",color:"#51dfb1"});
    for(let i=0;i<6;i++) {
      const price=low+i*(high-low)/5;
      if(levels.some(l=>Math.abs(y(l.v)-y(price))<22))continue;
      s+=line(0,y(price),right,y(price),"#21293a")+tag(w-6,y(price)+4,rText(side*price),"#8c9ab4","end");
    }
    for (const l of levels.slice(1)) {
      s+=block(ix,Math.min(y(l.v),y(0)),right-ix,Math.abs(y(l.v)-y(0)),l.color+"13");
    }
    s+=line(ix,12,ix,h-26,"#adbce481","4 5");
    points.slice(0,c.entryIndex+step).forEach(([o,b,a,close],i)=>{
      const col=close>=o?"#dde6f9":"#497bff", size=Math.max(1,dx*.68);
      s+=line(x(i),y(b),x(i),y(a),col)+block(x(i)-size/2,Math.min(y(o),y(close)),size,Math.max(1,Math.abs(y(close)-y(o))),col);
    });
    let edge=-20;
    for(const l of levels.sort((a,b)=>b.v-a.v)) {
      const yy=Math.max(edge+23,y(l.v));
      edge=yy;
      s+=line(0,y(l.v),right,y(l.v),l.color,"5 4")+line(right,y(l.v),right+5,yy,l.color)
        +block(3,yy-10,46,20,"#0e1420")+tag(8,yy+4,l.name,l.color)
        +tag(w-5,yy+4,rText(l.v*side),l.color,"end");
    }
    if(ema) {
      ema.forEach((v,i)=>{s+=line(4,y(v),ix,y(v),["#69e7cd","#a092ff","#77c5ff"][i],"2 2")});
      s+=tag(10,15,"EMA 13 / 25 / 32 at entry","#b1c8ff");
    }
    if(finished && p.exit!=null){
      s+=`<circle cx="${x(points.length-1)}" cy="${y(p.exit)}" r="5" stroke="#10141e" stroke-width="2" fill="#ffffff"><title>Last exit · ${rText(p.exit*side)} before costs</title></circle>`;
    }
    s+=tag(ix,h-10,"Fill","#ffba71","middle");
    if(finished && right-ix>70)s+=tag(right,h-10,"Exit","#dce6f9","end");
    $("archiveChart").innerHTML=s;
    $("archiveChart").setAttribute("aria-label",`${p.symbol} ${p.side} paper trade, ${step} candles after entry. Stop at minus 1R.`);
  }

  function render() {
    const p=current(), c=p.chart;
    const end=c?c.points.length-c.entryIndex:0;
    $("seek").value=step;
    $("seek").setAttribute("aria-valuetext",step+" of "+end+" bars");
    $("frame").textContent=c?`${c.minutes===5?"5m bars":"5m → "+c.minutes+"m at fill"} · ${step}/${end}`:"Recorded result";
    $("play").textContent=timer?"Pause":step===end?"Replay":"Play";
    $("finish").disabled=step===end;
    $("result").innerHTML=step===end?
      `<div class="row flex"><strong>${reasons[p.reason]}</strong><b class="${color(p.net)}">${rText(p.net)}</b></div>
        <small>Pilot net result after costs. ${c?"The lines show entry, initial stop and last recorded target when available.":""}</small>`:
      `<div class="row flex"><strong>${step?"From entry":"At entry"}</strong><b>${rText(step?c.points[c.entryIndex+step-1][3]*direction(p):0)}</b></div><small>Price movement before costs. The last bar can include price action after the exit.</small>`;
    paint();
  }
  function pause(){
    clearInterval(timer);
    timer=null;
  }
  function play(){
    if(timer){pause();render();return}
    const end=Number($("seek").max);
    if(step===end)step=0;
    timer=setInterval(()=>{
      step++;
      if(step>=end)pause();
      render();
    },Math.max(140,Math.min(800,6000/end)));
    render();
  }
  function start(rows){
    examples=rows;
    $("modes").hidden=false;
    document.querySelector(".tag").hidden=true;
    const net=Math.round(rows.reduce((sum,p)=>sum+p.net,0)*100)/100,wins=rows.filter(p=>p.net>0).length;
    $("sample").innerHTML=`<strong>Recent paper trades</strong><small>${wins} of ${rows.length} profitable</small><span class="grow"></span><strong class="${color(net)}">${rText(net)} total</strong>`;
    rows.forEach((p,i)=>{
      const b=document.createElement("button");
      const title=document.createElement("span");
      title.textContent=p.symbol+" · "+p.side;
      b.append(title);
      b.insertAdjacentHTML("beforeend",`<b class="${color(p.net)}">${rText(p.net)}</b>`);
      b.onclick=()=>{select(i);if($("replays").getBoundingClientRect().top<0)$("history").scrollIntoView()};
      $("examples").append(b);
    });
    $("play").onclick=play;
    $("seek").oninput=e=>{pause();step=Number(e.target.value);render()};
    $("finish").onclick=()=>{pause();step=Number($("seek").max);render()};
    $("real").onclick=()=>mode(true);
    $("guided").onclick=$("try").onclick=()=>{mode(false);window.scrollTo(0,0)};
    const chart=rows.findIndex(p=>p.chart);
    select(Math.max(0,chart));
    mode(!guide && !interacted);
    new ResizeObserver(paint).observe($("screen"));
    document.addEventListener("visibilitychange",()=>{
      if(document.hidden && timer){pause();render()}
    });
  }

  let interacted=false;
  const stay=()=>{interacted=true};
  addEventListener("pointerdown",stay,{once:true});
  addEventListener("keydown",stay,{once:true});
  fetch("/tour/replays.json",{credentials:"omit",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(6000)})
    .then(r=>r.ok?r.json():null)
    .then(data=>{
      if(Array.isArray(data?.examples) && data.examples.length)start(data.examples);
    }).catch(()=>{}); // No history, or demo disabled: leave the clearly labelled sample intact.
})();
