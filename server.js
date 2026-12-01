const express = require('express');
const fs = require('fs');

const KEY = process.env.KEY || 'change-moi';        // mot de passe des boutons
const GAME_KEY = process.env.GAME_KEY || '';      // clé réservée au script Roblox (différente de KEY)
const RECIPIENTS = ['sn3ax_00', 'M_Theo1'];        // seuls destinataires acceptés depuis le jeu
const SEC_PER_ROBUX = 0.6;                         // 10 robux = 6 s
const FILE = process.env.STATE_FILE || 'state.json';
const START_SECONDS = 3600;                        // durée de départ : 1h
const DEFAULT_GOALS = [100, 1000, 5000, 10000, 20000].map(a => ({ amount: a, label: '' }));

let state = { running: false, remaining: START_SECONDS * 1000, endTime: 0, total: 0, log: [], goals: DEFAULT_GOALS };
try { Object.assign(state, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (e) {}
if (!Array.isArray(state.goals)) state.goals = DEFAULT_GOALS;

// "100, 1k, 5k=Défi, 10k" -> [{amount:100,label:''}, ...]
const parseAmount = s => {
  s = String(s).trim().toLowerCase().replace(/\s/g, '');
  const m = s.match(/^(\d+(?:\.\d+)?)(k|m)?$/);
  if (!m) return NaN;
  return Math.round(parseFloat(m[1]) * (m[2] === 'k' ? 1000 : m[2] === 'm' ? 1000000 : 1));
};
const parseGoals = str => String(str || '').split(',').map(part => {
  const i = part.indexOf('=');
  return { amount: parseAmount(i < 0 ? part : part.slice(0, i)), label: i < 0 ? '' : part.slice(i + 1).trim().slice(0, 40) };
}).filter(g => g.amount > 0).sort((a, b) => a.amount - b.amount).slice(0, 30);

const save = () => fs.writeFile(FILE, JSON.stringify(state), () => {});
const left = () => state.running ? Math.max(0, state.endTime - Date.now()) : state.remaining;
const snap = () => ({
  running: state.running,
  remaining: left(),
  total: state.total,
  goals: state.goals,
  last: state.log.length ? state.log[state.log.length - 1] : null,
  n: state.log.length,
});

let clients = [];
const broadcast = () => {
  const d = 'data: ' + JSON.stringify(snap()) + '\n\n';
  clients.forEach(c => c.write(d));
};
setInterval(broadcast, 5000); // resynchro régulière

const shift = ms => {
  if (state.running) state.endTime = Math.max(Date.now(), state.endTime + ms);
  else state.remaining = Math.max(0, state.remaining + ms);
};

// Ajoute un don : temps + total + historique. Renvoie un code HTTP.
function addDonation({ who, donor, robux, uid }) {
  const r = Number(robux);
  if (!Number.isFinite(r) || r === 0) return 400;
  const id = uid ? String(uid).slice(0, 60) : undefined;
  if (id && state.log.some(e => e.uid === id)) return 200; // déjà compté (anti-doublon)
  const sec = Math.round(r * SEC_PER_ROBUX * 10) / 10;
  shift(Math.round(sec * 1000));
  state.total += r;
  state.log.push({
    t: Date.now(),
    who: String(who || '?').slice(0, 20),
    donor: donor ? String(donor).slice(0, 20) : undefined,
    robux: r, sec, uid: id,
  });
  state.log = state.log.slice(-5000);
  return 200;
}

const app = express();
app.use(express.json());

app.get('/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  clients.push(res);
  res.write('data: ' + JSON.stringify(snap()) + '\n\n');
  req.on('close', () => { clients = clients.filter(c => c !== res); });
});

app.get('/log', (req, res) => {
  if (req.query.key !== KEY) return res.sendStatus(403);
  res.json({ log: state.log.slice().reverse() });
});

app.post('/api/donation', (req, res) => {
  const { key, to, from, robux, uid } = req.body || {};
  if (!GAME_KEY || key !== GAME_KEY) return res.sendStatus(403);
  const dest = RECIPIENTS.find(n => n.toLowerCase() === String(to || '').toLowerCase());
  const r = Number(robux);
  if (!dest || !(r > 0) || !uid) return res.sendStatus(400);
  const code = addDonation({ who: dest, donor: from, robux: r, uid });
  if (code === 200) { save(); broadcast(); }
  res.sendStatus(code);
});

app.post('/api/:action', (req, res) => {
  const { key, who, robux, seconds, goals, uid } = req.body || {};
  if (key !== KEY) return res.sendStatus(403);

  switch (req.params.action) {
    case 'add': {
      const code = addDonation({ who, robux, uid });
      if (code !== 200) return res.sendStatus(code);
      break;
    }
    case 'undo': {
      const e = state.log.pop();
      if (e) { shift(-Math.round(e.sec * 1000)); state.total -= e.robux; }
      break;
    }
    case 'start':
      if (!state.running) { state.running = true; state.endTime = Date.now() + state.remaining; }
      break;
    case 'pause': {
      const r = left();
      state.running = false; state.remaining = r; state.endTime = 0;
      break;
    }
    case 'reset':
      state = { running: false, remaining: Number(seconds || START_SECONDS) * 1000, endTime: 0, total: 0, log: [], goals: state.goals };
      break;
    case 'goals': {
      const g = parseGoals(goals);
      if (!g.length) return res.sendStatus(400);
      state.goals = g;
      break;
    }
    default:
      return res.sendStatus(404);
  }
  save();
  broadcast();
  res.sendStatus(200);
});

// ---------- Page TIMER (+ goal en dessous) pour OBS ----------
app.get('/timer', (req, res) => res.send(`<!doctype html><meta charset="utf-8">
<body style="margin:0;background:transparent;overflow:hidden">
<div id="w">
  <div id="t">00:00:00</div>
  <div id="gt"><span id="name">...</span><span id="num"></span></div>
  <div id="bar"><div id="fill"></div></div>
  <div id="p"></div>
</div>
<style>
#w{width:700px;padding:6px;font-family:Arial,sans-serif;color:#fff;text-align:center}
#t{font:bold 100px Arial,sans-serif;color:#fff;text-shadow:0 0 8px #000,0 0 8px #000}
#gt{display:flex;justify-content:space-between;font-weight:bold;font-size:26px;margin:4px 4px 6px;text-shadow:0 0 6px #000,0 0 6px #000}
#bar{height:30px;background:rgba(0,0,0,.6);border:3px solid #fff;border-radius:18px;overflow:hidden}
#fill{height:100%;width:0;background:linear-gradient(90deg,#22c55e,#4ade80);transition:width .8s ease}
#p{font:bold 36px Arial,sans-serif;color:#4ade80;text-shadow:0 0 6px #000,0 0 6px #000;height:48px;line-height:48px;margin-top:6px;white-space:nowrap;overflow:hidden;opacity:0;transition:opacity .4s}
#p.on{opacity:1}
#p.gold{color:#facc15;font-size:30px}
</style>
<script>
let st={running:false,remaining:0,total:0,goals:[],at:performance.now()},seen=0,first=true,hide,prevCount=null;
const $=id=>document.getElementById(id);
const pad=n=>String(n).padStart(2,'0');
const fmt=ms=>{const s=Math.floor(ms/1000);return pad(Math.floor(s/3600))+':'+pad(Math.floor(s%3600/60))+':'+pad(s%60)};
const nf=n=>Number(n).toLocaleString('fr-FR');
function pop(txt,gold,ms){const el=$('p');el.textContent=txt;el.className='on'+(gold?' gold':'');clearTimeout(hide);hide=setTimeout(()=>{el.className=''},ms||3000)}
function renderGoal(){
  const g=st.goals,t=st.total,next=g.find(x=>x.amount>t);
  if(next){
    $('name').textContent='Goal : '+nf(next.amount)+' R$'+(next.label?' - '+next.label:'');
    $('num').textContent=nf(t)+' / '+nf(next.amount);
    $('fill').style.width=Math.min(100,Math.max(0,t/next.amount*100))+'%';
  } else {
    $('name').textContent=g.length?'Tous les goals atteints ! 🎉':'Aucun goal';
    $('num').textContent=nf(t)+' R$';
    $('fill').style.width='100%';
  }
}
new EventSource('/events').onmessage=e=>{
  const d=JSON.parse(e.data);
  st=Object.assign(d,{at:performance.now()});
  const reached=d.goals.filter(x=>d.total>=x.amount);
  const lt=d.last?d.last.t:0;
  if(prevCount!==null&&reached.length>prevCount){
    const g=reached[reached.length-1];
    pop('🎉 GOAL '+nf(g.amount)+' R$ ATTEINT ! 🎉'+(g.label?' '+g.label:''),true,7000);
    seen=lt;
  } else if(first){seen=lt}
  else if(lt>seen){seen=lt;pop('+'+d.last.sec+'s  '+(d.last.donor?d.last.donor+' ➜ ':'')+d.last.who)}
  first=false;prevCount=reached.length;
  renderGoal();
};
setInterval(()=>{
  const r=st.running?Math.max(0,st.remaining-(performance.now()-st.at)):st.remaining;
  $('t').textContent=fmt(r);
},100);
</script></body>`));

// ---------- Page GOALS pour OBS ----------
app.get('/goal', (req, res) => res.send(`<!doctype html><meta charset="utf-8">
<body style="margin:0;background:transparent;overflow:hidden">
<div id="w">
  <div id="top"><span id="name">...</span><span id="num"></span></div>
  <div id="bar"><div id="fill"></div></div>
  <div id="list"></div>
</div>
<div id="ban"></div>
<style>
#w{width:860px;padding:10px;font-family:Arial,sans-serif;color:#fff;text-shadow:0 0 6px #000,0 0 6px #000}
#top{display:flex;justify-content:space-between;font-weight:bold;font-size:34px;margin-bottom:8px}
#bar{height:42px;background:rgba(0,0,0,.6);border:3px solid #fff;border-radius:24px;overflow:hidden}
#fill{height:100%;width:0;background:linear-gradient(90deg,#22c55e,#4ade80);transition:width .8s ease}
#list{margin-top:10px;display:flex;flex-wrap:wrap;gap:8px}
.g{font-weight:bold;font-size:22px;padding:2px 12px;border-radius:14px;background:rgba(0,0,0,.55);opacity:.7}
.g.ok{background:#16a34a;opacity:1}
#ban{position:fixed;left:0;right:0;top:40%;text-align:center;font:bold 64px Arial,sans-serif;color:#facc15;
  text-shadow:0 0 10px #000,0 0 10px #000;opacity:0;transform:scale(.6);transition:all .5s}
#ban.on{opacity:1;transform:scale(1)}
</style>
<script>
let st={total:0,goals:[]},prevCount=null,hideT;
const nf=n=>Number(n).toLocaleString('fr-FR');
const $=id=>document.getElementById(id);
function render(){
  const g=st.goals,t=st.total,next=g.find(x=>x.amount>t);
  if(next){
    $('name').textContent='Prochain goal : '+nf(next.amount)+' R$'+(next.label?' - '+next.label:'');
    $('num').textContent=nf(t)+' / '+nf(next.amount);
    $('fill').style.width=Math.min(100,Math.max(0,t/next.amount*100))+'%';
  } else {
    $('name').textContent=g.length?'Tous les goals sont atteints ! 🎉':'Aucun goal';
    $('num').textContent=nf(t)+' R$';
    $('fill').style.width='100%';
  }
  $('list').innerHTML=g.map(x=>'<span class="g'+(t>=x.amount?' ok':'')+'">'+(t>=x.amount?'✓ ':'')+nf(x.amount)+'</span>').join('');
}
function celebrate(g){
  const b=$('ban');
  b.textContent='🎉 GOAL '+nf(g.amount)+' R$ ATTEINT ! 🎉'+(g.label?'  '+g.label:'');
  b.classList.add('on');clearTimeout(hideT);hideT=setTimeout(()=>b.classList.remove('on'),7000);
}
new EventSource('/events').onmessage=e=>{
  st=JSON.parse(e.data);
  const reached=st.goals.filter(x=>st.total>=x.amount);
  if(prevCount!==null&&reached.length>prevCount)celebrate(reached[reached.length-1]);
  prevCount=reached.length;
  render();
};
</script></body>`));

// ---------- Page de contrôle (une pour chacun de vous) ----------
app.get('/admin', (req, res) => res.send(`<!doctype html><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<body style="font:18px Arial,sans-serif;max-width:480px;margin:auto;padding:16px">
<h2 id="tm">--:--:--</h2><p id="tot"></p>
<p>Clé <input id="k" type="password" size="12"> Pseudo <input id="w" value="moi" size="8"></p>
<p id="btns"></p>
<p><input id="c" type="number" placeholder="montant" style="width:100px"> <button onclick="a(+c.value)">Ajouter</button></p>
<p><button onclick="p('start')">▶ Start</button> <button onclick="p('pause')">⏸ Pause</button>
<button onclick="p('undo')">↩ Annuler le dernier</button></p>
<p><button onclick="if(confirm('Tout remettre à zéro ?'))p('reset',{seconds:+s.value*60})">⟲ Reset</button>
à <input id="s" type="number" value="60" style="width:60px"> min</p>
<hr>
<p><b>Goals</b> (ex : 100, 1k, 5k=Défi, 10k)<br>
<input id="gl" style="width:100%;box-sizing:border-box">
<button onclick="p('goals',{goals:gl.value})" style="margin-top:6px">Enregistrer les goals</button></p>
<hr>
<style>td,th{padding:3px 6px;border-bottom:1px solid #ddd;font-size:16px}</style>
<h3>Récap des dons (<span id="cnt">0</span>)</h3>
<div id="sum" style="margin-bottom:8px"></div>
<div style="max-height:420px;overflow:auto"><table id="l" style="width:100%;border-collapse:collapse"></table></div>
<script>
try{k.value=localStorage.k||'';w.value=localStorage.w||'moi'}catch(e){}
const p=(x,b)=>{
  try{localStorage.k=k.value;localStorage.w=w.value}catch(e){}
  return fetch('/api/'+x,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(Object.assign({key:k.value,who:w.value},b||{}))
  }).then(r=>{if(r.status==403)alert('Mauvaise clé');if(r.status==400)alert('Valeur invalide')});
};
const a=r=>{if(r)p('add',{robux:r})};
[10,50,100,500].forEach(n=>{btns.innerHTML+='<button onclick="a('+n+')" style="font-size:22px;margin:4px">+'+n+'</button>'});
const pad=n=>String(n).padStart(2,'0');
const fmt=ms=>{const s=Math.floor(ms/1000);return pad(Math.floor(s/3600))+':'+pad(Math.floor(s%3600/60))+':'+pad(s%60)};
const esc=x=>String(x).replace(/</g,'&lt;');
let st={running:false,remaining:0,at:performance.now()},nlog=-1;
const hh=t=>new Date(t).toLocaleTimeString('fr-FR');
function loadLog(){
  fetch('/log?key='+encodeURIComponent(k.value)).then(r=>r.ok?r.json():null).then(d=>{
    if(!d)return;
    const by={};d.log.forEach(x=>{by[x.who]=(by[x.who]||0)+x.robux});
    sum.innerHTML=Object.keys(by).map(n=>'<b>'+esc(n)+'</b> : '+by[n]+' R$').join(' &nbsp;|&nbsp; ');
    l.innerHTML='<tr style="text-align:left"><th>Heure</th><th>Pour</th><th>De</th><th>Robux</th><th>Temps</th></tr>'+d.log.map(x=>'<tr><td>'+hh(x.t)+'</td><td>'+esc(x.who)+'</td><td>'+esc(x.donor||'')+'</td><td>+'+x.robux+'</td><td>'+x.sec+'s</td></tr>').join('');
    cnt.textContent=d.log.length;
  });
}
k.onchange=loadLog;
new EventSource('/events').onmessage=e=>{
  st=Object.assign(JSON.parse(e.data),{at:performance.now()});
  const next=st.goals.find(x=>x.amount>st.total);
  tot.textContent='Total : '+st.total+' R$ — '+(st.running?'en cours':'en pause')+(next?' — prochain goal : '+next.amount:' — tous les goals atteints');
  if(st.n!==nlog){nlog=st.n;loadLog()}
  if(!gl.dataset.f){gl.value=st.goals.map(g=>g.amount+(g.label?'='+g.label:'')).join(', ');gl.dataset.f=1}
};
setInterval(()=>{tm.textContent=fmt(st.running?Math.max(0,st.remaining-(performance.now()-st.at)):st.remaining)},200);
</script></body>`));

app.listen(process.env.PORT || 3000, () => console.log('Serveur prêt sur le port ' + (process.env.PORT || 3000)));
