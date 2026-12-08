/* ===========================
   ARCADE GALAXY - main app
   =========================== */
(() => {
  'use strict';

  // ---------- tiny signal-like helpers ----------
  function signal(initial) {
    let value = initial;
    const subs = new Set();
    const fn = function (next) {
      if (arguments.length === 0) return value;
      value = next;
      subs.forEach(s => s(value));
      return value;
    };
    fn.subscribe = (cb) => { subs.add(cb); return () => subs.delete(cb); };
    fn.peek = () => value;
    return fn;
  }
  function computed(calc) {
    const s = signal(calc());
    s.recalc = () => s(calc());
    return s;
  }
  function effect(fn) { fn(); } // simple: we call render() manually on changes

  function roundRect(ctx,x,y,w,h,r){
    r = Math.min(r, w/2, h/2);
    ctx.beginPath();
    ctx.moveTo(x+r,y);
    ctx.arcTo(x+w,y,x+w,y+h,r);
    ctx.arcTo(x+w,y+h,x,y+h,r);
    ctx.arcTo(x,y+h,x,y,r);
    ctx.arcTo(x,y,x+w,y,r);
    ctx.closePath();
  }
  function shade(hex, percent) {
    // hex like #rrggbb
    const f = hex.trim();
    if (!/^#([0-9a-fA-F]{6})$/.test(f)) return f;
    const n = parseInt(f.slice(1),16);
    let r=(n>>16)&255, g=(n>>8)&255, b=n&255;
    const t = percent < 0 ? 0 : 255;
    const p = Math.abs(percent)/100;
    r = Math.round((t-r)*p + r);
    g = Math.round((t-g)*p + g);
    b = Math.round((t-b)*p + b);
    return '#' + [r,g,b].map(v=>v.toString(16).padStart(2,'0')).join('');
  }

  function avatarClass(id){
    const map = {A1:'av-a1',A2:'av-a2',A3:'av-a3',A4:'av-a4',A5:'av-a5',A6:'av-a6'};
    return map[id] || 'av-a1';
  }
  function avatarColors(id){
    const map = {
      A1:['#8fd3ff','#3a6bff'],
      A2:['#ffd0e8','#ff6fb1'],
      A3:['#d2ffd8','#3ecf8e'],
      A4:['#d6ffb8','#62c84a'],
      A5:['#ffe0a8','#ff9a3c'],
      A6:['#fff1a8','#ffd166'],
    };
    return map[id] || map.A1;
  }

  // ---------- sound ----------
  const SFX = (() => {
    let ctx = null;
    function ensure(){
      if(!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
      if(ctx.state === 'suspended') ctx.resume().catch(()=>{});
      return ctx;
    }
    function beep({freq=440, freq2=null, dur=0.12, type='sine', vol=0.08, attack=0.01, release=0.08, sweep=0}){
      try{
        const c=ensure(); const t=c.currentTime;
        const o=c.createOscillator(); const g=c.createGain();
        o.type=type; o.frequency.setValueAtTime(freq,t);
        if(freq2) o.frequency.exponentialRampToValueAtTime(Math.max(40,freq2), t+dur);
        if(sweep) o.frequency.linearRampToValueAtTime(Math.max(40,freq+sweep), t+dur);
        g.gain.setValueAtTime(0.0001,t);
        g.gain.exponentialRampToValueAtTime(vol,t+attack);
        g.gain.exponentialRampToValueAtTime(0.0001,t+dur);
        o.connect(g).connect(c.destination); o.start(t); o.stop(t+dur+0.02);
      }catch(e){}
    }
    function noise({dur=0.2, vol=0.08, high=1200, low=200}){
      try{
        const c=ensure(); const t=c.currentTime;
        const len = Math.floor(c.sampleRate*dur);
        const buf = c.createBuffer(1,len,c.sampleRate); const data=buf.getChannelData(0);
        for(let i=0;i<len;i++) data[i]=Math.random()*2-1;
        const src=c.createBufferSource(); src.buffer=buf;
        const g=c.createGain(); const bp=c.createBiquadFilter(); bp.type='bandpass'; bp.frequency.value=(high+low)/2;
        g.gain.setValueAtTime(vol,t); g.gain.exponentialRampToValueAtTime(0.0001,t+dur);
        src.connect(bp).connect(g).connect(c.destination); src.start(t); src.stop(t+dur+0.02);
      }catch(e){}
    }
    return {
      unlock(){ ensure(); },
      click(){ beep({freq:700,freq2:900,dur:0.06,type:'triangle',vol:0.05}); },
      hit(){ noise({dur:0.12,vol:0.12,high:900,low:120}); beep({freq:120,freq2:60,dur:0.12,type:'sawtooth',vol:0.06}); },
      shoot(){ beep({freq:520,freq2:1200,dur:0.16,type:'sawtooth',vol:0.05}); },
      special(){ beep({freq:220,freq2:980,dur:0.25,type:'sawtooth',vol:0.07}); noise({dur:0.18,vol:0.06,high:1800,low:300}); },
      super(){ beep({freq:120,freq2:40,dur:0.5,type:'sawtooth',vol:0.09}); beep({freq:480,freq2:1200,dur:0.35,type:'triangle',vol:0.06}); noise({dur:0.4,vol:0.1,high:2200,low:200}); },
      jump(){ beep({freq:280,freq2:620,dur:0.12,type:'square',vol:0.03}); },
      win(){ [523,659,784,1047].forEach((f,i)=>setTimeout(()=>beep({freq:f,dur:0.18,type:'triangle',vol:0.06}), i*120)); },
      lose(){ [300,220,160].forEach((f,i)=>setTimeout(()=>beep({freq:f,dur:0.2,type:'sawtooth',vol:0.05}), i*140)); },
      power(){ beep({freq:900,freq2:1400,dur:0.08,type:'sine',vol:0.05}); }
    };
  })();

  // ---------- storage ----------
  const DB_KEY = 'arcadeGalaxyDB_v1';
  function loadDB() {
    try { return JSON.parse(localStorage.getItem(DB_KEY)) || { users: {} }; }
    catch { return { users: {} }; }
  }
  function saveDB(db) { localStorage.setItem(DB_KEY, JSON.stringify(db)); }
  function todayKey() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
  }
  function uid() { return Math.random().toString(36).slice(2,10); }

  // ---------- global state ----------
  const db = loadDB();
  const S = {
    user: signal(null),        // {name, isGuest}
    xp: signal(0),
    level: signal(1),
    streak: signal(0),
    keys: signal(0),
    totalGames: signal(0),
    wins: signal(0),
    avatar: signal('A1'),
    achievements: signal({}),
    theme: signal(localStorage.getItem('ag_theme') || 'dark'),
    lastDay: signal(null),
    dailyPlayed: signal(false),
  };
  S.level = computed(() => Math.floor(S.xp() / 100) + 1);

  // ---------- DOM refs ----------
  const $ = (id) => document.getElementById(id);
  const q = (sel, el=document) => el.querySelector(sel);
  const qa = (sel, el=document) => [...el.querySelectorAll(sel)];

  const screens = {
    auth: $('auth-screen'),
    hub: $('hub-screen'),
    game: $('game-screen'),
  };

  function showScreen(name) {
    Object.values(screens).forEach(s => s.classList.remove('active'));
    screens[name].classList.add('active');
    window.scrollTo({top:0, behavior:'smooth'});
  }

  // ---------- toast ----------
  function toast(msg, type='') {
    const t = document.createElement('div');
    t.className = 'toast ' + type;
    t.textContent = msg;
    $('toast-wrap').appendChild(t);
    setTimeout(() => t.remove(), 3000);
  }

  // ---------- starfield ----------
  function buildStars() {
    const wrap = $('starfield');
    wrap.innerHTML = '';
    const n = 90;
    for (let i=0;i<n;i++){
      const s = document.createElement('span');
      s.className='star';
      const size = Math.random()*2.5 + 0.5;
      s.style.width = size+'px';
      s.style.height = size+'px';
      s.style.left = Math.random()*100+'%';
      s.style.top = Math.random()*100+'%';
      s.style.animationDuration = (2 + Math.random()*4)+'s';
      s.style.animationDelay = (Math.random()*4)+'s';
      wrap.appendChild(s);
    }
  }

  // ---------- theme ----------
  function applyTheme() {
    document.body.classList.toggle('light', S.theme() === 'light');
    $('theme-icon').className = 'ico ' + (S.theme() === 'light' ? 'ico-moon' : 'ico-sun');
    localStorage.setItem('ag_theme', S.theme());
  }
  $('theme-toggle').addEventListener('click', () => {
    S.theme(S.theme() === 'light' ? 'dark' : 'light');
    applyTheme();
  });

  // ---------- auth ----------
  let authMode = 'login';
  function setAuthMode(mode) {
    authMode = mode;
    $('tab-login').classList.toggle('active', mode==='login');
    $('tab-register').classList.toggle('active', mode==='register');
    $('auth-submit').textContent = mode==='login' ? 'Iniciar sesion' : 'Crear cuenta';
    $('field-email').style.display = mode==='register' ? 'flex' : 'none';
    $('auth-email').required = mode==='register';
    $('field-pass2').style.display = mode==='register' ? 'flex' : 'none';
    $('auth-pass2').required = mode==='register';
    $('label-user').textContent = mode==='login' ? 'Usuario o correo' : 'Nombre de usuario';
    $('auth-user').placeholder = mode==='login' ? 'Ej: NovaPlayer o correo' : 'Ej: NovaPlayer';
    $('auth-hint').textContent = mode==='login'
      ? 'Inicia sesion con tu usuario (o correo) y contrasena.'
      : 'Registro: completa usuario, correo y contrasena para crear tu cuenta.';
    $('auth-msg').textContent = '';
    $('auth-msg').className = 'form-msg';
  }
  $('tab-login').addEventListener('click', () => setAuthMode('login'));
  $('tab-register').addEventListener('click', () => setAuthMode('register'));

  function hashPass(p){
    let h=0; for(let i=0;i<p.length;i++){h=((h<<5)-h)+p.charCodeAt(i); h|=0;} return 'h'+h;
  }
  function normalizeEmail(email){ return String(email||'').trim().toLowerCase(); }
  function isValidEmail(email){ return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email); }

  function loadUserState(name) {
    const u = db.users[name];
    if (!u) return;
    S.user({name, isGuest:false, email:u.email||''});
    S.xp(u.xp||0); S.streak(u.streak||0); S.keys(u.keys||0);
    S.totalGames(u.totalGames||0); S.wins(u.wins||0);
    S.avatar(u.avatar||'A1'); S.achievements(u.achievements||{});
    S.lastDay(u.lastDay||null);
    S.dailyPlayed(u.dailyPlayedDay === todayKey());
    const t = todayKey();
    if (u.lastDay) {
      const diff = dayDiff(u.lastDay, t);
      if (diff > 1) { S.streak(0); u.streak = 0; }
    }
    S.level.recalc();
  }

  function dayDiff(a,b){
    const da = new Date(a+'T00:00:00');
    const dbb = new Date(b+'T00:00:00');
    return Math.round((dbb-da)/(1000*60*60*24));
  }

  function persistUser() {
    const u = S.user(); if (!u || u.isGuest) return;
    const rec = db.users[u.name] || {};
    rec.xp = S.xp(); rec.streak = S.streak(); rec.keys = S.keys();
    rec.totalGames = S.totalGames(); rec.wins = S.wins();
    rec.avatar = S.avatar(); rec.achievements = S.achievements();
    rec.lastDay = S.lastDay(); rec.dailyPlayedDay = S.dailyPlayed() ? todayKey() : rec.dailyPlayedDay;
    db.users[u.name] = rec;
    saveDB(db);
  }

  function register(name, pass, email) {
    if (db.users[name]) return {ok:false, msg:'Ese usuario ya existe. Intenta iniciar sesion.'};
    const mail = normalizeEmail(email);
    if (!isValidEmail(mail)) return {ok:false, msg:'Escribe un correo valido.'};
    const existsEmail = Object.values(db.users).some(u => normalizeEmail(u.email) === mail);
    if (existsEmail) return {ok:false, msg:'Ese correo ya esta registrado.'};
    db.users[name] = { email: mail, pass: hashPass(pass), xp:0, streak:0, keys:0, totalGames:0, wins:0, avatar:'A1', achievements:{}, lastDay:null, dailyPlayedDay:null, created:todayKey() };
    saveDB(db);
    return {ok:true};
  }
  function login(nameOrEmail, pass) {
    const key = String(nameOrEmail||'').trim();
    const byName = db.users[key];
    let foundName = byName ? key : null;
    if (!foundName) {
      const mail = normalizeEmail(key);
      foundName = Object.keys(db.users).find(n => normalizeEmail(db.users[n].email) === mail) || null;
    }
    if (!foundName) return {ok:false, msg:'Usuario o correo no encontrado. Registrese primero.'};
    const u = db.users[foundName];
    if (u.pass !== hashPass(pass)) return {ok:false, msg:'Contrasena incorrecta.'};
    return {ok:true, name:foundName};
  }

  $('auth-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('auth-user').value.trim();
    const pass = $('auth-pass').value;
    const pass2 = $('auth-pass2').value;
    const email = $('auth-email').value;
    const msg = $('auth-msg');
    msg.className = 'form-msg';
    if (name.length < 3) { msg.textContent='El usuario/correo debe tener al menos 3 caracteres.'; return; }
    if (pass.length < 4) { msg.textContent='La contrasena debe tener al menos 4 caracteres.'; return; }
    let res;
    if (authMode === 'register') {
      if (!/^[a-zA-Z0-9_]+$/.test(name)) { msg.textContent='Usa solo letras, numeros o guion bajo (sin espacios).'; return; }
      if (!isValidEmail(email)) { msg.textContent='Escribe un correo valido.'; return; }
      if (pass !== pass2) { msg.textContent='Las contrasenas no coinciden.'; return; }
      res = register(name, pass, email);
      if (res.ok) res.name = name;
    } else {
      res = login(name, pass);
    }
    if (!res.ok) { msg.textContent = res.msg; return; }
    loadUserState(res.name || name);
    msg.textContent = authMode === 'register' ? 'Cuenta creada correctamente. Entrando a tu planeta...' : 'Inicio de sesion correcto. Entrando a tu planeta...';
    msg.className = 'form-msg ok';
    setTimeout(() => { enterHub(); }, 350);
  });

  $('guest-btn').addEventListener('click', () => {
    S.user({name:'Invitado', isGuest:true, email:''});
    S.xp(0); S.streak(0); S.keys(0); S.totalGames(0); S.wins(0);
    S.avatar('A1'); S.achievements({}); S.lastDay(null); S.dailyPlayed(false);
    S.level.recalc();
    enterHub();
  });

  $('logout-btn').addEventListener('click', () => {
    persistUser();
    S.user(null);
    showScreen('auth');
    $('auth-pass').value='';
    toast('Sesion cerrada. Vuelve pronto.');
  });
  // ---------- hub / planet ----------
  function enterHub() {
    renderHub();
    showScreen('hub');
    toast(`Bienvenido, ${S.user().name}`, 'good');
  }

  function planetStage(level) {
    if (level >= 8) return 5;
    if (level >= 5) return 4;
    if (level >= 3) return 3;
    if (level >= 2) return 2;
    return 1;
  }

  function renderPlanet() {
    const name = S.user() ? S.user().name : 'Piloto';
    $('planet-title').textContent = S.user().isGuest ? 'Planeta Invitado' : `Planeta de ${name}`;
    $('chip-name').textContent = name;
    $('chip-avatar').className = 'chip-avatar av-ico ' + avatarClass(S.avatar());
    $('chip-email').textContent = (S.user() && !S.user().isGuest && S.user().email) ? S.user().email : (S.user() && S.user().isGuest ? 'Modo invitado' : '');
    $('chip-guest').classList.toggle('hidden', !S.user().isGuest);

    const lvl = S.level();
    $('stat-level').textContent = lvl;
    $('stat-streak').textContent = S.streak() + ' dias';
    $('stat-xp').textContent = S.xp();
    $('stat-keys').textContent = S.keys();

    const inLevel = S.xp() % 100;
    $('xp-label').textContent = `${inLevel} / 100`;
    $('xp-fill').style.width = inLevel + '%';

    const pv = $('planet-visual');
    pv.className = 'planet-visual stage-' + planetStage(lvl);
    $('planet-visual').setAttribute('data-avatar', S.avatar());
    const [c1,c2] = avatarColors(S.avatar());
    const surface = pv.querySelector('.planet-surface');
    if (surface) {
      surface.style.background = `radial-gradient(circle at 30% 30%, ${c1}, ${c2} 55%, #1a1a3a 100%)`;
      surface.style.boxShadow = `inset -20px -20px 40px rgba(0,0,0,.45), 0 0 40px ${c2}88`;
    }
    const glow = document.querySelector('.planet-glow');
    if (glow) glow.style.background = `radial-gradient(circle, ${c2}88, transparent 70%)`;
    const ring = pv.querySelector('.planet-ring');
    if (ring) { ring.style.borderColor = c2 + 'cc'; ring.style.boxShadow = `0 0 12px ${c2}88`; }
    const face = pv.querySelector('.planet-face svg circle');
    if (face) { face.setAttribute('fill', c2); }

    // visual extras based on level
    const city = $('planet-city');
    city.innerHTML = '';
    const buildingCount = Math.min(lvl, 6);
    for(let i=0;i<buildingCount;i++){
      const b=document.createElement('span');
      b.className='city-b';
      b.style.height=(8+i*3)+'px';
      b.style.width=(6+i)+'px';
      city.appendChild(b);
    }
    $('orbiter-1').style.opacity = lvl >= 2 ? '1' : '0.25';
  }

  function renderAvatars() {
    const opts = qa('.avatar-opt');
    const lvl = S.level();
    opts.forEach(btn => {
      const av = btn.dataset.avatar;
      const unlock = btn.dataset.unlock;
      let locked = false;
      if (unlock) {
        const [kind, val] = unlock.split(':');
        if (kind === 'level') locked = lvl < Number(val);
        if (kind === 'wins') locked = S.wins() < Number(val);
      }
      btn.classList.toggle('locked', locked);
      btn.classList.toggle('selected', S.avatar() === av);
      btn.onclick = () => {
        if (locked) { toast('Desbloquea este avatar subiendo de nivel o ganando partidas.', 'warn'); return; }
        S.avatar(av);
        persistUser();
        renderHub();
        toast('Avatar actualizado.', 'good');
      };
    });
  }

  // ---------- achievements ----------
  const ACH = [
    {id:'first_win', name:'Primera victoria', icon:'', check: () => S.wins() >= 1},
    {id:'streak_3',  name:'Racha x3',        icon:'', check: () => S.streak() >= 3},
    {id:'games_5',   name:'5 partidas',      icon:'', check: () => S.totalGames() >= 5},
    {id:'kombat',    name:'Guerrero',        icon:'', check: () => !!S.achievements().kombat_played},
    {id:'level_5',   name:'Nivel 5',         icon:'', check: () => S.level() >= 5},
  ];

  function checkAchievements() {
    const owned = {...S.achievements()};
    let changed = false;
    ACH.forEach(a => {
      if (!owned[a.id] && a.check()) {
        owned[a.id] = true;
        changed = true;
        toast(`Logro desbloqueado: ${a.name}`, 'good');
      }
    });
    if (changed) { S.achievements(owned); persistUser(); renderBadges(); renderAvatars(); }
  }

  function renderBadges() {
    qa('.badge').forEach(el => {
      const id = el.dataset.ach;
      const unlocked = !!S.achievements()[id] || (ACH.find(a=>a.id===id)?.check());
      el.classList.toggle('unlocked', !!unlocked);
      el.classList.toggle('locked', !unlocked);
    });
  }

  // ---------- daily ----------
  const DAILY_GAMES = ['meteor','pulse','memory','trivia','snake','constellation'];
  function dailyGameId() {
    const t = todayKey();
    let hash = 0; for(let i=0;i<t.length;i++) hash = (hash*31 + t.charCodeAt(i))|0;
    return DAILY_GAMES[Math.abs(hash) % DAILY_GAMES.length];
  }
  function dailyName() {
    const g = GAMES.find(x=>x.id===dailyGameId());
    return g ? g.name : 'Mision especial';
  }

  // ---------- games catalog ----------
  const GAMES = [
    { id:'memory',        name:'Memoria Cosmica',  icon:'M', desc:'Encuentra los pares de planetas antes de que se acabe el tiempo.', xp:40, free:true,  tag:'CLÁSICO',    type:'memory' },
    { id:'snake',         name:'Snake Espacial',   icon:'S', desc:'Guía a la serpiente estelar, come energía y no choques.',         xp:45, free:true,  tag:'ARCADE',     type:'snake' },
    { id:'meteor',        name:'Lluvia de Meteoritos', icon:'L', desc:'Esquiva meteoritos con tu nave. Cada 30s sube la velocidad.',  xp:50, free:true,  tag:'ACCIÓN',     type:'meteor' },
    { id:'pulse',         name:'Pulso Estelar',    icon:'P', desc:'Toca en el momento exacto cuando la estrella pulsa. Haz combos.',  xp:50, free:true,  tag:'RITMO',      type:'pulse' },
    { id:'trivia',        name:'Trivia Galactica', icon:'T', desc:'Responde preguntas del universo y gana XP por cada acierto.',     xp:45, free:false, tag:'CONOCIMIENTO', type:'trivia', unlockKey:1 },
    { id:'constellation', name:'Constelaciones',   icon:'C', desc:'Memoriza el patrón de estrellas y reconéctalo.',                  xp:55, free:false, tag:'MEMORIA',    type:'constellation', unlockKey:1 },
    { id:'kombat',        name:'Infinity Kombat',  icon:'K', desc:'Juego estrella 1 vs 1. Elige tu heroe o villano y lucha.',        xp:70, free:false, tag:'ESTRELLA', type:'kombat',  unlockKey:2 },
  ];

  function isUnlocked(game) {
    const u = S.user();
    if (u && u.isGuest) return !!game.free;
    if (game.free) return true;
    // registered users: unlock by keys or by level progression
    const need = game.unlockKey || 0;
    return S.keys() >= need || S.level() >= (need + 1);
  }

  function renderDoors() {
    const grid = $('doors-grid');
    grid.innerHTML = '';
    const daily = dailyGameId();
    GAMES.forEach(g => {
      const unlocked = isUnlocked(g);
      const isDaily = g.id === daily;
      const door = document.createElement('div');
      door.className = 'door' + (unlocked ? '' : ' locked-door');
      door.dataset.gameId = g.id;
      door.innerHTML = `
        <div class="door-top">
          <div class="door-icon">${g.icon}</div>
          <span class="door-tag ${unlocked ? (isDaily?'daily':'') : 'lock'}">${unlocked ? (isDaily ? 'RETO DEL DIA' : g.tag) : 'BLOQUEADO'}</span>
        </div>
        <h3>${g.name}</h3>
        <p>${g.desc}</p>
        ${!unlocked ? `<p class="lock-msg">Necesitas ${g.unlockKey} llave(s) o subir de nivel. Gana partidas para conseguir llaves.</p>` : ''}
        <div class="door-footer">
          <span class="xp-reward">+${g.xp} XP ${isDaily ? ' (x2 hoy)' : ''}</span>
          <button class="play-btn" ${unlocked?'':'disabled'} data-play="${g.id}" type="button">${unlocked ? 'Jugar' : 'Cerrado'}</button>
        </div>`;
      grid.appendChild(door);
    });
  }

  document.addEventListener('pointerdown', ()=>SFX.unlock(), {once:true});
  document.addEventListener('keydown', ()=>SFX.unlock(), {once:true});
  // Delegated click handler (robust)
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-play]');
    if (btn) {
      e.preventDefault();
      const id = btn.getAttribute('data-play');
      const g = GAMES.find(x => x.id === id);
      if (g && isUnlocked(g)) launchGame(g);
      else if (g) toast('Este juego esta bloqueado. Gana llaves jugando.', 'warn');
      return;
    }
    const door = e.target.closest('.door[data-game-id]');
    if (door && !e.target.closest('button')) {
      const id = door.dataset.gameId;
      const g = GAMES.find(x => x.id === id);
      if (g && isUnlocked(g)) launchGame(g);
    }
  });

  function renderRanking() {
    const list = $('ranking-list');
    const users = Object.entries(db.users).map(([name,u]) => ({
      name, xp: u.xp||0, level: Math.floor((u.xp||0)/100)+1
    })).sort((a,b)=>b.xp - a.xp).slice(0,8);

    // include guest current? no, guests not in ranking
    list.innerHTML = '';
    if (users.length === 0) {
      list.innerHTML = '<div class="rank-empty">Aún no hay pilotos registrados. ¡Sé el primero!</div>';
      return;
    }
    users.forEach((u,i) => {
      const me = S.user() && !S.user().isGuest && S.user().name === u.name;
      const row = document.createElement('div');
      row.className = 'rank-row' + (me?' me':'');
      row.innerHTML = `<span class="rank-pos">#${i+1}</span><span class="rank-name">${escapeHtml(u.name)} ${me?'<span style="color:var(--accent2)">(tú)</span>':''}</span><span class="rank-lvl">Nv ${u.level}</span><span class="rank-xp">${u.xp} XP</span>`;
      list.appendChild(row);
    });
  }

  function escapeHtml(s){ return String(s).replace(/[&<>"']/g, m=>({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m])); }

  function renderHub() {
    S.level.recalc();
    renderPlanet();
    renderAvatars();
    renderBadges();
    renderDoors();
    renderRanking();
    $('daily-name').textContent = dailyName();
    checkAchievements();
  }
  // ---------- game session / rewards ----------
  let currentGame = null;
  let currentGameApi = null;
  let sessionScore = 0;
  let sessionXp = 0;
  let sessionFinished = false;

  function launchGame(game) {
    currentGame = game;
    sessionScore = 0; sessionXp = 0; sessionFinished = false;
    $('game-title').textContent = game.name;
    $('game-eyebrow').textContent = game.id === dailyGameId() ? 'RETO DEL DIA · XP x2' : 'MISIÓN';
    $('hud-score').textContent = '0';
    $('hud-xp').textContent = '0';
    $('game-container').innerHTML = '';
    showScreen('game');
    mountGame(game);
  }

  function addScore(points, xpGain=0) {
    sessionScore += points;
    sessionXp += xpGain;
    $('hud-score').textContent = sessionScore;
    $('hud-xp').textContent = sessionXp;
  }

  function finishGame(reason='') {
    if (sessionFinished) return;
    sessionFinished = true;
    const game = currentGame;
    const isDaily = game && game.id === dailyGameId();
    let gainedXp = sessionXp;
    // minimum participation xp if they played
    if (gainedXp === 0 && sessionScore > 0) gainedXp = 10;
    // completion bonus
    if (reason === 'win') gainedXp += Math.round(game.xp * 0.5);
    if (isDaily) gainedXp = Math.round(gainedXp * 2);

    // apply to user
    const prevLevel = S.level();
    S.xp(S.xp() + gainedXp);
    S.totalGames(S.totalGames() + 1);
    if (reason === 'win') S.wins(S.wins() + 1);

    // streak: first game of the day
    const t = todayKey();
    if (S.lastDay() !== t) {
      const diff = S.lastDay() ? dayDiff(S.lastDay(), t) : 999;
      if (diff === 1) { S.streak(S.streak() + 1); toast('Racha +1! Llevas ' + S.streak() + ' día(s).', 'good'); }
      else if (diff > 1) { S.streak(1); }
      S.lastDay(t);
    }
    S.dailyPlayed(S.dailyPlayed() || isDaily);

    // award a key every 2 wins total (simple rule) and also on level up
    S.level.recalc();
    const newLevel = S.level();
    const earnedKeysBefore = Math.floor(S.wins() / 2) + Math.max(0, newLevel - 1);
    // recompute keys as milestone-based to keep it deterministic
    const milestoneKeys = Math.floor(S.wins() / 2) + Math.floor(S.totalGames() / 4) + Math.max(0, newLevel - 1);
    if (milestoneKeys > S.keys()) {
      const diffK = milestoneKeys - S.keys();
      S.keys(milestoneKeys);
      toast(`Ganaste ${diffK} llave(s). Se abren nuevas puertas.`, 'good');
    }

    if (newLevel > prevLevel) {
      toast(`Subiste al nivel ${newLevel}. Tu planeta crece.`, 'good');
    }
    if (gainedXp > 0) toast(`+${gainedXp} XP ganados`, 'good');

    // mark kombat achievement
    if (game && game.id === 'kombat') {
      const a = {...S.achievements()}; a.kombat_played = true; S.achievements(a);
    }

    persistUser();
    renderHudXp(gainedXp);
    checkAchievements();
  }

  function renderHudXp(gained) {
    $('hud-xp').textContent = sessionXp + (gained !== sessionXp ? ` (+${gained})` : '');
  }

  $('back-hub').addEventListener('click', () => {
    if (currentGameApi && currentGameApi.destroy) currentGameApi.destroy();
    currentGameApi = null;
    // if they left mid-game, give partial xp
    if (!sessionFinished && (sessionScore > 0 || sessionXp > 0)) {
      finishGame('partial');
    }
    renderHub();
    showScreen('hub');
  });

  // ---------- game mounting ----------
  function mountGame(game) {
    const c = $('game-container');
    if (game.type === 'memory') currentGameApi = mountMemory(c);
    else if (game.type === 'snake') currentGameApi = mountSnake(c);
    else if (game.type === 'meteor') currentGameApi = mountMeteor(c);
    else if (game.type === 'pulse') currentGameApi = mountPulse(c);
    else if (game.type === 'trivia') currentGameApi = mountTrivia(c);
    else if (game.type === 'constellation') currentGameApi = mountConstellation(c);
    else if (game.type === 'kombat') currentGameApi = mountKombat(c);
    else c.innerHTML = '<p>Juego no disponible.</p>';
  }
  // ==========================
  // GAME: MEMORIA CÓSMICA
  // ==========================
  function mountMemory(container) {
    const icons = [
      '<svg viewBox="0 0 24 24" width="34" height="34"><circle cx="12" cy="12" r="7" fill="#7fd3ff"/><ellipse cx="12" cy="13" rx="11" ry="3.5" fill="none" stroke="#ffd27a" stroke-width="1.5"/></svg>',
      '<svg viewBox="0 0 24 24" width="34" height="34"><circle cx="12" cy="12" r="7" fill="#4aa3ff"/><path d="M7 10c2-3 6-3 8 0s0 6-3 7-6-1-5-7z" fill="#7ed957"/></svg>',
      '<svg viewBox="0 0 24 24" width="34" height="34"><circle cx="12" cy="12" r="7" fill="#d9d9d9"/><circle cx="9" cy="10" r="1.5" fill="#b0b0b0"/><circle cx="14" cy="14" r="2" fill="#bdbdbd"/></svg>',
      '<svg viewBox="0 0 24 24" width="34" height="34"><circle cx="12" cy="12" r="5" fill="#ffcc66"/><g stroke="#ffcc66" stroke-width="1.5"><line x1="12" y1="1" x2="12" y2="4"/><line x1="12" y1="20" x2="12" y2="23"/><line x1="1" y1="12" x2="4" y2="12"/><line x1="20" y1="12" x2="23" y2="12"/></g></svg>',
      '<svg viewBox="0 0 24 24" width="34" height="34"><path d="M12 2l3 7 7 3-7 3-3 7-3-7-7-3 7-3z" fill="#cfe8ff"/></svg>',
      '<svg viewBox="0 0 24 24" width="34" height="34"><path d="M12 3l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.8 6.2 20.9l1.1-6.5L2.6 9.8l6.5-.9z" fill="#ffd166"/></svg>',
      '<svg viewBox="0 0 24 24" width="34" height="34"><path d="M14 3c-4 1-7 5-8 9 3-1 6 0 8 2 2 2 3 5 2 8 4-1 7-5 8-9-3 1-6 0-8-2-2-2-3-5-2-8z" fill="#ff9f6b"/></svg>',
      '<svg viewBox="0 0 24 24" width="34" height="34"><ellipse cx="12" cy="11" rx="7" ry="4" fill="#9be7ff"/><circle cx="9" cy="11" r="1" fill="#123"/><circle cx="15" cy="11" r="1" fill="#123"/><path d="M5 11l-2 2m16-2 2 2M8 15l-1 3m9-3 1 3" stroke="#9be7ff" stroke-width="1.2"/></svg>'
    ];
    let deck = [];
    let first = null, second = null, lock = false, matches = 0, moves = 0, time = 60, timer = null, started=false, over=false;

    container.innerHTML = `
      <div class="game-inner">
        <div class="game-intro">
          <h3>Memoria Cosmica</h3>
          <p>Encuentra las 8 parejas de planetas y objetos espaciales. ¡Hazlo antes de que el tiempo se acabe!</p>
          <div class="game-controls"><button class="btn primary" id="mem-start">Comenzar</button></div>
        </div>
        <div class="game-stats-bar">
          <span>Tiempo: <b id="mem-time">60</b>s</span>
          <span>Movimientos: <b id="mem-moves">0</b></span>
          <span>Parejas: <b id="mem-pairs">0</b>/8</span>
        </div>
        <div class="memory-grid" id="mem-grid"></div>
        <p id="mem-msg" style="text-align:center;margin-top:16px;font-weight:700;min-height:24px"></p>
      </div>`;

    function build() {
      deck = [...icons, ...icons].sort(() => Math.random()-0.5).map((icon,i)=>({id:i,icon,matched:false}));
      const grid = $('mem-grid');
      grid.innerHTML = '';
      deck.forEach((card, idx) => {
        const el = document.createElement('div');
        el.className = 'mem-card';
        el.innerHTML = `<div class="mem-inner"><div class="mem-face mem-front"></div><div class="mem-face mem-back">${card.icon}</div></div>`;
        el.addEventListener('click', () => flip(idx, el));
        grid.appendChild(el);
      });
    }

    function flip(idx, el) {
      if (!started || over || lock) return;
      const card = deck[idx];
      if (card.matched || el.classList.contains('flipped')) return;
      el.classList.add('flipped');
      if (!first) { first = {idx, el}; return; }
      second = {idx, el}; moves++; $('mem-moves').textContent = moves; lock = true;
      if (deck[first.idx].icon === deck[second.idx].icon) {
        deck[first.idx].matched = deck[second.idx].matched = true;
        first.el.classList.add('matched'); second.el.classList.add('matched');
        matches++; $('mem-pairs').textContent = matches;
        addScore(10, 5);
        resetPick();
        if (matches === 8) win();
      } else {
        setTimeout(() => {
          first.el.classList.remove('flipped');
          second.el.classList.remove('flipped');
          resetPick();
        }, 700);
      }
    }
    function resetPick(){ first=null; second=null; lock=false; }

    function start() {
      if (started) return;
      started = true; over=false; matches=0; moves=0; time=60;
      $('mem-moves').textContent='0'; $('mem-pairs').textContent='0'; $('mem-msg').textContent='';
      build();
      clearInterval(timer);
      timer = setInterval(() => {
        time--; $('mem-time').textContent = time;
        if (time <= 0) lose();
      }, 1000);
    }
    function win() {
      over=true; clearInterval(timer);
      const bonus = time * 1;
      addScore(bonus, 10);
      $('mem-msg').textContent = `Completado. Bonus de tiempo: +${bonus} puntos.`;
      $('mem-msg').style.color = 'var(--good)';
      finishGame('win');
    }
    function lose() {
      over=true; clearInterval(timer);
      $('mem-msg').textContent = 'Tiempo agotado. Intenta de nuevo.';
      $('mem-msg').style.color = 'var(--bad)';
      finishGame('lose');
    }

    build();
    $('mem-start').addEventListener('click', () => { started=false; start(); $('mem-start').textContent='Reiniciar'; });
    return { destroy(){ clearInterval(timer); } };
  }
  // ==========================
  // GAME: SNAKE ESPACIAL
  // ==========================
  function mountSnake(container) {
    const size = 20;
    const cells = 20; // 400x400
    let snake, dir, nextDir, food, score, loop, speed, alive, started;
    const canvasW = size*cells, canvasH = size*cells;

    container.innerHTML = `
      <div class="game-inner snake-wrap">
        <div class="game-intro">
          <h3>Snake Espacial</h3>
          <p>Come la energía estelar para crecer. No choques con las paredes ni contigo mismo.</p>
          <div class="game-controls"><button class="btn primary" id="sn-start">Comenzar</button></div>
        </div>
        <div class="game-stats-bar">
          <span>Puntos: <b id="sn-score">0</b></span>
          <span>Velocidad: <b id="sn-speed">1</b></span>
        </div>
        <canvas id="sn-canvas" class="game-canvas" width="${canvasW}" height="${canvasH}"></canvas>
        <div class="mobile-pad" id="sn-pad">
          <button class="pad-btn pad-up" data-dir="up">^</button>
          <button class="pad-btn pad-left" data-dir="left">&lt;</button>
          <button class="pad-btn pad-down" data-dir="down">v</button>
          <button class="pad-btn pad-right" data-dir="right">&gt;</button>
        </div>
        <p style="text-align:center;color:var(--muted);margin-top:10px;font-size:13px">Teclado: flechas o WASD</p>
      </div>`;

    const canvas = $('sn-canvas');
    const ctx = canvas.getContext('2d');

    function reset() {
      snake = [{x:10,y:10},{x:9,y:10},{x:8,y:10}];
      dir = {x:1,y:0}; nextDir = {x:1,y:0};
      score = 0; speed = 130; alive = true; started = false;
      placeFood();
      draw();
      $('sn-score').textContent = '0';
      $('sn-speed').textContent = '1';
    }
    function placeFood() {
      do {
        food = {x: Math.floor(Math.random()*cells), y: Math.floor(Math.random()*cells)};
      } while (snake.some(s=>s.x===food.x && s.y===food.y));
    }
    function draw() {
      ctx.clearRect(0,0,canvasW,canvasH);
      // grid glow
      ctx.save();
      ctx.strokeStyle = 'rgba(124,92,255,0.08)';
      for(let i=0;i<=cells;i++){ ctx.beginPath(); ctx.moveTo(i*size,0); ctx.lineTo(i*size,canvasH); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0,i*size); ctx.lineTo(canvasW,i*size); ctx.stroke(); }
      ctx.restore();
      // food
      ctx.save();
      ctx.font = '18px serif'; ctx.textAlign='center'; ctx.textBaseline='middle';
      ctx.fillStyle='#ffd166'; ctx.beginPath(); ctx.arc(food.x*size+size/2, food.y*size+size/2,6,0,Math.PI*2); ctx.fill(); ctx.fillStyle='#fff59d'; ctx.beginPath(); ctx.arc(food.x*size+size/2-2, food.y*size+size/2-2,2,0,Math.PI*2); ctx.fill();
      ctx.restore();
      // snake
      snake.forEach((s,i) => {
        const r = i===0 ? 7 : 5;
        ctx.fillStyle = i===0 ? '#55f2a5' : `rgba(40,215,255,${0.9 - i*0.03})`;
        roundRect(ctx, s.x*size+2, s.y*size+2, size-4, size-4, r);
        ctx.fill();
        if (i===0) {
          ctx.fillStyle='#062a18';
          ctx.beginPath(); ctx.arc(s.x*size+7, s.y*size+8,2,0,Math.PI*2); ctx.fill();
          ctx.beginPath(); ctx.arc(s.x*size+13, s.y*size+8,2,0,Math.PI*2); ctx.fill();
        }
      });
    }
    function roundRect(ctx,x,y,w,h,r){
      ctx.beginPath(); ctx.moveTo(x+r,y); ctx.arcTo(x+w,y,x+w,y+h,r); ctx.arcTo(x+w,y+h,x,y+h,r); ctx.arcTo(x,y+h,x,y,r); ctx.arcTo(x,y,x+w,y,r); ctx.closePath();
    }
    function step() {
      if (!alive) return;
      dir = nextDir;
      const head = {x: snake[0].x + dir.x, y: snake[0].y + dir.y};
      if (head.x<0||head.y<0||head.x>=cells||head.y>=cells||snake.some(s=>s.x===head.x&&s.y===head.y)) {
        return gameOver();
      }
      snake.unshift(head);
      if (head.x===food.x && head.y===food.y) {
        score += 10;
        addScore(10, 4);
        $('sn-score').textContent = score;
        placeFood();
        if (score % 50 === 0 && speed > 60) {
          speed -= 10;
          clearInterval(loop); loop = setInterval(step, speed);
          $('sn-speed').textContent = String(1 + Math.floor((130-speed)/10));
        }
      } else {
        snake.pop();
      }
      draw();
    }
    function gameOver() {
      alive = false; clearInterval(loop);
      ctx.fillStyle='rgba(0,0,0,.55)'; ctx.fillRect(0,0,canvasW,canvasH);
      ctx.fillStyle='#fff'; ctx.font='bold 28px Orbitron, sans-serif'; ctx.textAlign='center';
      ctx.fillText('GAME OVER', canvasW/2, canvasH/2-10);
      ctx.font='16px Space Grotesk, sans-serif'; ctx.fillStyle='#9aa7d1';
      ctx.fillText('Puntos: '+score, canvasW/2, canvasH/2+24);
      finishGame(score >= 80 ? 'win' : 'lose');
    }
    function start() {
      clearInterval(loop);
      reset(); started = true; alive = true;
      loop = setInterval(step, speed);
    }
    function setDir(name) {
      const map = {up:{x:0,y:-1},down:{x:0,y:1},left:{x:-1,y:0},right:{x:1,y:0}};
      const nd = map[name]; if(!nd) return;
      if (nd.x === -dir.x && nd.y === -dir.y) return;
      nextDir = nd;
    }
    function onKey(e){
      const k = e.key.toLowerCase();
      const map = {arrowup:'up',arrowdown:'down',arrowleft:'left',arrowright:'right',w:'up',s:'down',a:'left',d:'right'};
      if (map[k]) { e.preventDefault(); setDir(map[k]); }
    }
    window.addEventListener('keydown', onKey);
    qa('[data-dir]','#sn-pad').forEach(b=>b.addEventListener('click',()=>setDir(b.dataset.dir)));
    $('sn-start').addEventListener('click', ()=>{ start(); $('sn-start').textContent='Reiniciar'; });
    reset();
    return { destroy(){ clearInterval(loop); window.removeEventListener('keydown', onKey); } };
  }
  // ==========================
  // GAME: LLUVIA DE METEORITOS
  // ==========================
  function mountMeteor(container) {
    const W=800, H=480;
    container.innerHTML = `
      <div class="game-inner">
        <div class="game-intro">
          <h3>Lluvia de Meteoritos</h3>
          <p>Mueve tu nave para esquivar meteoritos. Los que esquivas se vuelven recursos para tu planeta. Cada 30s la velocidad aumenta.</p>
          <div class="game-controls"><button class="btn primary" id="mt-start">Comenzar</button></div>
        </div>
        <div class="game-stats-bar">
          <span>Recursos: <b id="mt-score">0</b></span>
          <span>Tiempo: <b id="mt-time">0</b>s</span>
          <span>Velocidad: <b id="mt-lvl">1</b></span>
          <span>Vidas: <b id="mt-lives">3</b></span>
        </div>
        <canvas id="mt-c" class="game-canvas" width="${W}" height="${H}"></canvas>
        <p style="text-align:center;color:var(--muted);margin-top:10px;font-size:13px">Mueve con   o A D. En móvil toca izquierda/derecha del juego.</p>
      </div>`;
    const c = $('mt-c'), ctx = c.getContext('2d');
    let ship, meteors, stars, score, lives, t, speedMult, running, raf, lastSpawn, lastTime, keys={};
    function reset(){
      ship={x:W/2,y:H-50,w:44,h:28}; meteors=[]; stars=[]; score=0; lives=3; t=0; speedMult=1; running=false; lastSpawn=0; lastTime=0;
      for(let i=0;i<60;i++) stars.push({x:Math.random()*W,y:Math.random()*H,r:Math.random()*2+0.5,s:Math.random()*0.5+0.2});
      render(); updateHud();
    }
    function updateHud(){ $('mt-score').textContent=score; $('mt-time').textContent=Math.floor(t); $('mt-lvl').textContent=speedMult; $('mt-lives').textContent=lives; }
    function spawnMeteor(){
      const r = 14 + Math.random()*22;
      meteors.push({x:r+Math.random()*(W-r*2), y:-r-10, r, vy:(1.6+Math.random()*1.8)*speedMult, vx:(Math.random()-.5)*1.2, rot:Math.random()*Math.PI, vr:(Math.random()-.5)*0.05});
    }
    function render(){
      ctx.clearRect(0,0,W,H);
      // bg stars
      ctx.fillStyle='#0a1028'; ctx.fillRect(0,0,W,H);
      stars.forEach(s=>{ ctx.fillStyle='rgba(255,255,255,.8)'; ctx.beginPath(); ctx.arc(s.x,s.y,s.r,0,Math.PI*2); ctx.fill(); });
      // planet hint bottom
      ctx.save(); ctx.globalAlpha=0.25; ctx.fillStyle='#6aa8ff'; ctx.beginPath(); ctx.arc(W/2,H+120,200,Math.PI,0); ctx.fill(); ctx.restore();
      // meteors
      meteors.forEach(m=>{
        ctx.save(); ctx.translate(m.x,m.y); ctx.rotate(m.rot);
        const g=ctx.createRadialGradient(-m.r*0.3,-m.r*0.3,m.r*0.2,0,0,m.r);
        g.addColorStop(0,'#c9a07a'); g.addColorStop(1,'#5a3a2a');
        ctx.fillStyle=g; ctx.beginPath();
        // rocky shape
        const pts=7; for(let i=0;i<pts;i++){ const a=i/pts*Math.PI*2; const rr=m.r*(0.75+0.25*Math.sin(i*2.3)); ctx.lineTo(Math.cos(a)*rr, Math.sin(a)*rr); }
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle='rgba(255,150,100,.3)'; ctx.lineWidth=2; ctx.stroke();
        ctx.restore();
      });
      // ship
      ctx.save(); ctx.translate(ship.x, ship.y);
      // flame
      ctx.fillStyle='#ff9a3c'; ctx.beginPath(); ctx.moveTo(-8,14); ctx.lineTo(0,28+Math.random()*8); ctx.lineTo(8,14); ctx.closePath(); ctx.fill();
      ctx.fillStyle='#ffd166'; ctx.beginPath(); ctx.moveTo(-4,14); ctx.lineTo(0,22+Math.random()*5); ctx.lineTo(4,14); ctx.closePath(); ctx.fill();
      // body
      ctx.fillStyle='#d7e6ff'; ctx.beginPath(); ctx.moveTo(0,-18); ctx.lineTo(16,14); ctx.lineTo(8,10); ctx.lineTo(-8,10); ctx.lineTo(-16,14); ctx.closePath(); ctx.fill();
      ctx.fillStyle='#7c5cff'; ctx.beginPath(); ctx.moveTo(0,-10); ctx.lineTo(6,8); ctx.lineTo(-6,8); ctx.closePath(); ctx.fill();
      ctx.fillStyle='#28d7ff'; ctx.beginPath(); ctx.arc(0,-2,4,0,Math.PI*2); ctx.fill();
      ctx.restore();
      if (!running && t>0) {
        ctx.fillStyle='rgba(0,0,0,.55)'; ctx.fillRect(0,0,W,H);
        ctx.fillStyle='#fff'; ctx.textAlign='center'; ctx.font='bold 30px Orbitron, sans-serif';
        ctx.fillText(lives<=0?'IMPACTO!':'PAUSA', W/2, H/2-10);
        ctx.font='16px Space Grotesk, sans-serif'; ctx.fillStyle='#cfd7ff';
        ctx.fillText('Recursos: '+score, W/2, H/2+24);
      }
    }
    function loop(ts){
      if (!running) return;
      if (!lastTime) lastTime = ts;
      const dt = Math.min(32, ts-lastTime); lastTime = ts;
      t += dt/1000;
      speedMult = 1 + Math.floor(t/30);
      // move ship
      const spd = 5 + speedMult*0.3;
      if (keys['ArrowLeft']||keys['a']) ship.x -= spd;
      if (keys['ArrowRight']||keys['d']) ship.x += spd;
      ship.x = Math.max(24, Math.min(W-24, ship.x));
      // stars
      stars.forEach(s=>{ s.y += s.s*speedMult; if(s.y>H){s.y=0;s.x=Math.random()*W;} });
      // spawn
      lastSpawn += dt;
      const spawnEvery = Math.max(280, 800 - speedMult*80);
      if (lastSpawn > spawnEvery) { spawnMeteor(); lastSpawn=0; }
      // meteors
      for (let i=meteors.length-1;i>=0;i--){
        const m=meteors[i]; m.y += m.vy; m.x += m.vx; m.rot += m.vr;
        // collision
        const dx=m.x-ship.x, dy=m.y-ship.y;
        if (Math.sqrt(dx*dx+dy*dy) < m.r + 16) {
          meteors.splice(i,1); lives--; updateHud();
          flashHit();
          if (lives<=0){ end(false); return; }
          continue;
        }
        // dodged (passed bottom)
        if (m.y - m.r > H) {
          meteors.splice(i,1);
          score += 5; addScore(5,2); updateHud();
        }
      }
      updateHud(); render();
      raf = requestAnimationFrame(loop);
    }
    function flashHit(){
      c.style.filter='brightness(2)'; setTimeout(()=>c.style.filter='',120);
    }
    function end(win){
      running=false; cancelAnimationFrame(raf); render();
      finishGame(win || score >= 80 ? 'win':'lose');
    }
    function start(){
      cancelAnimationFrame(raf); reset(); running=true; lastTime=0; lastSpawn=0;
      $('mt-start').textContent='Reiniciar';
      raf=requestAnimationFrame(loop);
    }
    function onDown(e){ keys[e.key]=true; if(['ArrowLeft','ArrowRight','a','d'].includes(e.key)) e.preventDefault(); }
    function onUp(e){ keys[e.key]=false; }
    window.addEventListener('keydown',onDown); window.addEventListener('keyup',onUp);
    // touch/mouse
    function pointerMove(clientX){ const r=c.getBoundingClientRect(); const x=(clientX-r.left)*(W/r.width); ship.x=Math.max(24,Math.min(W-24,x)); }
    c.addEventListener('mousemove',e=>{ if(running) pointerMove(e.clientX); });
    c.addEventListener('touchmove',e=>{ if(running){ pointerMove(e.touches[0].clientX); e.preventDefault(); } },{passive:false});
    $('mt-start').addEventListener('click', start);
    reset();
    return { destroy(){ running=false; cancelAnimationFrame(raf); window.removeEventListener('keydown',onDown); window.removeEventListener('keyup',onUp); } };
  }
  // ==========================
  // GAME: PULSO ESTELAR
  // ==========================
  function mountPulse(container) {
    container.innerHTML = `
      <div class="game-inner pulse-arena">
        <div class="game-intro">
          <h3>Pulso Estelar</h3>
          <p>Toca la tecla (o botón) cuando la estrella llegue a la línea brillante. ¡Los combos dan más XP!</p>
          <div class="game-controls"><button class="btn primary" id="pl-start">Comenzar</button></div>
        </div>
        <div class="game-stats-bar">
          <span>Aciertos: <b id="pl-hits">0</b></span>
          <span>Combo: <b id="pl-combo">0</b></span>
          <span>Fallos: <b id="pl-miss">0</b>/5</span>
        </div>
        <div class="pulse-feedback" id="pl-feed"></div>
        <div class="pulse-track" id="pl-track">
          <div class="pulse-target-line"></div>
          <div class="pulse-target-label">PULSO</div>
          <div class="pulse-col" data-lane="0"><div class="pulse-star" id="pl-star-0"><span class="star-shape"></span></div><div class="pulse-key">A</div></div>
          <div class="pulse-col" data-lane="1"><div class="pulse-star" id="pl-star-1"><span class="star-shape alt"></span></div><div class="pulse-key">S</div></div>
          <div class="pulse-col" data-lane="2"><div class="pulse-star" id="pl-star-2"><span class="star-shape"></span></div><div class="pulse-key">D</div></div>
        </div>
        <p style="color:var(--muted);font-size:13px">Usa teclas A, S, D o toca las estrellas.</p>
      </div>`;

    let running=false, hits=0, combo=0, misses=0, raf, lanes, lastTs=0, spawnAcc=0;
    const targetY = 190; // px from bottom area reference
    const trackH = 240;
    function initLanes(){ lanes = [0,1,2].map(()=>({y: -40, active:false, speed: 1.8 + Math.random()*0.6})); }
    function reset(){
      running=false; hits=0; combo=0; misses=0; spawnAcc=0; lastTs=0;
      initLanes();
      for(let i=0;i<3;i++){ positionStar(i, -60); }
      updateHud(); feed('');
    }
    function updateHud(){ $('pl-hits').textContent=hits; $('pl-combo').textContent=combo; $('pl-miss').textContent=misses; }
    function feed(msg,cls=''){ const f=$('pl-feed'); f.textContent=msg; f.className='pulse-feedback '+cls; }
    function positionStar(i,y){
      const el=$('pl-star-'+i);
      // y is distance from top of track area; map to bottom-based
      const bottom = 20 + y;
      el.style.bottom = bottom+'px';
      el.style.opacity = y < -30 ? '0.25' : '1';
      el.style.transform = `scale(${0.8 + Math.max(0,1-Math.abs(y-targetY)/140)*0.5})`;
    }
    function spawnLane(){
      const available = lanes.map((l,i)=>!l.active?i:null).filter(v=>v!==null);
      if(available.length===0) return;
      const i = available[Math.floor(Math.random()*available.length)];
      lanes[i].active=true; lanes[i].y=-40; lanes[i].speed=1.8 + Math.random()*0.8 + Math.min(1.8, hits*0.05);
    }
    function loop(ts){
      if(!running) return;
      if(!lastTs) lastTs=ts;
      const dt=Math.min(40,ts-lastTs); lastTs=ts;
      spawnAcc += dt;
      const spawnEvery = Math.max(450, 1000 - hits*18);
      if (spawnAcc > spawnEvery) { spawnLane(); spawnAcc=0; }
      for(let i=0;i<3;i++){
        const l=lanes[i];
        if(!l.active) { positionStar(i,-60); continue; }
        l.y += l.speed * dt * 0.12;
        positionStar(i,l.y);
        if (l.y > 280) { // missed
          l.active=false; combo=0; misses++; feed('Fallaste', 'miss'); updateHud();
          if (misses>=5){ end(); return; }
        }
      }
      raf=requestAnimationFrame(loop);
    }
    function hitLane(i){
      if(!running) return;
      const l=lanes[i];
      if(!l.active){ combo=0; feed('Muy pronto', 'miss'); updateHud(); return; }
      const dist = Math.abs(l.y - targetY);
      if (dist < 28) {
        const mult = 1 + Math.min(4, Math.floor(combo/3));
        hits++; combo++; l.active=false; positionStar(i,-60);
        const pts = 10 * mult;
        addScore(pts, 3*mult);
        feed(combo>=3 ? `COMBO x${mult} +${pts}` : `Perfecto +${pts}`, 'good');
        updateHud();
        if (hits >= 20) { end(true); return; }
      } else if (dist < 60) {
        hits++; combo=0; l.active=false; positionStar(i,-60);
        addScore(5,1); feed('Bien +5','good'); updateHud();
        if (hits >= 20) { end(true); return; }
      } else {
        combo=0; feed('Fuera de ritmo', 'miss'); updateHud();
      }
    }
    function end(win=false){
      running=false; cancelAnimationFrame(raf);
      feed(win ? 'Ritmo perfecto. Ganaste.' : 'Se acabaron los intentos.', win?'good':'miss');
      finishGame(win || hits>=12 ? 'win':'lose');
    }
    function start(){
      cancelAnimationFrame(raf); reset(); running=true; lastTs=0;
      $('pl-start').textContent='Reiniciar';
      raf=requestAnimationFrame(loop);
    }
    function onKey(e){
      const map={a:0,s:1,d:2};
      const k=e.key.toLowerCase();
      if(map[k]!==undefined){ e.preventDefault(); hitLane(map[k]); pulseVisual(map[k]); }
    }
    function pulseVisual(i){ const el=$('pl-star-'+i); el.style.filter='brightness(1.8)'; setTimeout(()=>el.style.filter='',100); }
    window.addEventListener('keydown',onKey);
    [0,1,2].forEach(i=>{
      $('pl-star-'+i).parentElement.addEventListener('click', ()=>{ hitLane(i); pulseVisual(i); });
      $('pl-star-'+i).parentElement.addEventListener('touchstart', (e)=>{ e.preventDefault(); hitLane(i); pulseVisual(i); }, {passive:false});
    });
    $('pl-start').addEventListener('click', start);
    reset();
    return { destroy(){ running=false; cancelAnimationFrame(raf); window.removeEventListener('keydown',onKey);} };
  }
  // ==========================
  // GAME: TRIVIA GALÁCTICA
  // ==========================
  function mountTrivia(container) {
    const questions = [
      {q:'¿Cuál es el planeta más grande del sistema solar?', opts:['Saturno','Júpiter','Neptuno','Urano'], a:1},
      {q:'¿Qué planeta es conocido como el "planeta rojo"?', opts:['Venus','Mercurio','Marte','Júpiter'], a:2},
      {q:'¿Cuál es la estrella más cercana a la Tierra?', opts:['Sirio','Próxima Centauri','El Sol','Polaris'], a:2},
      {q:'¿Qué planeta tiene anillos más visibles?', opts:['Júpiter','Urano','Neptuno','Saturno'], a:3},
      {q:'¿Cuánto tarda la Tierra en dar una vuelta al Sol?', opts:['24 horas','30 días','365 días','12 horas'], a:2},
      {q:'¿Cuál es el planeta más cercano al Sol?', opts:['Venus','Mercurio','Marte','Tierra'], a:1},
      {q:'¿Qué galaxia contiene nuestro sistema solar?', opts:['Andrómeda','Vía Láctea','Sombrero','Triángulo'], a:1},
      {q:'¿Qué satélite natural tiene la Tierra?', opts:['Fobos','Europa','La Luna','Titán'], a:2},
    ];
    let order = questions.sort(()=>Math.random()-0.5).slice(0,6);
    let idx=0, score=0, locked=false;

    container.innerHTML = `
      <div class="game-inner trivia-box">
        <div class="game-intro">
          <h3>Trivia Galactica</h3>
          <p>Demuestra cuánto sabes del universo. Cada acierto suma puntos y XP.</p>
        </div>
        <div class="game-stats-bar">
          <span>Aciertos: <b id="tr-score">0</b>/6</span>
          <span>Pregunta: <b id="tr-num">1</b>/6</span>
        </div>
        <div class="trivia-q" id="tr-q"></div>
        <div class="trivia-options" id="tr-opts"></div>
        <p class="trivia-progress" id="tr-msg"></p>
      </div>`;

    function renderQ(){
      locked=false;
      const item = order[idx];
      $('tr-q').textContent = item.q;
      $('tr-num').textContent = idx+1;
      $('tr-msg').textContent = '';
      const box = $('tr-opts'); box.innerHTML='';
      item.opts.forEach((opt,i)=>{
        const b=document.createElement('button');
        b.className='trivia-opt';
        b.textContent = opt;
        b.addEventListener('click', ()=>pick(i,b));
        box.appendChild(b);
      });
    }
    function pick(i, btn){
      if(locked) return; locked=true;
      const item=order[idx];
      const buttons = qa('.trivia-opt', $('tr-opts'));
      buttons.forEach((b,j)=>{
        b.disabled=true;
        if(j===item.a) b.classList.add('correct');
        if(j===i && i!==item.a) b.classList.add('wrong');
      });
      if(i===item.a){ score++; addScore(15,8); $('tr-score').textContent=score; $('tr-msg').textContent='Correcto. +15 puntos'; $('tr-msg').style.color='var(--good)'; }
      else { $('tr-msg').textContent='Respuesta incorrecta.'; $('tr-msg').style.color='var(--bad)'; }
      setTimeout(()=>{
        idx++;
        if(idx>=order.length){
          $('tr-q').textContent = score >= 4 ? 'Excelente mision, comandante.' : 'Mision terminada. Sigue aprendiendo.';
          $('tr-opts').innerHTML = `<div style="grid-column:1/-1;text-align:center"><button class="btn primary" id="tr-again">Jugar de nuevo</button></div>`;
          $('tr-msg').textContent = `Resultado: ${score} de ${order.length} aciertos.`;
          finishGame(score>=4?'win':'lose');
          $('tr-again').addEventListener('click', ()=>{ order=questions.sort(()=>Math.random()-0.5).slice(0,6); idx=0; score=0; $('tr-score').textContent='0'; renderQ(); sessionFinished=false; });
        } else renderQ();
      }, 1000);
    }
    renderQ();
    return { destroy(){} };
  }
  // ==========================
  // GAME: CONSTELACIONES
  // ==========================
  function mountConstellation(container) {
    const W=700, H=420;
    container.innerHTML = `
      <div class="game-inner const-wrap">
        <div class="game-intro">
          <h3>Constelaciones</h3>
          <p>Memoriza el patrón de estrellas y luego reconéctalo haciendo clic en las estrellas en el mismo orden.</p>
          <div class="game-controls"><button class="btn primary" id="co-start">Comenzar</button></div>
        </div>
        <div class="game-stats-bar">
          <span>Ronda: <b id="co-round">1</b>/3</span>
          <span>Aciertos: <b id="co-ok">0</b></span>
          <span>Estado: <b id="co-state">Listo</b></span>
        </div>
        <canvas id="co-c" class="const-canvas" width="${W}" height="${H}"></canvas>
        <p style="text-align:center;color:var(--muted);margin-top:10px;font-size:13px">Haz clic en las estrellas en el orden correcto para trazar la constelación.</p>
      </div>`;
    const c = $('co-c'), ctx = c.getContext('2d');
    let round=0, okCount=0, pattern=[], stars=[], userSeq=[], showing=false, accepting=false, timer=null;

    function genStars() {
      stars = [];
      const n = 10 + round*2;
      for(let i=0;i<n;i++){
        let p, tries=0;
        do {
          p = {x: 50+Math.random()*(W-100), y: 50+Math.random()*(H-100), r: 5+Math.random()*3, tw: Math.random()*Math.PI*2};
          tries++;
        } while(tries<50 && stars.some(s=>Math.hypot(s.x-p.x,s.y-p.y) < 50));
        stars.push(p);
      }
    }
    function genPattern() {
      // pick a connected path of k stars
      const k = 4 + round; // 4,5,6
      const available = stars.map((_,i)=>i).sort(()=>Math.random()-0.5);
      // pick start and then nearest-ish to form nice path
      pattern = [available[0]];
      while(pattern.length < k) {
        const last = stars[pattern[pattern.length-1]];
        let best=null, bestD=Infinity;
        for(const i of available){
          if(pattern.includes(i)) continue;
          const d=Math.hypot(stars[i].x-last.x, stars[i].y-last.y);
          if(d < bestD){ bestD=d; best=i; }
        }
        if(best===null) break;
        pattern.push(best);
      }
    }
    function draw(showLines, showUser) {
      ctx.clearRect(0,0,W,H);
      // bg
      const g=ctx.createRadialGradient(W/2,H/2,20,W/2,H/2,W/2); g.addColorStop(0,'#141c3a'); g.addColorStop(1,'#050814');
      ctx.fillStyle=g; ctx.fillRect(0,0,W,H);
      // ambient stars
      for(let i=0;i<60;i++){ ctx.fillStyle='rgba(255,255,255,0.35)'; ctx.fillRect((i*97)%W,(i*53)%H,2,2); }
      // pattern lines
      if (showLines) {
        ctx.save();
        ctx.strokeStyle='rgba(255,209,102,0.9)'; ctx.lineWidth=2.5; ctx.shadowColor='#ffd166'; ctx.shadowBlur=12;
        ctx.beginPath();
        pattern.forEach((idx,i)=>{ const s=stars[idx]; if(i===0) ctx.moveTo(s.x,s.y); else ctx.lineTo(s.x,s.y); });
        ctx.stroke();
        ctx.restore();
      }
      // user lines
      if (showUser && userSeq.length>0) {
        ctx.save();
        ctx.strokeStyle='rgba(40,215,255,0.9)'; ctx.lineWidth=2.5; ctx.shadowColor='#28d7ff'; ctx.shadowBlur=12;
        ctx.beginPath();
        userSeq.forEach((idx,i)=>{ const s=stars[idx]; if(i===0) ctx.moveTo(s.x,s.y); else ctx.lineTo(s.x,s.y); });
        ctx.stroke();
        ctx.restore();
      }
      // stars
      stars.forEach((s,i)=>{
        const inPattern = pattern.includes(i);
        const inUser = userSeq.includes(i);
        const userIndex = userSeq.indexOf(i);
        ctx.save();
        const glow = inPattern && showLines ? '#ffd166' : (inUser ? '#28d7ff' : '#b9c7ff');
        ctx.fillStyle = inPattern && showLines ? '#fff2b0' : (inUser ? '#bff3ff' : '#e8eeff');
        ctx.shadowColor = glow; ctx.shadowBlur = inPattern && showLines ? 18 : (inUser?14:6);
        ctx.beginPath(); ctx.arc(s.x,s.y,s.r + (inUser|| (inPattern&&showLines)?2:0),0,Math.PI*2); ctx.fill();
        ctx.restore();
        if (inUser) {
          ctx.fillStyle='#06131a'; ctx.font='bold 10px Space Grotesk'; ctx.textAlign='center'; ctx.textBaseline='middle';
          ctx.fillText(String(userIndex+1), s.x, s.y);
        }
      });
      if (showing) {
        ctx.fillStyle='rgba(0,0,0,.35)'; ctx.fillRect(W/2-110,10,220,34);
        ctx.fillStyle='#ffd166'; ctx.font='bold 16px Orbitron'; ctx.textAlign='center';
        ctx.fillText('MEMORIZA', W/2, 32);
      }
    }

    function startRound() {
      if (round >= 3) { endGame(); return; }
      userSeq=[]; showing=true; accepting=false;
      $('co-round').textContent = round+1;
      $('co-state').textContent = 'Memoriza';
      genStars(); genPattern();
      draw(true,false);
      clearTimeout(timer);
      timer = setTimeout(()=>{
        showing=false; accepting=true;
        $('co-state').textContent = 'Tu turno';
        draw(false,false);
      }, 3000);
    }

    function handleClick(e) {
      if(!accepting) return;
      const rect=c.getBoundingClientRect();
      const x=(e.clientX-rect.left)*(W/rect.width);
      const y=(e.clientY-rect.top)*(H/rect.height);
      let hit=-1;
      for(let i=0;i<stars.length;i++){
        if(Math.hypot(stars[i].x-x, stars[i].y-y) < 18){ hit=i; break; }
      }
      if(hit===-1) return;
      if(userSeq.includes(hit)) return;
      userSeq.push(hit);
      draw(false,true);
      // check step
      const step = userSeq.length-1;
      if (userSeq[step] !== pattern[step]) {
        // wrong
        accepting=false;
        $('co-state').textContent='Incorrecto';
        flashMsg('Patrón incorrecto', 'bad');
        // show correct
        draw(true,true);
        setTimeout(()=>{ round++; startRound(); }, 1400);
        return;
      }
      addScore(5,2);
      if (userSeq.length === pattern.length) {
        accepting=false;
        okCount++; $('co-ok').textContent = okCount;
        addScore(20,10);
        $('co-state').textContent='¡Correcto!';
        flashMsg('Constelacion completa +20', 'good');
        draw(true,true);
        setTimeout(()=>{ round++; startRound(); }, 1200);
      }
    }
    function flashMsg(msg, kind){
      // use toast-like inline message
      const st=$('co-state'); st.textContent = msg; st.style.color = kind==='good'?'var(--good)':'var(--bad)';
      setTimeout(()=>{ st.style.color=''; }, 900);
    }
    function endGame(){
      accepting=false; showing=false;
      draw(true,true);
      const win = okCount >= 2;
      $('co-state').textContent = win ? 'Mision cumplida' : 'Fin';
      ctx.fillStyle='rgba(0,0,0,.45)'; ctx.fillRect(0,0,W,H);
      ctx.fillStyle='#fff'; ctx.textAlign='center'; ctx.font='bold 30px Orbitron';
      ctx.fillText(win?'CONSTELACION DOMINADA':'MISION TERMINADA', W/2,H/2-10);
      ctx.font='16px Space Grotesk'; ctx.fillStyle='#cfd7ff';
      ctx.fillText(`Rondas correctas: ${okCount}/3`, W/2, H/2+24);
      finishGame(win?'win':'lose');
    }
    function start(){ clearTimeout(timer); round=0; okCount=0; $('co-ok').textContent='0'; sessionFinished=false; startRound(); $('co-start').textContent='Reiniciar'; }
    c.addEventListener('click', handleClick);
    $('co-start').addEventListener('click', start);
    // initial draw
    genStars(); pattern=[]; draw(false,false);
    return { destroy(){ clearTimeout(timer); c.removeEventListener('click', handleClick); } };
  }

  // ==========================
  // GAME: INFINITY KOMBAT (estrella)
  // ==========================
  function mountKombat(container) {
    const HEROES = [
      {id:'ironman',   name:'Iron Man',      apiId:346, style:'Rango, aereo', special:'Repulsores y misiles', super:'Rayo del reactor de pecho', color:'#c62828', color2:'#f9a825'},
      {id:'thor',      name:'Thor',          apiId:659, style:'Equilibrado, rayo', special:'Stormbreaker que regresa', super:'Rayo desde el cielo (area)', color:'#1565c0', color2:'#90caf9'},
      {id:'cap',       name:'Capitan America',apiId:149,style:'Defensa y contraataque', special:'Escudo rebotante', super:'Carga con escudo y combo', color:'#0d47a1', color2:'#e0e0e0'},
      {id:'strange',   name:'Doctor Strange',apiId:226, style:'Control, trampas', special:'Portales y latigos de energia', super:'Circulo de tiempo (ralentiza)', color:'#6a1b9a', color2:'#ffcc80'},
      {id:'panther',   name:'Black Panther', apiId:106, style:'Rapido, combos', special:'Garras y esquiva con contraataque', super:'Rafaga de golpes cineticos', color:'#212121', color2:'#7c4dff'},
      {id:'spidey',    name:'Spider-Man',    apiId:620, style:'Agil, movilidad', special:'Telaranas para atrapar', super:'Lluvia de golpes con patas', color:'#d32f2f', color2:'#1e88e5'},
      {id:'hulk',      name:'Hulk',          apiId:332, style:'Tanque, fuerza bruta', special:'Aplauso de onda expansiva', super:'Furia: mas dano por 8s', color:'#2e7d32', color2:'#a5d6a7'},
      {id:'wanda',     name:'Scarlet Witch', apiId:579, style:'Dano alto, vida baja', special:'Proyectiles de energia roja', super:'Invierte controles del rival', color:'#ad1457', color2:'#f48fb1'},
      {id:'starlord',  name:'Star-Lord',     apiId:630, style:'Tirador', special:'Pistolas elementales y cohete', super:'Rafaga desde el aire', color:'#6d4c41', color2:'#ffb74d'},
      {id:'gamora',    name:'Gamora',        apiId:275, style:'Espadachina', special:'Combos de espada y cortes', super:'Golpe letal (mas dano si rival bajo)', color:'#2e7d32', color2:'#c5e1a5'},
      {id:'vision',    name:'Vision',        apiId:697, style:'Mixto, rayo', special:'Rayo de la gema de la mente', super:'Intangibilidad y golpe', color:'#b71c1c', color2:'#ffd54f'},
      {id:'rocket',    name:'Rocket',        apiId:566, style:'Explosivos', special:'Granadas y minas', super:'Canon gigante', color:'#5d4037', color2:'#ff8a65'},
      {id:'groot',     name:'Groot',         apiId:303, style:'Control de zona', special:'Raices que atrapan', super:'Muro de ramas que bloquea y dana', color:'#4e342e', color2:'#81c784'},
      {id:'drax',      name:'Drax',          apiId:234, style:'Cuerpo a cuerpo', special:'Cuchillos y embestidas', super:'Furia de apunalamientos', color:'#546e7a', color2:'#ef9a9a'},
    ];
    const VILLAINS = [
      {id:'thanos',  name:'Thanos',      apiId:655, style:'Tanque devastador', special:'Puno con gemas y agarre', super:'Chasquido: gran dano (con energia llena)', color:'#4a148c', color2:'#ffd700'},
      {id:'loki',    name:'Loki',        apiId:414, style:'Trucos y control', special:'Dagas ilusorias', super:'Ilusion: golpe multiple', color:'#1b5e20', color2:'#b2ff59'},
      {id:'ultron',  name:'Ultron',      apiId:680, style:'Rayo y poder', special:'Rayo de energia', super:'Descarga total de area', color:'#455a64', color2:'#ff5252'},
      {id:'venom',   name:'Venom',       apiId:687, style:'Agresivo, cuerpo a cuerpo', special:'Latigo simbiote', super:'Furia simbiotica', color:'#212121', color2:'#e0e0e0'},
      {id:'doom',    name:'Doctor Doom', apiId:222, style:'Poder y control', special:'Rayo electrico', super:'Explosion de energia', color:'#37474f', color2:'#7ef9a9'},
      {id:'magneto', name:'Magneto',     apiId:423, style:'Control de area', special:'Proyectil metalico', super:'Tormenta magnetica', color:'#6a1b9a', color2:'#ef5350'},
    ];
    const ALL = [...HEROES, ...VILLAINS];

    const BG = [
      {name:'Titan', a:'#2b1055', b:'#7597de', ground:'#2a1838'},
      {name:'Wakanda', a:'#0f2b1d', b:'#3a7d5a', ground:'#1a2a1a'},
      {name:'Sanctum', a:'#1b2748', b:'#7aa6d8', ground:'#1a1e30'},
      {name:'Xandar', a:'#4a1845', b:'#d46ba0', ground:'#2a1428'},
    ];
    let bgIndex = 0;
    let phase = 'select';
    let p1Pick=null, p2Pick=null;
    let game=null;
    let apiCache = new Map();

    container.innerHTML = `
      <div class="game-inner kombat-wrap">
        <div class="game-intro">
          <h3>Infinity Kombat</h3>
          <p>Juego estrella de 2 jugadores. Elige personaje y lucha en la misma pantalla.</p>
        </div>
        <div id="kombat-stage"></div>
      </div>`;

    async function ensureApiData(ch){
      if (ch._apiLoaded) return ch;
      if (apiCache.has(ch.id)) { Object.assign(ch, apiCache.get(ch.id)); ch._apiLoaded=true; return ch; }
      let data = null;
      if (ch.apiId && ch.apiId > 0) {
        try {
          const res = await fetch(`https://akabab.github.io/superhero-api/api/id/${ch.apiId}.json`);
          if (res.ok) data = await res.json();
        } catch(e) {}
      }
      const extra = {};
      if (data) {
        extra.image = (data.images && (data.images.md || data.images.sm || data.images.lg)) || ch.image || '';
        extra.fullName = data.biography && data.biography.fullName || '';
        extra.powerstats = data.powerstats || null;
      } else {
        extra.image = ch.image || '';
        extra.fullName = '';
        extra.powerstats = null;
      }
      apiCache.set(ch.id, extra);
      Object.assign(ch, extra);
      ch._apiLoaded = true;
      return ch;
    }

    function statLine(ch){
      const p = ch.powerstats;
      if (!p) return ch.style;
      return `INT ${p.intelligence}  FUE ${p.strength}  VEL ${p.speed}  POD ${p.power}`;
    }

    function portraitHTML(ch, large=false){
      const cls = large ? 'char-portrait large' : 'char-portrait';
      const img = ch.image ? `<img src="${ch.image}" alt="${ch.name}" loading="lazy" class="char-img" onerror="this.style.display='none';this.nextElementSibling.style.display='grid'">` : '';
      const fallback = `<div class="char-fallback" style="${ch.image?'display:none':''};background:linear-gradient(160deg,${ch.color},${ch.color2})"><span>${ch.name.split(' ').map(w=>w[0]).slice(0,2).join('')}</span></div>`;
      return `<div class="${cls}" style="background:linear-gradient(160deg,${ch.color},${ch.color2}55)">${img}${fallback}</div>`;
    }

    async function renderSelect() {
      phase='select';
      const stage = $('kombat-stage');
      stage.innerHTML = `
        <p class="select-status" id="sel-status">${!p1Pick ? 'Jugador 1: elige tu personaje' : (!p2Pick ? 'Jugador 2: elige tu personaje' : 'Listos para pelear')}</p>
        <div class="vs-banner">${p1Pick?`<span style="color:#55f2a5">${p1Pick.name}</span>`:'P1'} <span style="color:var(--muted)">VS</span> ${p2Pick?`<span style="color:#ff6b7a">${p2Pick.name}</span>`:'P2'}</div>
        <p class="subhead" style="margin:14px 0 8px;color:var(--accent2)">HEROES</p>
        <div class="select-grid" id="sel-heroes"></div>
        <p class="subhead" style="margin:14px 0 8px;color:var(--accent3)">VILLANOS</p>
        <div class="select-grid" id="sel-villains"></div>
        <div style="text-align:center;margin-top:18px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
          <button class="btn ghost" id="sel-reset" type="button">Reiniciar seleccion</button>
          <button class="btn primary" id="sel-fight" type="button" ${p1Pick&&p2Pick?'':'disabled'}>COMENZAR PELEA</button>
        </div>
        <p class="muted small" style="text-align:center;margin-top:10px">Imagenes y datos: akabab Superhero API.</p>
      `;

      function makeCard(ch, target){
        const card=document.createElement('div');
        card.className='char-card'+(p1Pick&&p1Pick.id===ch.id?' p1-pick':'')+(p2Pick&&p2Pick.id===ch.id?' p2-pick':'');
        card.innerHTML=`
          ${p1Pick&&p1Pick.id===ch.id?'<span class="pick-tag p1">P1</span>':''}
          ${p2Pick&&p2Pick.id===ch.id?'<span class="pick-tag p2">P2</span>':''}
          ${portraitHTML(ch)}
          <h4>${ch.name}</h4>
          <div class="role">${ch.style}</div>
          <div class="role statline" id="stat-${ch.id}">${statLine(ch)}</div>
          <div class="role moves"><strong>Especial:</strong> ${ch.special}<br><strong>Super:</strong> ${ch.super}</div>
        `;
        card.addEventListener('click', ()=>{
          if(!p1Pick) { p1Pick=ch; renderSelect(); }
          else if(!p2Pick && ch.id!==p1Pick.id) { p2Pick=ch; renderSelect(); }
          else if(p1Pick && ch.id===p1Pick.id) { p1Pick=null; renderSelect(); }
          else if(p2Pick && ch.id===p2Pick.id) { p2Pick=null; renderSelect(); }
        });
        target.appendChild(card);
        ensureApiData(ch).then(()=>{
          const sEl = stage.querySelector('#stat-'+ch.id);
          if (sEl) sEl.textContent = statLine(ch);
          const img = card.querySelector('.char-img');
          const fb = card.querySelector('.char-fallback');
          if (ch.image && img && img.getAttribute('src') !== ch.image) { img.src = ch.image; img.style.display='block'; if(fb) fb.style.display='none'; }
          else if (ch.image && !img) {
            const p = card.querySelector('.char-portrait');
            if (p && !p.querySelector('img')) {
              const im = document.createElement('img'); im.src=ch.image; im.alt=ch.name; im.className='char-img'; im.loading='lazy';
              im.onerror=()=>{ im.style.display='none'; const f=p.querySelector('.char-fallback'); if(f) f.style.display='grid'; };
              p.insertBefore(im, p.firstChild);
              const f=p.querySelector('.char-fallback'); if(f) f.style.display='none';
            }
          }
        });
      }

      HEROES.forEach(ch=>makeCard(ch,$('sel-heroes')));
      VILLAINS.forEach(ch=>makeCard(ch,$('sel-villains')));
      $('sel-reset').onclick=()=>{ p1Pick=null; p2Pick=null; renderSelect(); };
      $('sel-fight').onclick=()=>{ if(p1Pick&&p2Pick) startFight(); };
    }

    function startFight() {
      phase='fight';
      bgIndex = Math.floor(Math.random()*BG.length);
      const bg = BG[bgIndex];
      const stage = $('kombat-stage');
      stage.innerHTML = `
        <div class="kombat-hud">
          <div class="fighter-hud left">
            <div class="fighter-name" style="color:#55f2a5">P1 · ${p1Pick.name}</div>
            <div class="hp-bar"><div class="hp-fill" id="k-hp1" style="width:100%"></div></div>
            <div class="super-bar"><div class="super-fill" id="k-sp1" style="width:0%"></div></div>
          </div>
          <div class="kombat-timer" id="k-timer">60</div>
          <div class="fighter-hud right">
            <div class="fighter-name" style="color:#ff6b7a">P2 · ${p2Pick.name}</div>
            <div class="hp-bar"><div class="hp-fill p2" id="k-hp2" style="width:100%"></div></div>
            <div class="super-bar"><div class="super-fill" id="k-sp2" style="width:0%;margin-left:auto"></div></div>
          </div>
        </div>
        <canvas id="k-c" class="kombat-canvas" width="960" height="420"></canvas>
        <div class="kombat-controls-hint">
          <div><strong style="color:#55f2a5">JUGADOR 1</strong><br>Mover: A / D &nbsp; Saltar: W &nbsp; Golpe: F &nbsp; Especial: G &nbsp; Super: H</div>
          <div><strong style="color:#ff6b7a">JUGADOR 2</strong><br>Mover: Flechas &nbsp; Saltar: Arriba &nbsp; Golpe: L &nbsp; Especial: K &nbsp; Super: J</div>
        </div>
        <div style="text-align:center;margin-top:14px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
          <button class="btn ghost" id="k-back-sel" type="button">Cambiar personajes</button>
          <button class="btn ghost" id="k-bg" type="button">Cambiar fondo (${bg.name})</button>
        </div>
      `;

      const canvas = $('k-c');
      const ctx = canvas.getContext('2d');
      const W=960,H=420, ground=H-70;

      const img1 = new Image();
      if ((p1Pick.image||'').includes('akabab.github.io')) img1.crossOrigin='anonymous';
      img1.src = p1Pick.image || '';
      const img2 = new Image();
      if ((p2Pick.image||'').includes('akabab.github.io')) img2.crossOrigin='anonymous';
      img2.src = p2Pick.image || '';

      function mkFighter(pick, x, dir, img) {
        const p = pick.powerstats || {};
        const speed = 3.5 + ((p.speed||50)/100)*2.2;
        const power = 7 + ((p.strength||50)/100)*6;
        const maxHp = 90 + ((p.durability||50)/100)*35;
        return { pick, x, y:ground, vx:0, vy:0, dir, w:56, h:96, hp:maxHp, maxHp, super:0, maxSuper:100,
          onGround:true, attackCd:0, attackType:null, hitstun:0, invuln:0, slow:0, rage:0, inverted:0, rooted:0,
          speed, power, img, name:pick.name, color:pick.color, color2:pick.color2 };
      }
      const f1 = mkFighter(p1Pick, 220, 1, img1);
      const f2 = mkFighter(p2Pick, 740, -1, img2);
      let timer=60, timerAcc=0, over=false, winner=null, raf, lastTs=0, destroyed=false;
      const keys = {};
      const parts = [];
      const projs = [];

      function syncHud(){
        $('k-hp1').style.width = Math.max(0,(f1.hp/f1.maxHp*100))+'%';
        $('k-hp2').style.width = Math.max(0,(f2.hp/f2.maxHp*100))+'%';
        $('k-sp1').style.width = Math.min(100,(f1.super/f1.maxSuper*100))+'%';
        $('k-sp2').style.width = Math.min(100,(f2.super/f2.maxSuper*100))+'%';
      }
      const flashes=[];
      const rings=[];
      const bolts=[];
      const texts=[];
      let shake=0;
      function spawnHit(x,y,color,n=10){ for(let i=0;i<n;i++) parts.push({x,y,vx:(Math.random()-.5)*8,vy:(Math.random()-1.3)*7,life:30+Math.random()*26,color,r:2+Math.random()*4}); }
      function addFlash(x,y,color,r=40,life=16){ flashes.push({x,y,color,r,life,max:life}); }
      function addRing(x,y,color,r=20,life=22){ rings.push({x,y,color,r,vr:6,life,max:life}); }
      function addBolt(x1,y1,x2,y2,color,life=10){ bolts.push({x1,y1,x2,y2,color,life,max:life,seed:Math.random()*100}); }
      function addText(x,y,text,color,life=40){ texts.push({x,y,text,color,life,max:life,vy:-1.2}); }
      function addProj(owner,opts){ projs.push({owner,x:owner.x+owner.dir*55,y:owner.y-70,vx:owner.dir*opts.speed,vy:opts.vy||0,r:opts.r||12,dmg:opts.dmg,color:opts.color,life:opts.life||90,type:opts.type||'bolt',gravity:opts.gravity||0,trail:[]}); }
      function boom(x,y,color,big=false){
        spawnHit(x,y,color,big?34:18); addFlash(x,y,color,big?110:50,big?22:14); addRing(x,y,color,20,big?30:22);
        shake = Math.max(shake, big?14:7);
      }
      function deal(target,dmg,source){
        if(target.invuln>0||over) return;
        let final=dmg;
        if(target.rage>0) final*=0.7;
        if(source&&source.rage>0) final*=1.4;
        target.hp=Math.max(0,target.hp-final);
        target.hitstun=12; target.vx=(source?source.dir:(target===f1?-1:1))*7; target.vy=-4.5; target.onGround=false;
        spawnHit(target.x,target.y-55, source?source.color2:'#fff', 18);
        addFlash(target.x,target.y-55, source?source.color2:'#fff', 46, 14);
        SFX.hit();
        if(source) source.super=Math.min(source.maxSuper, source.super+12);
        target.super=Math.min(target.maxSuper, target.super+8);
        syncHud();
        if(target.hp<=0) endFight(source===f1?1:2);
      }
      function melee(f,reach,dmg){
        const t=f===f1?f2:f1;
        const rangeX = f.x + f.dir*(reach/2+18);
        addFlash(f.x + f.dir*35, f.y-55, f.color2, 24, 8);
        if (Math.abs(rangeX - t.x) < (reach/2 + t.w/2) && Math.abs((f.y-45)-(t.y-45)) < 60) deal(t,dmg,f);
      }
      function doAttack(f,type){
        if(f.attackCd>0||f.hitstun>0||over) return;
        f.attackType=type;
        if(type==='punch'){ f.attackCd=18; SFX.click(); melee(f,40,f.power); }
        else if(type==='special'){ f.attackCd=35; SFX.special(); specialMove(f); addFlash(f.x+f.dir*40,f.y-60,f.color2,60,16); }
        else if(type==='super'){
          if(f.super < f.maxSuper) { SFX.click(); return; }
          f.super=0; f.attackCd=60; SFX.super(); superMove(f); addFlash(f.x,f.y-70,f.color2,120,24); syncHud();
        }
      }
      function specialMove(f){
        const id=f.pick.id; const t=f===f1?f2:f1;
        addRing(f.x+f.dir*30,f.y-70,f.color2,18,18);
        if (['ironman','starlord','rocket','vision','wanda','strange','thor','cap','spidey','loki','ultron','doom','magneto','venom'].includes(id)) {
          const speed = (id==='cap'||id==='thor')?8:10;
          const dmg = (id==='rocket'||id==='wanda'||id==='doom'||id==='ultron')?12:9;
          const type = (id==='cap'||id==='thor')?'returning':(id==='rocket'?'lob':'bolt');
          addProj(f,{speed,dmg,color:f.color2,r:(id==='rocket'?13:11),life:100,type,vy:(id==='rocket'?-2:0),gravity:(id==='rocket'?0.18:0)});
          if(id==='ironman'||id==='ultron'||id==='vision') addBolt(f.x+f.dir*30,f.y-70,f.x+f.dir*180,f.y-70,f.color2,8);
          if(id==='strange') addRing(t.x,t.y-60,'#ffcc80',24,18);
          if(id==='venom') addProj(f,{speed:11,dmg:10,color:'#b39ddb',r:10,life:70,type:'web'});
        } else if (['hulk','thanos','drax'].includes(id)) {
          melee(f,80,f.power+7); boom(f.x+f.dir*50,f.y-35,f.color2,false); if(Math.abs(t.x-f.x)<130) deal(t,11,f);
        } else if (id==='panther' || id==='gamora') {
          f.x += f.dir*90; addFlash(f.x,f.y-60,f.color2,50,12); melee(f,50,f.power+5);
        } else if (id==='groot') {
          projs.push({owner:f,x:f.x+f.dir*100,y:ground-10,vx:0,vy:0,r:30,dmg:9,color:'#81c784',life:90,type:'root',gravity:0});
          addRing(f.x+f.dir*100,ground-30,'#81c784',20,20);
        } else {
          addProj(f,{speed:9,dmg:9,color:f.color2,r:10,life:90,type:'bolt'});
        }
      }
      function superMove(f){
        const id=f.pick.id; const t=f===f1?f2:f1;
        boom(f.x,f.y-70,f.color2,true);
        addText(f.x, f.y-150, 'SUPER!', f.color2, 50);
        if(id==='thanos'){ boom(t.x,t.y-60,'#ffd700',true); deal(t, Math.max(24, t.maxHp*0.38), f); }
        else if(id==='strange'){ t.slow=260; addRing(t.x,t.y-60,'#ffcc80',80,40); deal(t,10,f); }
        else if(id==='hulk'){ f.rage=520; addRing(f.x,f.y-70,'#7dff7d',70,40); }
        else if(id==='wanda'){ t.inverted=320; boom(t.x,t.y-60,'#ff5fa2',true); deal(t,12,f); }
        else if(id==='cap'){ for(let i=0;i<5;i++) setTimeout(()=>{ if(!over){ f.x+=f.dir*38; addFlash(f.x,f.y-60,'#90caf9',35,10); melee(f,60,8);} }, i*110); }
        else if(id==='vision'){ f.invuln=60; addBolt(f.x,f.y-70,t.x,t.y-60,'#ffd54f',16); f.x+=f.dir*150; melee(f,70,18); }
        else if(id==='spidey'){ for(let i=0;i<6;i++) setTimeout(()=>{ if(!over){ addFlash(t.x+(Math.random()-.5)*30,t.y-60,'#ff5252',28,10); melee(f,50,5);} }, i*90); }
        else if(id==='ironman'){ addProj(f,{speed:13,dmg:26,color:'#80d8ff',r:22,life:90,type:'beam'}); addBolt(f.x,f.y-65,f.x+f.dir*420,f.y-65,'#80d8ff',14); }
        else if(id==='thor'){ projs.push({owner:f,x:t.x,y:-10,vx:0,vy:12,r:22,dmg:24,color:'#90caf9',life:90,type:'bolt',gravity:0}); addBolt(t.x,0,t.x,ground-10,'#e1f5fe',18); }
        else if(id==='panther'){ for(let i=0;i<7;i++) setTimeout(()=>{ if(!over){ addFlash(f.x+f.dir*30,f.y-55,'#b388ff',24,8); melee(f,45,4);} }, i*75); }
        else if(id==='gamora'){ melee(f,70, t.hp < t.maxHp*0.35 ? 28 : 16); boom(t.x,t.y-50,'#c5e1a5',true); }
        else if(id==='starlord'){ for(let i=0;i<7;i++) addProj(f,{speed:8+i,dmg:5,color:'#ffcc80',r:8,life:80,vy:(i-3)*0.5,type:'bolt'}); }
        else if(id==='rocket'){ addProj(f,{speed:6,dmg:30,color:'#ff7043',r:28,life:110,type:'beam'}); boom(f.x+f.dir*60,f.y-60,'#ff7043',true); }
        else if(id==='groot'){ projs.push({owner:f,x:f.x+f.dir*110,y:ground-45,vx:0,vy:0,r:42,dmg:15,color:'#66bb6a',life:140,type:'wall',gravity:0}); addRing(f.x+f.dir*110,ground-40,'#81c784',50,30); }
        else if(id==='drax'){ for(let i=0;i<6;i++) setTimeout(()=>{ if(!over){ f.x+=f.dir*28; melee(f,50,6); addFlash(f.x,f.y-50,'#ef9a9a',20,8);} }, i*90); }
        else if(id==='loki'){ for(let i=0;i<4;i++) setTimeout(()=>{ if(!over){ addProj(f,{speed:9+i,dmg:6,color:'#b2ff59',r:9,life:80,vy:(i-1.5)*0.7,type:'bolt'}); } }, i*100); t.slow=120; }
        else if(id==='ultron'){ for(let i=0;i<8;i++) addBolt(f.x,f.y-70, f.x+f.dir*(80+i*30), f.y-120+i*20,'#ff5252',12); boom(t.x,t.y-60,'#ff5252',true); deal(t,18,f); }
        else if(id==='venom'){ f.rage=300; for(let i=0;i<4;i++) setTimeout(()=>{ if(!over){ f.x+=f.dir*40; melee(f,55,8); } }, i*110); }
        else if(id==='doom'){ boom(t.x,t.y-60,'#7ef9a9',true); for(let i=-2;i<=2;i++) addProj(f,{speed:9,dmg:6,color:'#7ef9a9',r:8,life:80,vy:i*0.6,type:'bolt'}); deal(t,14,f); }
        else if(id==='magneto'){ for(let i=0;i<6;i++) setTimeout(()=>{ if(!over) addProj(f,{speed:8,dmg:5,color:'#ef5350',r:10,life:90,vy:(Math.random()-.5)*2,type:'bolt'}); }, i*80); t.rooted=60; }
        else { melee(f,80,24); }
      }

      function update(dt){
        if(over) return;
        timerAcc += dt;
        if(timerAcc>=1000){ timerAcc-=1000; timer--; $('k-timer').textContent=timer; if(timer<=0) endFight(f1.hp===f2.hp?0:(f1.hp>f2.hp?1:2)); }
        [f1,f2].forEach((f,idx)=>{
          const other = idx===0?f2:f1;
          if(f.hitstun>0) f.hitstun--;
          if(f.attackCd>0) f.attackCd--;
          if(f.invuln>0) f.invuln--;
          if(f.slow>0) f.slow--;
          if(f.rage>0) f.rage--;
          if(f.inverted>0) f.inverted--;
          if(f.rooted>0) f.rooted--;
          const slowMul = f.slow>0 ? 0.4 : 1;
          const spd = f.speed * slowMul * (f.rage>0?1.15:1);
          if(f.hitstun<=0 && f.rooted<=0){
            let left=false,right=false,jump=false;
            if(idx===0){ const inv=f.inverted>0; left=keys[inv?'d':'a']; right=keys[inv?'a':'d']; jump=keys['w']; }
            else { const inv=f.inverted>0; left=keys[inv?'arrowright':'arrowleft']; right=keys[inv?'arrowleft':'arrowright']; jump=keys['arrowup']; }
            if(left){ f.vx=-spd; f.dir=-1; } else if(right){ f.vx=spd; f.dir=1; } else { f.vx*=0.7; if(Math.abs(f.vx)<0.5) f.vx=0; }
            if(jump && f.onGround){ f.vy=-13; f.onGround=false; SFX.jump(); }
          }
          f.vy += 0.75; f.x += f.vx; f.y += f.vy;
          if(f.y >= ground){ f.y=ground; f.vy=0; f.onGround=true; }
          f.x = Math.max(50, Math.min(W-50, f.x));
          if(f.hitstun<=0 && Math.abs(f.vx)<0.6) f.dir = other.x >= f.x ? 1 : -1;
        });

        for(let i=projs.length-1;i>=0;i--){
          const p=projs[i];
          p.trail.push({x:p.x,y:p.y}); if(p.trail.length>8) p.trail.shift();
          p.x+=p.vx; p.y+=p.vy; p.vy+=(p.gravity||0); p.life--;
          if(p.type==='returning' && p.life<45){
            const o=p.owner; const dx=o.x-p.x, dy=(o.y-70)-p.y; const d=Math.hypot(dx,dy)||1; p.vx=dx/d*10; p.vy=dy/d*10;
            if(d<28 && p.life<40){ projs.splice(i,1); continue; }
          }
          const target=p.owner===f1?f2:f1;
          if(p.type==='wall' || p.type==='root'){
            if(Math.abs(target.x-p.x)<p.r+24 && Math.abs((target.y-50)-p.y)<p.r+40){ if(p.life%18===0) { deal(target,4,p.owner); boom(target.x,target.y-60,p.color,false);} }
          } else {
            if(Math.hypot(target.x-p.x,(target.y-60)-p.y) < p.r+28){
              deal(target,p.dmg,p.owner);
              boom(p.x,p.y,p.color, p.type==='beam');
              if(p.type==='web') target.slow=Math.max(target.slow,80);
              projs.splice(i,1); continue;
            }
          }
          if(p.life<=0 || p.x<-140 || p.x>W+140 || p.y>H+140) projs.splice(i,1);
        }
        for(let i=parts.length-1;i>=0;i--){ const p=parts[i]; p.x+=p.vx; p.y+=p.vy; p.vy+=0.22; p.life--; if(p.life<=0) parts.splice(i,1); }
        for(let i=flashes.length-1;i>=0;i--){ flashes[i].life--; if(flashes[i].life<=0) flashes.splice(i,1); }
        for(let i=rings.length-1;i>=0;i--){ const r=rings[i]; r.r+=r.vr; r.life--; if(r.life<=0) rings.splice(i,1); }
        for(let i=bolts.length-1;i>=0;i--){ bolts[i].life--; if(bolts[i].life<=0) bolts.splice(i,1); }
        for(let i=texts.length-1;i>=0;i--){ const t=texts[i]; t.y+=t.vy; t.life--; if(t.life<=0) texts.splice(i,1); }
        if(shake>0) shake*=0.88; if(shake<0.3) shake=0;
      }

      function drawBg(){
        const b = BG[bgIndex];
        const t = Date.now()*0.001;
        const g = ctx.createLinearGradient(0,0,0,H);
        g.addColorStop(0,b.a); g.addColorStop(0.5,b.b); g.addColorStop(1,'#120814');
        ctx.fillStyle=g; ctx.fillRect(0,0,W,H);

        // nebula glow
        const ng = ctx.createRadialGradient(W*0.25,H*0.25,20,W*0.25,H*0.35,260);
        ng.addColorStop(0, b.b+'55'); ng.addColorStop(1,'transparent');
        ctx.fillStyle=ng; ctx.fillRect(0,0,W,H);
        const ng2 = ctx.createRadialGradient(W*0.78,H*0.2,10,W*0.78,H*0.25,220);
        ng2.addColorStop(0,'#ff7ad944'); ng2.addColorStop(1,'transparent');
        ctx.fillStyle=ng2; ctx.fillRect(0,0,W,H);

        // stars
        for(let i=0;i<90;i++){
          const sx=(i*97)%W, sy=(i*53)%(ground-40);
          const tw = 0.2 + ((Math.sin(t*2+i)+1)/2)*0.5;
          ctx.fillStyle=`rgba(255,255,255,${tw})`;
          ctx.fillRect(sx,sy,(i%7===0?2:1),(i%7===0?2:1));
        }
        // planets
        ctx.save(); ctx.globalAlpha=0.25; ctx.fillStyle='#ffffff'; ctx.beginPath(); ctx.arc(790,95,68,0,Math.PI*2); ctx.fill();
        ctx.strokeStyle='rgba(255,210,120,0.7)'; ctx.lineWidth=3; ctx.beginPath(); ctx.ellipse(790,100,105,20,-0.2,0,Math.PI*2); ctx.stroke(); ctx.restore();
        ctx.save(); ctx.globalAlpha=0.16; ctx.fillStyle='#8fd3ff'; ctx.beginPath(); ctx.arc(150,120,44,0,Math.PI*2); ctx.fill(); ctx.restore();

        // spotlights
        for(let i=0;i<3;i++){
          const sx = W*(0.2+i*0.3);
          const sway = Math.sin(t*0.6+i)*60;
          const lg = ctx.createLinearGradient(sx,0,sx+sway,ground);
          lg.addColorStop(0,'rgba(124,92,255,0.18)'); lg.addColorStop(1,'transparent');
          ctx.fillStyle=lg;
          ctx.beginPath(); ctx.moveTo(sx-30,0); ctx.lineTo(sx+30,0); ctx.lineTo(sx+sway+90,ground); ctx.lineTo(sx+sway-90,ground); ctx.closePath(); ctx.fill();
        }

        // distant buildings
        for(let i=0;i<18;i++){
          const bw=28+ (i*17%44); const bh=45+(i*29%110); const x=i*56 - 10;
          ctx.fillStyle='rgba(10,8,20,0.45)'; ctx.fillRect(x,ground-bh,bw,bh);
          ctx.fillStyle='rgba(120,200,255,0.12)';
          for(let wy=ground-bh+8; wy<ground-8; wy+=14){ if((i+wy)%3===0) ctx.fillRect(x+5,wy,4,6); if((i+wy)%4===0) ctx.fillRect(x+bw-10,wy,4,6); }
        }

        // ground
        const gg=ctx.createLinearGradient(0,ground,0,H);
        gg.addColorStop(0,b.ground); gg.addColorStop(1,'#09060c');
        ctx.fillStyle=gg; ctx.fillRect(0,ground,W,H-ground);
        // neon floor line
        ctx.save(); ctx.strokeStyle=b.b; ctx.lineWidth=3; ctx.shadowColor=b.b; ctx.shadowBlur=18;
        ctx.beginPath(); ctx.moveTo(0,ground); ctx.lineTo(W,ground); ctx.stroke(); ctx.restore();
        // perspective grid
        ctx.strokeStyle='rgba(120,170,255,0.13)'; ctx.lineWidth=1;
        for(let i=-10;i<30;i++){ ctx.beginPath(); ctx.moveTo(W/2 + i*70,ground); ctx.lineTo(W/2 + i*170,H); ctx.stroke(); }
        for(let j=0;j<6;j++){ const y=ground+10+j*j*5; ctx.beginPath(); ctx.moveTo(0,y); ctx.lineTo(W,y); ctx.stroke(); }
      }

      function drawFighter(f, idx){
        const x=f.x, y=f.y;
        ctx.save();
        ctx.translate(x,y);
        const t = Date.now()*0.001;
        const hurt = f.hitstun>0 && Math.floor(f.hitstun/2)%2===0;
        const bob = Math.sin(t*4 + (idx?1:0))*2;
        const moving = Math.abs(f.vx)>0.6 && f.onGround;
        const lean = Math.max(-0.08, Math.min(0.08, f.vx*0.015));

        // ground shadow
        ctx.save();
        ctx.fillStyle='rgba(0,0,0,0.45)';
        ctx.beginPath(); ctx.ellipse(0,2,52,10,0,0,Math.PI*2); ctx.fill();
        ctx.restore();

        // aura / power
        if(f.super>=f.maxSuper && !over){
          const pulse = 40 + Math.sin(t*6)*10;
          const ag = ctx.createRadialGradient(0,-70,10,0,-70,90);
          ag.addColorStop(0,f.color2+'55'); ag.addColorStop(1,'transparent');
          ctx.fillStyle=ag; ctx.beginPath(); ctx.arc(0,-70,pulse+40,0,Math.PI*2); ctx.fill();
        }
        if(f.rage>0){
          const ag = ctx.createRadialGradient(0,-70,10,0,-70,110);
          ag.addColorStop(0,'#7dff7d44'); ag.addColorStop(1,'transparent');
          ctx.fillStyle=ag; ctx.beginPath(); ctx.arc(0,-70,110,0,Math.PI*2); ctx.fill();
        }

        ctx.save();
        ctx.translate(0,bob);
        ctx.rotate(lean);
        if(f.dir===-1) ctx.scale(-1,1);

        // character sprite (full image)
        const w = 120, h = 170;
        const imgX = -w/2, imgY = -h+10;
        // back glow rim
        ctx.save();
        ctx.shadowColor = f.color2;
        ctx.shadowBlur = 28;
        ctx.fillStyle = f.color+'22';
        roundRect(ctx,imgX-6,imgY-6,w+12,h+12,14); ctx.fill();
        ctx.restore();

        // draw image card with 3D tilt
        ctx.save();
        // faux 3D perspective
        ctx.transform(1, 0, -0.06, 1, 0, 0);
        roundRect(ctx,imgX,imgY,w,h,12);
        ctx.clip();
        if(f.img && f.img.complete && f.img.naturalWidth>0){
          // cover draw
          const iw=f.img.naturalWidth, ih=f.img.naturalHeight;
          const scale = Math.max(w/iw, h/ih);
          const sw=iw*scale, sh=ih*scale;
          const sx=imgX + (w-sw)/2;
          const sy=imgY + (h-sh)/2;
          if(hurt){ ctx.filter='brightness(1.8) saturate(0.2)'; }
          ctx.drawImage(f.img, sx, sy, sw, sh);
          ctx.filter='none';
          // gradient overlay for depth
          const og = ctx.createLinearGradient(0,imgY,0,imgY+h);
          og.addColorStop(0,'rgba(255,255,255,0.10)');
          og.addColorStop(0.35,'rgba(0,0,0,0.0)');
          og.addColorStop(1,'rgba(0,0,0,0.45)');
          ctx.fillStyle=og; ctx.fillRect(imgX,imgY,w,h);
          // rim light
          const rg = ctx.createLinearGradient(imgX,imgY,imgX+w,imgY);
          rg.addColorStop(0, f.color2+'55'); rg.addColorStop(0.15,'transparent'); rg.addColorStop(0.85,'transparent'); rg.addColorStop(1,'#00000055');
          ctx.fillStyle=rg; ctx.fillRect(imgX,imgY,w,h);
        } else {
          const fg = ctx.createLinearGradient(imgX,imgY,imgX,imgY+h);
          fg.addColorStop(0,f.color); fg.addColorStop(1,shade(f.color,-40));
          ctx.fillStyle=fg; ctx.fillRect(imgX,imgY,w,h);
          ctx.fillStyle='#fff'; ctx.font='bold 22px Orbitron'; ctx.textAlign='center'; ctx.textBaseline='middle';
          ctx.fillText(f.name.split(' ').map(w=>w[0]).slice(0,2).join(''),0,imgY+h/2);
        }
        ctx.restore(); // clip

        // frame border
        ctx.save();
        ctx.transform(1,0,-0.06,1,0,0);
        ctx.strokeStyle = hurt ? '#ffffff' : f.color2;
        ctx.lineWidth = 2.5;
        ctx.shadowColor = f.color2; ctx.shadowBlur = hurt?20:10;
        roundRect(ctx,imgX,imgY,w,h,12); ctx.stroke();
        ctx.restore();

        // energy floor ring when moving/super
        if(moving || f.attackType){
          ctx.save();
          ctx.globalAlpha=0.7;
          ctx.strokeStyle=f.color2; ctx.lineWidth=2; ctx.shadowColor=f.color2; ctx.shadowBlur=12;
          ctx.beginPath(); ctx.ellipse(0,-2,58,10,0,0,Math.PI*2); ctx.stroke();
          ctx.restore();
        }

        // attack effects
        if(f.attackType==='punch'){
          ctx.save();
          ctx.strokeStyle=f.color2; ctx.lineWidth=4; ctx.shadowColor=f.color2; ctx.shadowBlur=18;
          ctx.beginPath(); ctx.arc(72,-75,18, -0.6, 1.2); ctx.stroke();
          ctx.restore();
        } else if(f.attackType==='special'){
          ctx.save();
          ctx.strokeStyle=f.color2; ctx.lineWidth=3; ctx.shadowColor=f.color2; ctx.shadowBlur=25;
          for(let i=0;i<3;i++){ ctx.globalAlpha=0.25+i*0.15; ctx.beginPath(); ctx.arc(20,-75,45+i*18, -0.8, 0.8); ctx.stroke(); }
          ctx.globalAlpha=1; ctx.restore();
        } else if(f.attackType==='super'){
          ctx.save();
          ctx.strokeStyle=f.color2; ctx.lineWidth=3; ctx.shadowColor=f.color2; ctx.shadowBlur=35;
          for(let i=0;i<5;i++){ ctx.globalAlpha=0.12+i*0.1; ctx.beginPath(); ctx.arc(10,-80,35+i*22, 0, Math.PI*2); ctx.stroke(); }
          ctx.globalAlpha=1; ctx.restore();
        }

        ctx.restore(); // flip/lean

        // name label
        ctx.save();
        ctx.fillStyle = idx===0 ? '#55f2a5' : '#ff6b7a';
        ctx.font='bold 11px Orbitron'; ctx.textAlign='center';
        ctx.shadowColor='rgba(0,0,0,0.8)'; ctx.shadowBlur=6;
        ctx.fillText((idx===0?'P1 ':'P2 ') + f.name, 0, -182+bob);
        ctx.restore();

        // status icons
        let sy = -196+bob;
        ctx.font='bold 10px Space Grotesk'; ctx.textAlign='center'; ctx.fillStyle='#fff';
        if(f.rage>0){ ctx.fillText('FURIA',0,sy); sy-=14; }
        if(f.slow>0){ ctx.fillText('RALENTIZADO',0,sy); sy-=14; }
        if(f.inverted>0){ ctx.fillText('CONTROLES INVERTIDOS',0,sy); sy-=14; }
        if(f.rooted>0){ ctx.fillText('INMOVILIZADO',0,sy); }
        ctx.restore();
      }

      function draw(){
        ctx.save();
        if(shake>0){ ctx.translate((Math.random()-.5)*shake, (Math.random()-.5)*shake); }
        drawBg();

        // trails
        projs.forEach(p=>{
          if(p.trail && p.trail.length>1){
            ctx.save(); ctx.strokeStyle=p.color; ctx.globalAlpha=0.35; ctx.lineWidth=p.r*0.8; ctx.lineCap='round';
            ctx.beginPath(); p.trail.forEach((pt,i)=>{ if(i===0) ctx.moveTo(pt.x,pt.y); else ctx.lineTo(pt.x,pt.y); }); ctx.stroke();
            ctx.restore();
          }
        });

        // projectiles
        projs.forEach(p=>{
          ctx.save(); ctx.shadowColor=p.color; ctx.shadowBlur=22; ctx.fillStyle=p.color;
          if(p.type==='beam'){
            const grad=ctx.createLinearGradient(p.x-40,p.y,p.x+40,p.y);
            grad.addColorStop(0,'transparent'); grad.addColorStop(0.2,p.color); grad.addColorStop(0.8,p.color); grad.addColorStop(1,'transparent');
            ctx.fillStyle=grad; roundRect(ctx,p.x-45,p.y-14,90,28,10); ctx.fill();
            ctx.fillStyle='#fff'; roundRect(ctx,p.x-30,p.y-5,60,10,6); ctx.fill();
          }
          else if(p.type==='wall'){
            ctx.fillStyle=p.color+'55'; roundRect(ctx,p.x-p.r,p.y-p.r,p.r*2,p.r*2+24,10); ctx.fill();
            ctx.strokeStyle=p.color; ctx.lineWidth=2; ctx.shadowBlur=18; ctx.stroke();
          }
          else if(p.type==='root'){
            ctx.strokeStyle=p.color; ctx.lineWidth=5; ctx.shadowBlur=16;
            for(let k=0;k<5;k++){ ctx.beginPath(); ctx.moveTo(p.x+(k-2)*12,ground); ctx.quadraticCurveTo(p.x+(k-2)*16,p.y+10,p.x+(k-2)*7,p.y-25); ctx.stroke(); }
          } else if(p.type==='web'){
            ctx.strokeStyle=p.color; ctx.lineWidth=2; ctx.beginPath(); ctx.arc(p.x,p.y,p.r,0,Math.PI*2); ctx.stroke();
            ctx.beginPath(); ctx.moveTo(p.x-p.r,p.y); ctx.lineTo(p.x+p.r,p.y); ctx.moveTo(p.x,p.y-p.r); ctx.lineTo(p.x,p.y+p.r); ctx.stroke();
          } else {
            ctx.beginPath(); ctx.arc(p.x,p.y,p.r,0,Math.PI*2); ctx.fill();
            ctx.fillStyle='#fff'; ctx.globalAlpha=0.7; ctx.beginPath(); ctx.arc(p.x-p.r*0.25,p.y-p.r*0.25,p.r*0.35,0,Math.PI*2); ctx.fill();
            ctx.globalAlpha=1;
          }
          ctx.restore();
        });

        // bolts
        bolts.forEach(b=>{
          const a=b.life/b.max; ctx.save(); ctx.globalAlpha=a; ctx.strokeStyle=b.color; ctx.lineWidth=3; ctx.shadowColor=b.color; ctx.shadowBlur=20;
          ctx.beginPath(); ctx.moveTo(b.x1,b.y1);
          const segs=8; for(let i=1;i<segs;i++){ const px=b.x1+(b.x2-b.x1)*(i/segs)+(Math.random()-.5)*30; const py=b.y1+(b.y2-b.y1)*(i/segs)+(Math.random()-.5)*30; ctx.lineTo(px,py); }
          ctx.lineTo(b.x2,b.y2); ctx.stroke();
          ctx.strokeStyle='#fff'; ctx.lineWidth=1; ctx.stroke(); ctx.restore();
        });

        // rings
        rings.forEach(r=>{
          const a=r.life/r.max; ctx.save(); ctx.globalAlpha=a; ctx.strokeStyle=r.color; ctx.lineWidth=3; ctx.shadowColor=r.color; ctx.shadowBlur=18;
          ctx.beginPath(); ctx.arc(r.x,r.y,r.r,0,Math.PI*2); ctx.stroke(); ctx.restore();
        });

        // flashes
        flashes.forEach(fl=>{
          const a=fl.life/fl.max; const rg=ctx.createRadialGradient(fl.x,fl.y,0,fl.x,fl.y,fl.r);
          rg.addColorStop(0,fl.color); rg.addColorStop(0.4,fl.color+'88'); rg.addColorStop(1,'transparent');
          ctx.save(); ctx.globalAlpha=a*0.8; ctx.fillStyle=rg; ctx.beginPath(); ctx.arc(fl.x,fl.y,fl.r,0,Math.PI*2); ctx.fill(); ctx.restore();
        });

        // fighters
        drawFighter(f1,0); drawFighter(f2,1);

        // particles
        parts.forEach(p=>{ ctx.globalAlpha=Math.max(0,p.life/45); ctx.fillStyle=p.color; ctx.beginPath(); ctx.arc(p.x,p.y,p.r,0,Math.PI*2); ctx.fill(); });
        ctx.globalAlpha=1;

        // floating texts
        texts.forEach(tx=>{ ctx.save(); ctx.globalAlpha=Math.max(0,tx.life/tx.max); ctx.fillStyle=tx.color; ctx.font='900 28px Orbitron'; ctx.textAlign='center'; ctx.shadowColor=tx.color; ctx.shadowBlur=18; ctx.fillText(tx.text,tx.x,tx.y); ctx.restore(); });

        if(over){
          ctx.fillStyle='rgba(0,0,0,0.65)'; ctx.fillRect(0,0,W,H);
          ctx.textAlign='center'; ctx.fillStyle='#ffd166'; ctx.font='900 52px Orbitron';
          ctx.shadowColor='#ff7ad9'; ctx.shadowBlur=30;
          const msg = winner===0 ? 'EMPATE' : (winner===1 ? (f1.name+' GANA') : (f2.name+' GANA'));
          ctx.fillText(msg, W/2, H/2-10);
          ctx.shadowBlur=0;
          ctx.fillStyle='#fff'; ctx.font='18px Space Grotesk';
          ctx.fillText('Cambia personajes o vuelve al planeta', W/2, H/2+40);
        }
        ctx.restore();
      }

      function endFight(w){
        if(over) return;
        over=true; winner=w;
        if(w===0) SFX.lose(); else SFX.win();
        addText(W/2, H/2-80, w===0?'EMPATE':'K.O.', '#ffd166', 90);
        boom(W/2, H/2-40, '#ffd166', true);
        finishGame(w===0 ? 'lose' : 'win');
        const a={...S.achievements()}; a.kombat_played=true; S.achievements(a); persistUser(); renderBadges();
      }

      function loop(ts){
        if(destroyed) return;
        if(!lastTs) lastTs=ts;
        const dt = Math.min(40, ts-lastTs); lastTs=ts;
        update(dt); draw();
        raf=requestAnimationFrame(loop);
      }

      function onDown(e){
        const k=e.key.toLowerCase();
        keys[k]=true;
        if (['arrowup','arrowdown','arrowleft','arrowright',' '].includes(k)) e.preventDefault();
        if(!over){
          if(k==='f') doAttack(f1,'punch');
          if(k==='g') doAttack(f1,'special');
          if(k==='h') doAttack(f1,'super');
          if(k==='l') doAttack(f2,'punch');
          if(k==='k') doAttack(f2,'special');
          if(k==='j') doAttack(f2,'super');
        }
      }
      function onUp(e){ keys[e.key.toLowerCase()]=false; }
      window.addEventListener('keydown',onDown); window.addEventListener('keyup',onUp);

      $('k-back-sel').onclick = ()=>{ destroyFight(); renderSelect(); };
      $('k-bg').onclick = ()=>{ bgIndex=(bgIndex+1)%BG.length; $('k-bg').textContent='Cambiar fondo ('+BG[bgIndex].name+')'; };

      function destroyFight(){ destroyed=true; cancelAnimationFrame(raf); window.removeEventListener('keydown',onDown); window.removeEventListener('keyup',onUp); }
      game = { destroy: destroyFight };
      syncHud();
      raf=requestAnimationFrame(loop);
    }

    // initial
    renderSelect();
    return { destroy(){ if(game && game.destroy) game.destroy(); } };
  }

  // ---------- boot ----------
  window.addEventListener('error', (e) => {
    console.error(e.error || e.message);
    try { toast('Error: ' + (e.message || 'fallo en el juego'), 'warn'); } catch(_) {}
  });
  window.addEventListener('unhandledrejection', (e) => {
    console.error(e.reason);
    try { toast('Error: ' + (e.reason?.message || e.reason || 'fallo'), 'warn'); } catch(_) {}
  });

  function boot() {
    buildStars();
    applyTheme();
    setAuthMode('login');
    showScreen('auth');
  }

  boot();

})();
