{
const { useState, useEffect, useRef, useMemo, useCallback, createContext, useContext } = React;

/* =========================================================
   1) 데이터 로드 (JSON → 100단계 로드맵)
   ========================================================= */
function readJSON(id, fallback) {
  try { return JSON.parse(document.getElementById(id).textContent); } catch (e) { console.error('JSON 오류', id, e); return fallback; }
}
const ROADMAP = readJSON('stage-roadmap', { chapters: [] });
const CONTENT = readJSON('stage-content', []);
const CONTENT_BY_ID = Object.fromEntries(CONTENT.map(s => [s.id, s]));
const STAGES = [];
ROADMAP.chapters.forEach((ch, ci) => ch.stages.forEach((title, si) => {
  const id = ci * 10 + si + 1;
  const c = CONTENT_BY_ID[id];
  STAGES.push({ id, chapter: ci, chapterName: ch.name, title: c ? c.title : title, ready: !!c, level: c ? c.level : Math.min(10, ci + 1) });
}));
CONTENT.forEach(c => { if (!STAGES.find(s => s.id === c.id)) STAGES.push({ id: c.id, chapter: Math.floor((c.id - 1) / 10), chapterName: '추가 스테이지', title: c.title, ready: true, level: c.level || 1 }); });
STAGES.sort((a, b) => a.id - b.id);
const READY = STAGES.filter(s => s.ready);

/* =========================================================
   2) 환경 감지
   ========================================================= */
const UA = navigator.userAgent || '';
const IN_APP = /KAKAOTALK|NAVER|Instagram|FBAN|FBAV|Line\/|DaumApps|everytimeApp|; wv\)/i.test(UA);
const IN_FRAME = (() => { try { return window.self !== window.top; } catch (e) { return true; } })();
const HAS_TTS = 'speechSynthesis' in window;
const CAN_RECORD = !IN_FRAME && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && 'MediaRecorder' in window;

/* =========================================================
   3) 채점 엔진: 대소문자·문장부호 무시, 단어 단위 LCS 비교
   ========================================================= */
const ONES = ['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen'];
const TENS = ['','','twenty','thirty','forty','fifty','sixty','seventy','eighty','ninety'];
function numWords(n) {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : '');
  if (n < 1000) return ONES[Math.floor(n / 100)] + ' hundred' + (n % 100 ? ' ' + numWords(n % 100) : '');
  if (n < 1000000) return numWords(Math.floor(n / 1000)) + ' thousand' + (n % 1000 ? ' ' + numWords(n % 1000) : '');
  return String(n);
}
function normWord(w) {
  return w.toLowerCase().replace(/[’‘`]/g, "'").replace(/[^a-z0-9']/g, '').replace(/^'+|'+$/g, '');
}
function wordTokens(w) {
  const parts = w.replace(/[’‘`]/g, "'").replace(/(\d+):(\d+)/g, '$1 $2').replace(/[-–—/$%]/g, ' ').split(/\s+/);
  const out = [];
  parts.forEach(p => {
    const n = normWord(p);
    if (!n) return;
    if (/^\d+$/.test(n) && +n < 1000000) numWords(+n).split(' ').forEach(x => out.push(x));
    else out.push(n);
  });
  return out;
}
const keyOf = t => t.replace(/'/g, '');
function tokenizeText(s) { return (s || '').split(/\s+/).flatMap(wordTokens); }
// 원문을 화면용 단어 + 정규화 토큰으로 분해
function analyzeTarget(text) {
  const display = text.split(/\s+/).filter(Boolean);
  const tokens = [];
  display.forEach((w, di) => wordTokens(w).forEach(t => tokens.push({ t, di })));
  return { display, tokens };
}
function scoreSpeech(target, spoken) {
  const { display, tokens } = analyzeTarget(target);
  const a = tokens.map(x => keyOf(x.t));
  const b = tokenizeText(spoken).map(keyOf);
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const hit = new Array(n).fill(false);
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { hit[i] = true; i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++;
  }
  const wordOk = display.map((_, di) => { const ts = tokens.map((x, k) => x.di === di ? hit[k] : null).filter(v => v !== null); return ts.length === 0 || ts.every(Boolean); });
  const matched = hit.filter(Boolean).length;
  return { score: n ? Math.round(matched / n * 100) : 0, wordOk, display };
}
// 힌트 모드: 핵심 표현 단어 위치
function keyWordIndexes(text, keys) {
  const { tokens } = analyzeTarget(text);
  const set = new Set();
  (keys || []).forEach(k => {
    const kt = tokenizeText(k).map(keyOf);
    if (!kt.length) return;
    for (let s = 0; s + kt.length <= tokens.length; s++) {
      if (kt.every((t, q) => keyOf(tokens[s + q].t) === t)) { for (let q = 0; q < kt.length; q++) set.add(tokens[s + q].di); }
    }
  });
  return set;
}

/* =========================================================
   4) 음성 합성(TTS)
   ========================================================= */
const TTS = {
  voice: null, voiceURI: '', durs: {},
  // 원어민 발화 시간(초): 실제 재생 시간을 쓰고, 없으면 분당 160단어 기준으로 추정
  refDuration(text) { return this.durs[text + '@1'] || Math.max(0.8, text.split(/\s+/).filter(Boolean).length * 60 / 160); },
  voices() { return HAS_TTS ? speechSynthesis.getVoices().filter(v => /^en(-|_|$)/i.test(v.lang)) : []; },
  pick() {
    const vs = this.voices();
    this.voice = vs.find(v => v.voiceURI === this.voiceURI) || vs.find(v => /en[-_]US/i.test(v.lang) && /Google/i.test(v.name)) || vs.find(v => /en[-_]US/i.test(v.lang)) || vs[0] || null;
  },
  cancel() { if (HAS_TTS) try { speechSynthesis.cancel(); } catch (e) {} },
  speak(text, rate = 1) {
    return new Promise(res => {
      if (!HAS_TTS) { res(); return; }
      this.cancel();
      if (!this.voice) this.pick();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-US'; u.rate = rate; if (this.voice) u.voice = this.voice;
      let done = false, t0 = 0;
      const fin = (ok) => { if (!done) { done = true; if (ok === true && t0) { const d = (performance.now() - t0) / 1000; if (d > 0.3) TTS.durs[text + '@' + rate] = d; } res(); } };
      u.onstart = () => { t0 = performance.now(); };
      u.onend = () => fin(true); u.onerror = () => fin(false);
      setTimeout(fin, text.length * 85 / rate + 2500); // 일부 안드로이드에서 onend 누락 대비
      speechSynthesis.speak(u);
    });
  }
};
if (HAS_TTS) { TTS.pick(); speechSynthesis.onvoiceschanged = () => TTS.pick(); }

/* =========================================================
   5) 음성 인식(STT): 크롬 Web Speech API → (미리보기 화면) Claude 받아쓰기 → 직접 입력
   ========================================================= */
const Speech = (() => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let dict = null, nativeBlocked = false, cur = null;
  const subs = new Set();
  const emit = () => subs.forEach(f => f());
  function wire(d) {
    d.onPartial(({ text }) => cur && cur.kind === 'dict' && cur.partial(text || ''));
    d.onFinal(({ text }) => cur && cur.kind === 'dict' && cur.final(text || ''));
    d.onState(({ state, reason }) => {
      if (!cur || cur.kind !== 'dict') return;
      if (state === 'listening') cur.seen = true;
      else if (state === 'idle' && (cur.seen || cur.stopping)) cur.idle(reason);
    });
  }
  function initDict() {
    try {
      if (dict || !window.claude || !window.claude.use) return;
      window.claude.use('dictation').then(d => { if (d && !dict) { dict = d; wire(d); emit(); } }).catch(() => {});
    } catch (e) {}
  }
  initDict(); setTimeout(initDict, 1200); setTimeout(initDict, 4000);

  function engine() {
    if (SR && !nativeBlocked && !(IN_FRAME && dict)) return 'native';
    if (dict) return 'dictation';
    if (SR && !nativeBlocked) return 'native';
    return 'none';
  }
  function start({ onInterim, onDone }) {
    abort();
    const e = engine();
    if (e === 'native') {
      const r = new SR();
      r.lang = 'en-US'; r.interimResults = true; r.continuous = false; r.maxAlternatives = 1;
      let fin = '', inter = '', err = null, tS = 0, tE = 0, tFirst = 0, tLast = 0;
      const meta = () => { const s = tS || tFirst, e = tE || tLast; return s && e && e > s ? { dur: (e - s) / 1000 + (tE ? 0 : 0.4) } : {}; };
      r.onspeechstart = () => { tS = performance.now(); };
      r.onspeechend = () => { tE = performance.now(); };
      const me = { kind: 'native', stop: () => { try { r.stop(); } catch (x) {} }, abort: () => { me.dead = true; try { r.abort(); } catch (x) {} } };
      r.onresult = ev => {
        fin = ''; inter = ''; const now = performance.now(); if (!tFirst) tFirst = now - 300; tLast = now;
        for (let i = 0; i < ev.results.length; i++) { const t = ev.results[i][0].transcript; if (ev.results[i].isFinal) fin += t + ' '; else inter += t + ' '; }
        if (!me.dead) onInterim((fin + inter).trim());
      };
      r.onerror = ev => {
        err = ev.error;
        if ((err === 'not-allowed' || err === 'service-not-allowed') && IN_FRAME) { nativeBlocked = true; emit(); }
      };
      r.onend = () => { if (cur === me) cur = null; if (!me.dead) onDone((fin + inter).trim(), err, meta()); };
      cur = me;
      try { r.start(); } catch (x) { cur = null; onDone('', 'start-failed'); }
      return;
    }
    if (e === 'dictation') {
      let acc = '', part = '', timer = null, tFirst = 0, tLast = 0;
      const me = { kind: 'dict', seen: false, stopping: false };
      const stamp = () => { const n = performance.now(); if (!tFirst) tFirst = n - 300; tLast = n; };
      const finish = (reason) => {
        clearTimeout(timer); if (cur === me) cur = null; if (me.dead) return; me.dead = true;
        const text = (acc + ' ' + part).trim();
        onDone(text, (reason === 'not_granted') ? 'not-allowed' : (!text ? 'no-speech' : null), tFirst && tLast > tFirst ? { dur: (tLast - tFirst) / 1000 + 0.3 } : {});
      };
      const bump = (ms) => { clearTimeout(timer); timer = setTimeout(() => me.stop(), ms); };
      me.partial = t => { stamp(); part = t; onInterim((acc + ' ' + t).trim()); bump(1600); };
      me.final = t => { stamp(); acc = (acc + ' ' + t).trim(); part = ''; onInterim(acc); bump(1300); };
      me.idle = reason => finish(reason);
      me.stop = () => { me.stopping = true; dict.stop().catch(() => {}).finally(() => setTimeout(() => { if (cur === me) finish(); }, 400)); };
      me.abort = () => { me.dead = true; clearTimeout(timer); try { dict.stop().catch(() => {}); } catch (x) {} };
      cur = me;
      bump(8000);
      let p;
      try { p = dict.start(); } catch (x) { cur = null; onDone('', 'start-failed'); return; }
      Promise.resolve(p).catch(err => { const code = String((err && (err.code || err.message)) || err); finish(/not_granted/.test(code) ? 'not_granted' : 'failed'); });
      return;
    }
    onDone('', 'unsupported');
  }
  function stop() { if (cur) cur.stop(); }
  function abort() { if (cur) { const c = cur; cur = null; c.abort(); } }
  return { start, stop, abort, engine, subscribe: f => { subs.add(f); return () => subs.delete(f); }, get blocked() { return nativeBlocked; }, get listening() { return !!cur; } };
})();

const ERR_MSG = {
  'not-allowed': '마이크 권한이 막혀 있어요. 주소창 왼쪽 자물쇠(또는 ⋮ 메뉴) → 사이트 설정 → 마이크를 "허용"으로 바꿔 주세요.',
  'service-not-allowed': '이 화면에서는 음성 인식이 막혀 있어요. 마이크 버튼을 한 번 더 눌러 주세요.',
  'no-speech': '소리가 들리지 않았어요. 버튼을 누르고 또박또박 말해 보세요.',
  'audio-capture': '마이크를 찾을 수 없어요. 다른 앱이 마이크를 쓰고 있지 않은지 확인해 주세요.',
  'network': '음성 인식 서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.',
  'unsupported': '이 브라우저는 음성 인식을 지원하지 않아요. 안드로이드 크롬으로 열어 주세요. 아래 입력칸으로도 연습할 수 있어요.',
  'start-failed': '음성 인식을 시작하지 못했어요. 잠시 후 다시 눌러 주세요.',
  'failed': '받아쓰기를 시작하지 못했어요. 다시 눌러 주세요.'
};

function useEngine() {
  const [, force] = useState(0);
  useEffect(() => Speech.subscribe(() => force(x => x + 1)), []);
  return Speech.engine();
}

function useListener() {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const [error, setError] = useState(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; Speech.abort(); }, []);
  const start = useCallback((onDone) => {
    setError(null); setInterim(''); setListening(true);
    Speech.start({
      onInterim: t => alive.current && setInterim(t),
      onDone: (text, err, meta) => {
        if (!alive.current) return;
        setListening(false);
        if (!text && (!err || err === 'aborted')) err = 'no-speech';
        if (err && err !== 'aborted') {
          if (err === 'not-allowed' && Speech.blocked) setError('미리보기 화면에서는 다른 방식으로 듣기를 시도할게요. 마이크 버튼을 한 번 더 눌러 주세요.');
          else if (!(err === 'no-speech' && text)) setError(ERR_MSG[err] || ('음성 인식 오류: ' + err));
        }
        onDone(text, err, meta || {});
      }
    });
  }, []);
  const stop = useCallback(() => Speech.stop(), []);
  return { listening, interim, error, start, stop, setError };
}

/* =========================================================
   6) 녹음 (MediaRecorder) — 내 목소리 다시 듣기
   ========================================================= */
const Rec = {
  mr: null, stream: null, chunks: [],
  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    this.chunks = [];
    this.mr = new MediaRecorder(this.stream);
    this.mr.ondataavailable = e => { if (e.data && e.data.size) this.chunks.push(e.data); };
    this.mr.start();
  },
  stop() {
    return new Promise(res => {
      const mr = this.mr;
      if (!mr || mr.state === 'inactive') { res(null); return; }
      mr.onstop = () => {
        const blob = new Blob(this.chunks, { type: mr.mimeType || 'audio/webm' });
        try { this.stream.getTracks().forEach(t => t.stop()); } catch (e) {}
        this.mr = null;
        res(blob.size ? URL.createObjectURL(blob) : null);
      };
      try { mr.stop(); } catch (e) { res(null); }
    });
  }
};
function playUrl(url) { return new Promise(res => { const a = new Audio(url); a.onended = res; a.onerror = res; a.play().catch(res); }); }

/* =========================================================
   7) 저장소 (LocalStorage)
   ========================================================= */
const STORE_KEY = 'malmun-trainer-v1';
const DEFAULT_DATA = { stages: {}, weak: {}, days: [], settings: { target: 85, autoNext: true, record: true, voiceURI: '', clickSound: true } };
function loadData() {
  try { const d = JSON.parse(localStorage.getItem(STORE_KEY)); if (d) return { ...DEFAULT_DATA, ...d, settings: { ...DEFAULT_DATA.settings, ...(d.settings || {}) } }; } catch (e) {}
  return JSON.parse(JSON.stringify(DEFAULT_DATA));
}
const pad = n => String(n).padStart(2, '0');
const dayStr = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function calcStreak(days) {
  const set = new Set(days); const d = new Date(); let s = 0;
  if (!set.has(dayStr(d))) d.setDate(d.getDate() - 1);
  while (set.has(dayStr(d))) { s++; d.setDate(d.getDate() - 1); }
  return s;
}
const Store = createContext(null);
function useStore() { return useContext(Store); }
function stageRec(data, id) { return data.stages[id] || { lines: {}, role: {}, speed: {}, speedBadge: 0 }; }
function stageStats(data, id) {
  const c = CONTENT_BY_ID[id]; const r = stageRec(data, id);
  if (!c) return { shadow: 0, role: 0, speed: 0, best: 0, steps: [false, false, false], badge: 0 };
  const shadow = Math.round(c.lines.reduce((s, _, i) => s + (r.lines[i] || 0), 0) / c.lines.length);
  const role = Math.max(0, ...Object.values(r.role || {}));
  const speed = Math.max(0, ...Object.values(r.speed || {}));
  const steps = [shadow >= 70, !!(r.role && r.role[1] != null && r.role[2] != null), (r.speedBadge || 0) > 0];
  return { shadow, role, speed, best: Math.max(shadow, role, speed), steps, badge: r.speedBadge || 0 };
}

/* =========================================================
   7-2) 클라우드 저장 + 이메일 로그인 (Supabase)
   - config.js 의 supabaseUrl / supabaseAnonKey 가 있으면 켜져요.
   - 로그인하면 휴대폰 기록과 클라우드 기록을 합쳐서(더 높은 점수 우선) 저장해요.
   ========================================================= */
const CFG = window.APP_CONFIG || {};
function mergeData(a, b) {
  if (!b) return a;
  const out = JSON.parse(JSON.stringify(a));
  Object.entries(b.stages || {}).forEach(([id, rb]) => {
    const ra = out.stages[id] || { lines: {}, role: {}, speed: {}, speedBadge: 0 };
    ['lines', 'role', 'speed'].forEach(k => { ra[k] = ra[k] || {}; Object.entries(rb[k] || {}).forEach(([x, v]) => { ra[k][x] = Math.max(ra[k][x] || 0, v || 0); }); });
    ra.speedBadge = Math.max(ra.speedBadge || 0, rb.speedBadge || 0);
    out.stages[id] = ra;
  });
  out.weak = { ...(b.weak || {}), ...(out.weak || {}) };
  out.days = [...new Set([...(out.days || []), ...(b.days || [])])].sort();
  if (b.settings) out.settings = { ...out.settings, ...b.settings };
  return out;
}
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('load ' + src)); document.head.appendChild(s); });
}
const FB_VER = '13.3.0';
const PROVIDER = CFG.firebase && CFG.firebase.apiKey ? 'firebase' : (CFG.supabaseUrl && CFG.supabaseAnonKey ? 'supabase' : null);
const Cloud = (() => {
  let ready = null, sb = null, fbAuth = null, fbDb = null;
  const subs = new Set();
  let state = { available: !IN_FRAME && !!PROVIDER, provider: PROVIDER, user: null, status: 'idle', error: '' };
  const set = p => { state = { ...state, ...p }; subs.forEach(f => f(state)); };
  const sameUser = u => (u && u.id) === (state.user && state.user.id);
  function load() {
    if (ready) return ready;
    if (!state.available) return (ready = Promise.resolve(null));
    if (PROVIDER === 'firebase') {
      const base = `https://cdn.jsdelivr.net/npm/firebase@${FB_VER}/`;
      ready = loadScript(base + 'firebase-app-compat.js')
        .then(() => Promise.all([loadScript(base + 'firebase-auth-compat.js'), loadScript(base + 'firebase-firestore-compat.js')]))
        .then(() => {
          const fb = window.firebase;
          if (!fb.apps.length) fb.initializeApp(CFG.firebase);
          fbAuth = fb.auth(); fbDb = fb.firestore();
          return new Promise(res => {
            let first = true;
            fbAuth.onAuthStateChanged(u => {
              const nu = u ? { id: u.uid, email: u.email, name: u.displayName, photo: u.photoURL } : null;
              if (!sameUser(nu) || first) set({ user: nu });
              if (first) { first = false; res(fbAuth); }
            });
          });
        })
        .catch(e => { set({ error: '클라우드 서비스를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.' }); return null; });
      return ready;
    }
    ready = loadScript('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/dist/umd/supabase.js').then(() => {
      sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit' } });
      const norm = s => s && s.user ? { id: s.user.id, email: s.user.email } : null;
      sb.auth.onAuthStateChange((_e, session) => { const u = norm(session); if (!sameUser(u)) set({ user: u }); });
      return sb.auth.getSession().then(({ data }) => {
        set({ user: norm(data.session) });
        if (location.hash.includes('access_token') || location.hash.includes('error')) history.replaceState(null, '', location.pathname);
        return sb;
      });
    }).catch(e => { set({ error: '클라우드 서비스를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.' }); return null; });
    return ready;
  }
  async function signInGoogle() {
    const c = await load(); if (!c || !fbAuth) throw new Error('클라우드가 준비되지 않았어요.');
    const provider = new window.firebase.auth.GoogleAuthProvider();
    try { await fbAuth.signInWithPopup(provider); }
    catch (e) {
      if (e && /popup-blocked|operation-not-supported/.test(e.code || '')) return fbAuth.signInWithRedirect(provider);
      throw e;
    }
  }
  async function sendCode(email) {
    const c = await load(); if (!sb) throw new Error('클라우드가 준비되지 않았어요.');
    const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname, shouldCreateUser: true } });
    if (error) throw error;
  }
  async function verify(email, token) {
    const c = await load(); if (!sb) throw new Error('클라우드가 준비되지 않았어요.');
    const { error } = await sb.auth.verifyOtp({ email, token, type: 'email' });
    if (error) throw error;
  }
  async function signOut() { await load(); if (fbAuth) await fbAuth.signOut(); if (sb) await sb.auth.signOut(); set({ user: null, status: 'idle' }); }
  async function pull() {
    await load(); if (!state.user) return null;
    if (fbDb) { const snap = await fbDb.collection('progress').doc(state.user.id).get(); return snap.exists ? (snap.data().data || null) : null; }
    const { data, error } = await sb.from('progress').select('data').eq('user_id', state.user.id).maybeSingle();
    if (error) throw error;
    return data ? data.data : null;
  }
  async function push(d) {
    await load(); if (!state.user) return;
    if (fbDb) { await fbDb.collection('progress').doc(state.user.id).set({ data: d, updatedAt: window.firebase.firestore.FieldValue.serverTimestamp() }); return; }
    const { error } = await sb.from('progress').upsert({ user_id: state.user.id, data: d, updated_at: new Date().toISOString() });
    if (error) throw error;
  }
  if (state.available) load();
  return { load, signInGoogle, sendCode, verify, signOut, pull, push, set, get state() { return state; }, subscribe: f => { subs.add(f); return () => subs.delete(f); } };
})();
function useCloud() {
  const [s, setS] = useState(Cloud.state);
  useEffect(() => Cloud.subscribe(setS), []);
  return s;
}
const AUTH_ERR = e => {
  const m = String((e && (e.code || e.message)) || e);
  if (/popup-closed|cancelled-popup/.test(m)) return '로그인 창이 닫혔어요. 다시 눌러 주세요.';
  if (/unauthorized-domain/.test(m)) return '이 주소가 Firebase에 등록되지 않았어요. (Authentication → 설정 → 승인된 도메인)';
  if (/fetch|network/i.test(m)) return '서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.';
  if (/rate|seconds/i.test(m)) return '너무 자주 요청했어요. 1분 뒤에 다시 시도해 주세요.';
  if (/expired|invalid|token/i.test(m)) return '코드가 틀렸거나 만료됐어요. 메일의 최신 코드를 확인해 주세요.';
  if (/email/i.test(m)) return '이메일 주소를 다시 확인해 주세요.';
  return '문제가 생겼어요: ' + m;
};

let installEvt = null; const installSubs = new Set();
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; installSubs.forEach(f => f()); });
function InstallCard() {
  const [, force] = useState(0);
  useEffect(() => { const f = () => force(x => x + 1); installSubs.add(f); return () => installSubs.delete(f); }, []);
  const standalone = window.matchMedia && matchMedia('(display-mode: standalone)').matches;
  if (IN_FRAME || standalone) return null;
  return (
    <section className="bg-brand-50 rounded-3xl p-4 border border-brand-100 flex items-center gap-3">
      <div className="flex-1"><div className="font-black text-[15px]">홈 화면에 앱 추가</div><div className="text-[13px] text-ink-2">{installEvt ? '앱처럼 바로 열 수 있어요.' : '크롬 오른쪽 위 ⋮ 메뉴 → "홈 화면에 추가"를 눌러 주세요.'}</div></div>
      {installEvt && <button onClick={() => { installEvt.prompt(); installEvt.userChoice.finally(() => { installEvt = null; force(x => x + 1); }); }} className="h-11 px-4 rounded-xl bg-brand-500 text-white font-bold">설치</button>}
    </section>
  );
}

function AccountCard() {
  const cloud = useCloud();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const statusText = { idle: '', syncing: '기록 불러오는 중…', saving: '저장 중…', saved: '클라우드에 저장됨', error: '저장 실패 · 잠시 후 다시 시도해요' }[cloud.status];
  if (!cloud.available) return (
    <section className="bg-white rounded-3xl p-4 border border-zinc-100">
      <h2 className="font-black text-[16px] mb-1 flex items-center gap-1.5"><Icon name="user" size={18} />계정</h2>
      <p className="text-[14px] text-ink-2">{IN_FRAME ? '로그인과 클라우드 저장은 정식 앱 주소에서 쓸 수 있어요. 지금은 기록이 이 브라우저에만 저장돼요.' : '클라우드 저장이 아직 설정되지 않았어요. 기록은 이 브라우저에만 저장돼요.'}</p>
    </section>
  );
  if (cloud.user) return (
    <section className="bg-white rounded-3xl p-4 border border-zinc-100 space-y-3">
      <h2 className="font-black text-[16px] flex items-center gap-1.5"><Icon name="user" size={18} />내 계정</h2>
      <div className="flex items-center gap-3">
        {cloud.user.photo ? <img src={cloud.user.photo} alt="" referrerPolicy="no-referrer" className="w-11 h-11 rounded-full" />
          : <span className="w-11 h-11 rounded-full bg-brand-500 text-white grid place-items-center font-en font-bold text-[18px]">{(cloud.user.name || cloud.user.email || '?')[0].toUpperCase()}</span>}
        <div className="flex-1 min-w-0"><div className="font-bold text-[15px] truncate">{cloud.user.name || cloud.user.email}</div>{cloud.user.name && <div className="text-[12px] text-ink-3 truncate">{cloud.user.email}</div>}<div className={`text-[13px] ${cloud.status === 'error' ? 'text-rose-500' : 'text-emerald-600'}`}>{statusText || '로그인됨 · 기록이 자동 저장돼요'}</div></div>
      </div>
      <button onClick={() => Cloud.signOut()} className="w-full h-11 rounded-2xl border border-zinc-200 font-bold text-ink-2">로그아웃</button>
      <p className="text-[12px] text-ink-3">로그아웃해도 이 폰의 기록은 남아 있어요.</p>
    </section>
  );
  if (cloud.provider === 'firebase') return (
    <section className="bg-white rounded-3xl p-4 border border-zinc-100 space-y-3">
      <h2 className="font-black text-[16px] flex items-center gap-1.5"><Icon name="user" size={18} />로그인</h2>
      <p className="text-[14px] text-ink-2">로그인하면 학습 기록이 클라우드에 저장돼서 폰을 바꾸거나 PC에서도 이어서 할 수 있어요.</p>
      <button disabled={busy} onClick={async () => { setBusy(true); setMsg(''); try { await Cloud.signInGoogle(); } catch (err) { setMsg(AUTH_ERR(err)); } setBusy(false); }}
        className="w-full h-12 rounded-2xl border border-zinc-300 bg-white font-bold flex items-center justify-center gap-2 disabled:opacity-50">
        <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>
        {busy ? '로그인 중…' : 'Google 계정으로 로그인'}
      </button>
      {msg && <p className="text-[13px] text-rose-600">{msg}</p>}
      {cloud.error && <Notice tone="error">{cloud.error}</Notice>}
    </section>
  );
  const send = async e => {
    e.preventDefault(); if (busy) return;
    const em = email.trim(); if (!/^\S+@\S+\.\S+$/.test(em)) { setMsg('이메일 주소를 다시 확인해 주세요.'); return; }
    setBusy(true); setMsg('');
    try { await Cloud.sendCode(em); setSent(true); setMsg('메일을 보냈어요! 메일의 6자리 코드를 입력하거나 로그인 링크를 눌러 주세요.'); }
    catch (err) { setMsg(AUTH_ERR(err)); }
    setBusy(false);
  };
  const check = async e => {
    e.preventDefault(); if (busy) return;
    setBusy(true); setMsg('');
    try { await Cloud.verify(email.trim(), code.trim()); setMsg(''); }
    catch (err) { setMsg(AUTH_ERR(err)); }
    setBusy(false);
  };
  return (
    <section className="bg-white rounded-3xl p-4 border border-zinc-100 space-y-3">
      <h2 className="font-black text-[16px] flex items-center gap-1.5"><Icon name="user" size={18} />로그인</h2>
      <p className="text-[14px] text-ink-2">로그인하면 학습 기록이 클라우드에 저장돼서 폰을 바꾸거나 PC에서도 이어서 할 수 있어요. 비밀번호 없이 이메일로 로그인해요.</p>
      <form onSubmit={send} className="flex gap-2">
        <input type="email" inputMode="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="이메일 주소" className="flex-1 h-12 rounded-xl border border-zinc-300 px-3 text-[16px]" />
        <button disabled={busy} className="h-12 px-4 rounded-xl bg-ink text-white font-bold whitespace-nowrap disabled:opacity-50">{sent ? '다시 받기' : '코드 받기'}</button>
      </form>
      {sent && <form onSubmit={check} className="flex gap-2 pop">
        <input inputMode="numeric" autoComplete="one-time-code" maxLength={10} value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} placeholder="메일로 받은 코드" className="flex-1 h-12 rounded-xl border border-zinc-300 px-3 text-[18px] font-en tracking-widest" />
        <button disabled={busy || code.length < 6} className="h-12 px-4 rounded-xl bg-brand-500 text-white font-bold disabled:opacity-50">로그인</button>
      </form>}
      {msg && <p className="text-[13px] text-ink-2">{msg}</p>}
      {cloud.error && <Notice tone="error">{cloud.error}</Notice>}
    </section>
  );
}

/* =========================================================
   8) 아이콘 (Lucide 아이콘 경로)
   ========================================================= */
const ICONS = {
  map: '<polygon points="3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21"/><line x1="9" x2="9" y1="3" y2="18"/><line x1="15" x2="15" y1="6" y2="21"/>',
  book: '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
  layers: '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  mic: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  volume: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
  left: '<path d="m15 18-6-6 6-6"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  reset: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  flame: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
  trophy: '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>',
  star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  zap: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  timer: '<line x1="10" x2="14" y1="2" y2="2"/><line x1="12" x2="15" y1="14" y2="11"/><circle cx="12" cy="14" r="8"/>',
  headphones: '<path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"/>',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  repeat: '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  calendar: '<rect width="18" height="18" x="3" y="4" rx="2"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h18"/>',
  target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
  sparkle: '<path d="M12 3l1.9 5.8L20 10l-6.1 1.2L12 17l-1.9-5.8L4 10l6.1-1.2z"/>',
  turtle: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'
};
function Icon({ name, size = 20, className = '', fill = 'none', stroke = 2 }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill={fill} stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true" dangerouslySetInnerHTML={{ __html: ICONS[name] || '' }} />;
}

/* =========================================================
   9) 공용 UI 조각
   ========================================================= */
const Confetti = (() => {
  let fireFn = () => {};
  function Layer() {
    const ref = useRef(null);
    useEffect(() => {
      const cv = ref.current, ctx = cv.getContext('2d'); let parts = [], raf = 0;
      const colors = ['#FF5A36', '#FFC23D', '#2F6BFF', '#18B26B', '#FF8FB1'];
      const loop = () => {
        ctx.clearRect(0, 0, cv.width, cv.height);
        parts.forEach(p => { p.vy += 0.12; p.x += p.vx; p.y += p.vy; p.r += p.vr; ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); ctx.restore(); });
        parts = parts.filter(p => p.y < cv.height + 30);
        if (parts.length) raf = requestAnimationFrame(loop); else ctx.clearRect(0, 0, cv.width, cv.height);
      };
      fireFn = () => {
        if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        cv.width = innerWidth; cv.height = innerHeight;
        for (let i = 0; i < 140; i++) parts.push({ x: innerWidth / 2 + (Math.random() - .5) * 80, y: innerHeight * 0.4, vx: (Math.random() - .5) * 13, vy: -Math.random() * 11 - 4, w: 6 + Math.random() * 6, h: 8 + Math.random() * 8, r: Math.random() * 6, vr: (Math.random() - .5) * .4, c: colors[i % colors.length] });
        cancelAnimationFrame(raf); loop();
      };
      return () => cancelAnimationFrame(raf);
    }, []);
    return <canvas ref={ref} className="fixed inset-0 pointer-events-none z-50" style={{ width: '100%', height: '100%' }} />;
  }
  return { Layer, fire: () => fireFn() };
})();

function MicButton({ listening, onClick, disabled, size = 'lg', label, bare }) {
  const dim = size === 'lg' ? 'w-20 h-20' : 'w-14 h-14';
  if (bare) return (
    <button onClick={onClick} disabled={disabled} aria-label={listening ? '듣기 멈추기' : '말하기 시작'}
      className={`relative shrink-0 w-[72px] h-[72px] rounded-full flex items-center justify-center text-white shadow-lg transition active:scale-95 ${disabled ? 'bg-zinc-300' : listening ? 'bg-brand-600' : 'bg-brand-500'}`}>
      {listening && <><span className="ring" /><span className="ring d2" /><span className="ring d3" /></>}
      <span className="relative"><Icon name={listening ? 'stop' : 'mic'} size={30} fill={listening ? 'currentColor' : 'none'} /></span>
    </button>
  );
  return (
    <div className="flex flex-col items-center gap-2">
      <button onClick={onClick} disabled={disabled} aria-label={listening ? '듣기 멈추기' : '말하기 시작'}
        className={`relative ${dim} rounded-full flex items-center justify-center text-white shadow-lg transition active:scale-95 ${disabled ? 'bg-zinc-300' : listening ? 'bg-brand-600' : 'bg-brand-500'}`}>
        {listening && <><span className="ring" /><span className="ring d2" /><span className="ring d3" /></>}
        <span className="relative"><Icon name={listening ? 'stop' : 'mic'} size={size === 'lg' ? 32 : 24} fill={listening ? 'currentColor' : 'none'} /></span>
      </button>
      {listening ? <div className="wave h-6 flex items-center" aria-label="음성 입력 중">{[0, 1, 2, 3, 4, 5, 6].map(i => <span key={i} style={{ animationDelay: `${i * 0.11}s` }} />)}</div>
        : <div className="text-[13px] text-ink-3 h-6 flex items-center">{label || '눌러서 말하기'}</div>}
    </div>
  );
}

function Gauge({ score, target }) {
  const color = score >= 90 ? 'bg-emerald-500' : score >= target ? 'bg-sky2' : score >= 50 ? 'bg-amber-400' : 'bg-rose-500';
  return (
    <div>
      <div className="flex items-end justify-between mb-1.5">
        <span className="text-[13px] text-ink-2 font-medium">일치율 <span className="text-ink-3 font-normal">· 목표 {target}%</span></span>
        <span className="font-en font-extrabold text-[28px] leading-none">{score}<span className="text-base">%</span></span>
      </div>
      <div className="relative h-3.5 rounded-full bg-zinc-100 overflow-hidden">
        <div className={`h-full rounded-full ${color} transition-all duration-700 ease-out`} style={{ width: `${score}%` }} />
        <div className="absolute top-0 bottom-0 w-0.5 bg-ink/40" style={{ left: `${target}%` }} title="목표" />
      </div>
    </div>
  );
}

function WordDiff({ text, result, hideSet, mode = 'full', className = '' }) {
  const words = text.split(/\s+/).filter(Boolean);
  return (
    <p className={`font-en leading-snug ${className}`}>
      {words.map((w, i) => {
        let cls = 'text-ink'; let shown = w;
        if (result) cls = result.wordOk[i] ? 'text-emerald-600' : 'text-rose-500 underline decoration-2 underline-offset-4';
        else if (mode === 'hint' && hideSet && hideSet.has(i)) { const core = w.replace(/[^A-Za-z']/g, ''); shown = w.replace(core, core[0] + '_'.repeat(Math.max(2, core.length - 1))); cls = 'text-brand-600'; }
        return <span key={i} className={cls}>{shown}{i < words.length - 1 ? ' ' : ''}</span>;
      })}
    </p>
  );
}

function Chip({ active, onClick, children, className = '' }) {
  return <button onClick={onClick} className={`h-10 px-3.5 rounded-full text-[14px] font-medium border whitespace-nowrap transition ${active ? 'bg-ink text-white border-ink' : 'bg-white text-ink-2 border-zinc-200'} ${className}`}>{children}</button>;
}

function Toggle({ on, onChange, label, desc }) {
  return (
    <button onClick={() => onChange(!on)} className="w-full flex items-center justify-between gap-3 py-3 text-left" role="switch" aria-checked={on}>
      <span><span className="block text-[15px] font-medium">{label}</span>{desc && <span className="block text-[13px] text-ink-3">{desc}</span>}</span>
      <span className={`shrink-0 w-12 h-7 rounded-full p-1 transition ${on ? 'bg-brand-500' : 'bg-zinc-300'}`}><span className={`block w-5 h-5 rounded-full bg-white shadow transition ${on ? 'translate-x-5' : ''}`} /></span>
    </button>
  );
}

function Notice({ tone = 'warn', children }) {
  const c = tone === 'warn' ? 'bg-amber-50 border-amber-200 text-amber-900' : tone === 'error' ? 'bg-rose-50 border-rose-200 text-rose-900' : 'bg-sky-50 border-sky-200 text-sky-900';
  return <div className={`flex gap-2 items-start border rounded-2xl px-3.5 py-3 text-[14px] leading-relaxed ${c}`}><Icon name="alert" size={18} className="shrink-0 mt-0.5" /><div>{children}</div></div>;
}

function EnvBanner() {
  const engine = useEngine();
  const [copied, setCopied] = useState(false);
  if (IN_APP) return (
    <Notice tone="error">
      카카오톡·네이버 같은 앱 안의 브라우저에서는 마이크와 음성 인식이 잘 안 돼요. 오른쪽 위 메뉴에서 <b>"다른 브라우저로 열기 → Chrome"</b>을 눌러 주세요.
      <button className="mt-2 flex items-center gap-1 font-bold underline" onClick={() => { navigator.clipboard && navigator.clipboard.writeText(location.href).then(() => setCopied(true)).catch(() => {}); }}><Icon name="copy" size={16} />{copied ? '주소 복사됨' : '주소 복사하기'}</button>
    </Notice>
  );
  if (engine === 'none') return <Notice tone="warn">이 브라우저는 음성 인식을 지원하지 않아요. <b>안드로이드 Chrome</b>에서 가장 잘 동작해요. 그동안은 직접 입력으로 연습할 수 있어요.</Notice>;
  return null;
}

/* 직접 입력 대체 (음성 인식 미지원 시) */
function TypeFallback({ onSubmit }) {
  const [v, setV] = useState('');
  return (
    <form className="flex gap-2 w-full" onSubmit={e => { e.preventDefault(); if (v.trim()) { onSubmit(v.trim()); setV(''); } }}>
      <input value={v} onChange={e => setV(e.target.value)} placeholder="영어로 입력해 보세요" className="flex-1 h-11 rounded-xl border border-zinc-300 px-3 text-[16px]" />
      <button className="h-11 px-4 rounded-xl bg-ink text-white font-bold">확인</button>
    </form>
  );
}

/* =========================================================
   10) Step 1. 쉐도잉
   ========================================================= */
// 말하기 속도 일치율: 원어민 발화 시간과 내 발화 시간 비교
function speedMatch(text, dur) {
  if (!dur) return null;
  const ref = TTS.refDuration(text);
  const ratio = dur / ref;
  const pct = Math.round(Math.max(0, Math.min(100, 100 - Math.abs(ratio - 1) * 100)));
  const label = ratio > 1.15 ? '조금 느려요. 원어민처럼 이어서 말해 보세요' : ratio < 0.85 ? '조금 빨라요. 또박또박 말해 보세요' : '원어민과 속도가 비슷해요';
  return { pct, ref, dur, label };
}
function SpeedRow({ sp }) {
  if (!sp) return null;
  return (
    <div className="mt-2.5">
      <div className="flex items-end justify-between mb-1.5">
        <span className="text-[13px] text-ink-2 font-medium flex items-center gap-1"><Icon name="timer" size={14} />속도 일치율</span>
        <span className="font-en font-extrabold text-[22px] leading-none">{sp.pct}<span className="text-sm">%</span></span>
      </div>
      <div className="h-2.5 rounded-full bg-zinc-100 overflow-hidden"><div className={`h-full rounded-full transition-all duration-700 ${sp.pct >= 80 ? 'bg-emerald-500' : sp.pct >= 60 ? 'bg-amber-400' : 'bg-rose-500'}`} style={{ width: `${sp.pct}%` }} /></div>
      <div className="flex justify-between text-[12px] text-ink-3 mt-1"><span>원어민 {sp.ref.toFixed(1)}초 · 나 {sp.dur.toFixed(1)}초</span><span>{sp.label}</span></div>
    </div>
  );
}

function Shadowing({ stage, onGoNext }) {
  const { data, update, touchDay } = useStore();
  const S = data.settings;
  const [idx, setIdx] = useState(0);
  const [result, setResult] = useState(null);
  const [heard, setHeard] = useState('');
  const [recUrl, setRecUrl] = useState(null);
  const [recNote, setRecNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [speed, setSpeed] = useState(null);
  const [advNote, setAdvNote] = useState('');
  const L = useListener();
  const engine = useEngine();
  const line = stage.lines[idx];
  const rec = stageRec(data, stage.id);
  const timer = useRef(null);
  const recording = useRef(false);

  useEffect(() => { setResult(null); setHeard(''); setRecUrl(null); setSpeed(null); setAdvNote(''); L.setError(null); clearTimeout(timer.current); }, [idx, stage.id]);
  useEffect(() => () => { clearTimeout(timer.current); TTS.cancel(); }, []);

  const grade = (text, meta = {}) => {
    setHeard(text);
    if (!text) { setResult(null); setSpeed(null); setAdvNote(''); return; }
    const r = scoreSpeech(line.en, text);
    setResult(r); setSpeed(speedMatch(line.en, meta.dur)); touchDay();
    update(d => { const s = d.stages[stage.id] = stageRec(d, stage.id); s.lines[idx] = Math.max(s.lines[idx] || 0, r.score); });
    if (r.score >= 90) Confetti.fire();
    const last = idx >= stage.lines.length - 1;
    if (S.autoNext && r.score >= S.target && !last) { setAdvNote('목표 달성! 잠시 후 다음 문장으로 넘어가요.'); timer.current = setTimeout(() => setIdx(i => i + 1), 2500); }
    else if (S.autoNext && !last) setAdvNote(`목표 ${S.target}%에 못 미쳐서 이 문장에 머물러요. 다시 말하거나 오른쪽 화살표로 넘어가세요.`);
    else setAdvNote('');
  };

  const onMic = () => {
    if (L.listening) { L.stop(); return; }
    TTS.cancel(); setResult(null); setHeard('');
    const wantRec = S.record && CAN_RECORD && engine === 'native';
    L.start(async (text, err, meta) => {
      const hadRec = recording.current;
      if (recording.current) { recording.current = false; const u = await Rec.stop(); if (u) setRecUrl(u); }
      // 일부 안드로이드 기기는 녹음 중이면 음성 인식이 아무것도 못 들어요 → 녹음을 끄고 안내
      if (hadRec && (!text || err === 'audio-capture')) {
        update(d => { d.settings.record = false; });
        setRecNote('이 기기에서는 녹음과 음성 인식을 동시에 하면 인식이 안 돼서 "내 목소리 녹음"을 껐어요. 마이크를 다시 눌러 말해 보세요. (마이페이지에서 다시 켤 수 있어요)');
        L.setError(null);
      }
      grade(text, meta);
    });
    if (wantRec) { recording.current = true; Rec.start().catch(() => { recording.current = false; }); }
  };

  const listen = async (rate) => { if (busy) return; setBusy(true); await TTS.speak(line.en, rate); setBusy(false); };
  const compare = async () => { if (busy) return; setBusy(true); await TTS.speak(line.en, 1); await new Promise(r => setTimeout(r, 300)); await playUrl(recUrl); setBusy(false); };

  const done = idx === stage.lines.length - 1 && result;
  const avg = stageStats(data, stage.id).shadow;
  const resultRef = useRef(null);
  useEffect(() => { if ((result || L.error || L.listening) && resultRef.current) resultRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, [result, L.error, L.listening]);
  const sideBtn = 'flex-1 h-14 rounded-2xl bg-white border border-zinc-200 flex flex-col items-center justify-center text-[12px] font-medium text-ink-2 active:bg-zinc-50';

  return (
    <div className="space-y-3">
      {/* 1. 영어 문장 */}
      <div className="bg-white rounded-3xl px-4 py-4 shadow-sm border border-zinc-100">
        <div className="flex items-center gap-2 mb-2">
          <span className={`w-6 h-6 rounded-full grid place-items-center text-[12px] font-bold text-white ${line.speaker === 'A' ? 'bg-sky2' : 'bg-brand-500'}`}>{line.speaker}</span>
          <span className="text-[12px] text-ink-3">{stage.roles[line.speaker]} · {idx + 1}/{stage.lines.length}</span>
          <div className="ml-auto flex gap-0.5">{stage.lines.map((_, i) => <span key={i} className={`w-3 h-1.5 rounded-full ${i === idx ? 'bg-brand-500' : (rec.lines[i] || 0) >= S.target ? 'bg-emerald-400' : (rec.lines[i] != null ? 'bg-amber-300' : 'bg-zinc-200')}`} />)}</div>
        </div>
        <WordDiff text={line.en} result={result} className="text-[22px] font-bold" />
        <p className="text-[14px] text-ink-2 mt-1.5">{line.ko}</p>
      </div>

      {/* 2. 듣기 · 마이크 · 천천히 */}
      <div className="flex items-center gap-3">
        <button onClick={() => listen(1)} className={sideBtn}><Icon name="volume" size={18} />원어민 듣기</button>
        {engine === 'none' ? null : <MicButton bare listening={L.listening} onClick={onMic} />}
        <button onClick={() => listen(0.7)} className={sideBtn}><Icon name="turtle" size={18} />천천히 듣기</button>
      </div>
      {engine === 'none' && <TypeFallback onSubmit={grade} />}

      {/* 3. 결과: 일치율 · 속도 · 인식된 문장 */}
      <div ref={resultRef} className="space-y-2">
        {(L.listening || heard) && <p className="text-center text-[14px] text-ink-2">{L.listening ? (L.interim || '듣는 중…') : <><span className="text-ink-3">인식: </span>{heard}</>}</p>}
        {L.error && <Notice tone="error">{L.error}</Notice>}
        {recNote && <Notice tone="info">{recNote}</Notice>}
        {result && <div className="pop bg-white rounded-3xl px-4 py-3.5 shadow-sm border border-zinc-100">
          <Gauge score={result.score} target={S.target} />
          <SpeedRow sp={speed} />
          <p className="text-center text-[14px] font-bold mt-2.5">{result.score >= 90 ? '완벽해요! 원어민 같아요!' : result.score >= S.target ? '좋아요! 목표 달성' : result.score >= 50 ? '거의 다 왔어요. 빨간 단어를 다시 들어 보세요' : '천천히 듣고 다시 해 봐요'}</p>
          {advNote && <p className="text-center text-[12px] text-ink-3 mt-1">{advNote}</p>}
          {recUrl && <div className="grid grid-cols-2 gap-2 mt-3">
            <button onClick={() => playUrl(recUrl)} className="h-10 rounded-xl bg-brand-50 text-brand-700 font-bold flex items-center justify-center gap-1.5 text-[14px]"><Icon name="play" size={15} />내 목소리</button>
            <button onClick={compare} className="h-10 rounded-xl bg-ink text-white font-bold flex items-center justify-center gap-1.5 text-[14px]"><Icon name="headphones" size={15} />번갈아 듣기</button>
          </div>}
        </div>}
      </div>

      {/* 4. 이동 */}
      <div className="flex items-center gap-2">
        <button onClick={() => setIdx(i => Math.max(0, i - 1))} disabled={idx === 0} className="h-11 w-11 rounded-2xl bg-white border border-zinc-200 grid place-items-center disabled:opacity-40" aria-label="이전 문장"><Icon name="left" /></button>
        <button onClick={() => update(d => { d.settings.autoNext = !d.settings.autoNext; })} className={`flex-1 h-11 rounded-2xl border text-[13px] font-medium ${S.autoNext ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-white border-zinc-200 text-ink-2'}`}>
          자동 넘김 {S.autoNext ? 'ON' : 'OFF'} · {S.target}% 이상
        </button>
        <button onClick={() => setIdx(i => Math.min(stage.lines.length - 1, i + 1))} disabled={idx === stage.lines.length - 1} className="h-11 w-11 rounded-2xl bg-white border border-zinc-200 grid place-items-center disabled:opacity-40" aria-label="다음 문장"><Icon name="right" /></button>
      </div>

      {done && <div className="pop bg-ink text-white rounded-3xl p-5">
        <div className="text-[13px] text-white/60">쉐도잉 평균 일치율</div>
        <div className="font-en font-extrabold text-[40px] leading-tight">{avg}%</div>
        <p className="text-[14px] text-white/80 mb-3">{avg >= 70 ? '1단계 통과! 이제 역할극으로 대화를 몸에 익혀요.' : '70% 이상이면 1단계 통과예요. 점수가 낮은 문장을 다시 해 보세요.'}</p>
        <button onClick={onGoNext} className="w-full h-12 rounded-2xl bg-brand-500 font-bold">Step 2 역할극 하러 가기</button>
      </div>}
    </div>
  );
}

/* =========================================================
   11) 대화 진행기 (Step 2 역할극 / Step 3 스피드 공용)
   ========================================================= */
function DialogueRunner({ stage, userRole, rate = 1, timeLimit = 0, blind = 'full', mode = 'role', onFinish, onExit }) {
  const { data, touchDay } = useStore();
  const S = data.settings;
  const lines = stage.lines;
  const [idx, setIdx] = useState(0);
  const [phase, setPhase] = useState('ai');
  const [results, setResults] = useState({});
  const [heard, setHeard] = useState('');
  const [deadline, setDeadline] = useState(null);
  const [left, setLeft] = useState(timeLimit);
  const L = useListener();
  const engine = useEngine();
  const listRef = useRef(null);
  const listeningRef = useRef(false);
  const advTimer = useRef(null);
  const finished = useRef(false);
  listeningRef.current = L.listening;

  useEffect(() => () => { TTS.cancel(); clearTimeout(advTimer.current); }, []);
  useEffect(() => { listRef.current && listRef.current.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' }); }, [idx, phase, results]);

  useEffect(() => {
    if (idx >= lines.length) {
      if (finished.current) return; finished.current = true;
      setPhase('done');
      const vals = lines.map((l, i) => l.speaker === userRole ? (results[i] ? results[i].score : 0) : null).filter(v => v !== null);
      const avg = Math.round(vals.reduce((a, b) => a + b, 0) / (vals.length || 1));
      const timeouts = Object.values(results).filter(r => r.timeout).length;
      onFinish && onFinish(avg, timeouts);
      return;
    }
    const line = lines[idx]; let cancelled = false;
    setHeard('');
    if (line.speaker !== userRole) {
      setPhase('ai');
      TTS.speak(line.en, rate).then(() => { if (!cancelled) advTimer.current = setTimeout(() => !cancelled && setIdx(i => i + 1), 350); });
    } else {
      setPhase('user');
      if (timeLimit) { setLeft(timeLimit); setDeadline(Date.now() + timeLimit * 1000); }
    }
    return () => { cancelled = true; };
  }, [idx]);

  useEffect(() => {
    if (!deadline) return;
    const t = setInterval(() => {
      const l = Math.max(0, (deadline - Date.now()) / 1000);
      setLeft(l);
      if (l <= 0) {
        clearInterval(t); setDeadline(null);
        if (listeningRef.current) L.stop();
        else { setResults(r => ({ ...r, [idx]: { score: 0, wordOk: [], timeout: true } })); setPhase('scored'); advTimer.current = setTimeout(() => setIdx(i => i + 1), 1200); }
      }
    }, 100);
    return () => clearInterval(t);
  }, [deadline]);

  const grade = (text) => {
    setHeard(text);
    if (!text) { if (mode === 'speed' && !deadline) { setResults(r => ({ ...r, [idx]: { score: 0, wordOk: [], timeout: true } })); setPhase('scored'); advTimer.current = setTimeout(() => setIdx(i => i + 1), 1200); } return; }
    setDeadline(null);
    const r = scoreSpeech(lines[idx].en, text);
    touchDay();
    setResults(prev => ({ ...prev, [idx]: r }));
    setPhase('scored');
    if (r.score >= 90) Confetti.fire();
    if (mode === 'speed' || (S.autoNext && r.score >= S.target)) advTimer.current = setTimeout(() => setIdx(i => i + 1), mode === 'speed' ? 900 : 1500);
  };
  const onMic = () => { if (L.listening) { L.stop(); return; } TTS.cancel(); L.start(text => grade(text)); };
  const retry = () => { clearTimeout(advTimer.current); setResults(r => { const n = { ...r }; delete n[idx]; return n; }); setPhase('user'); setHeard(''); };
  const next = () => { clearTimeout(advTimer.current); setIdx(i => i + 1); };

  const shown = lines.slice(0, Math.min(idx + 1, lines.length));
  const prevAi = idx > 0 && idx < lines.length && lines[idx - 1].speaker !== userRole ? lines[idx - 1] : null;
  const hideSets = useMemo(() => lines.map(l => keyWordIndexes(l.en, l.keys)), [stage.id]);

  return (
    <div className="flex flex-col gap-3">
      <div ref={listRef} className="bg-white rounded-3xl border border-zinc-100 shadow-sm p-3 space-y-3 max-h-[46vh] overflow-y-auto">
        {shown.map((l, i) => {
          const mine = l.speaker === userRole; const r = results[i]; const active = i === idx;
          return (
            <div key={i} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
              <div className={`max-w-[86%] rounded-2xl px-3.5 py-2.5 ${mine ? 'bg-brand-50 border border-brand-100' : 'bg-zinc-100'} ${active ? 'ring-2 ring-offset-1 ' + (mine ? 'ring-brand-500' : 'ring-sky2') : ''}`}>
                <div className="text-[11px] text-ink-3 mb-0.5 flex items-center gap-1">
                  <span>{l.speaker} · {stage.roles[l.speaker]}{mine ? ' (나)' : ' (AI)'}</span>
                  {(!mine || r) && phase !== 'ai' && <button onClick={() => { if (L.listening) return; TTS.speak(l.en, mine ? 1 : rate); }} aria-label="이 대사 다시 듣기" className="ml-auto -my-1 w-8 h-8 rounded-full grid place-items-center text-sky2 active:bg-white"><Icon name="volume" size={16} /></button>}
                </div>
                {mine && blind === 'none' && !r ? <p className="text-[16px] font-bold text-ink-3 tracking-widest">{l.en.split(/\s+/).map(() => '＿').join(' ')}</p>
                  : mine && blind === 'ko' && !r ? <p className="text-[16px] font-bold text-ink">{l.ko}</p>
                  : <WordDiff text={l.en} result={mine && r && !r.timeout ? r : null} mode={mine ? blind : 'full'} hideSet={hideSets[i]} className="text-[17px] font-semibold" />}
                {((blind !== 'ko' && blind !== 'none') || !mine || r) && <p className="text-[13px] text-ink-3 mt-0.5">{l.ko}</p>}
                {mine && r && <div className={`text-[12px] font-bold mt-1 ${r.timeout ? 'text-rose-500' : r.score >= S.target ? 'text-emerald-600' : 'text-amber-600'}`}>{r.timeout ? '시간 초과' : `일치율 ${r.score}%`}</div>}
              </div>
            </div>
          );
        })}
      </div>

      {phase !== 'done' && <div className="bg-white rounded-3xl border border-zinc-100 shadow-sm p-4 space-y-3">
        {phase === 'ai' && <div className="flex items-center justify-center gap-2 text-ink-2 h-20"><span className="wave flex items-center">{[0, 1, 2, 3, 4].map(i => <span key={i} style={{ animationDelay: `${i * 0.12}s`, background: '#2F6BFF' }} />)}</span><span className="text-[15px]">AI가 말하는 중 ({rate}x)</span></div>}
        {(phase === 'user' || phase === 'scored') && <>
          {timeLimit > 0 && phase === 'user' && <div>
            <div className="flex justify-between text-[13px] mb-1"><span className="flex items-center gap-1 text-ink-2"><Icon name="timer" size={15} />남은 시간</span><b className={`font-en ${left < 2 ? 'text-rose-500' : ''}`}>{left.toFixed(1)}초</b></div>
            <div className="h-2 rounded-full bg-zinc-100 overflow-hidden"><div className={`h-full ${left < 2 ? 'bg-rose-500' : 'bg-brand-500'}`} style={{ width: `${(left / timeLimit) * 100}%`, transition: 'width .1s linear' }} /></div>
          </div>}
          {phase === 'user' && !L.listening && <div className={`grid gap-2 ${prevAi ? 'grid-cols-2' : 'grid-cols-1'}`}>
            {prevAi && <button onClick={() => TTS.speak(prevAi.en, rate)} className="h-11 rounded-xl bg-sky-50 text-sky2 font-bold flex items-center justify-center gap-1.5 text-[14px]"><Icon name="repeat" size={16} />상대 대사 듣기</button>}
            <button onClick={() => TTS.speak(lines[idx].en, mode === 'speed' ? rate : 1)} className="h-11 rounded-xl bg-brand-50 text-brand-700 font-bold flex items-center justify-center gap-1.5 text-[14px]"><Icon name="volume" size={16} />내 대사 듣기</button>
          </div>}
          <div className="flex justify-center">
            {engine === 'none' ? <TypeFallback onSubmit={grade} /> : phase === 'user' ? <MicButton listening={L.listening} onClick={onMic} label="내 차례! 눌러서 말하기" /> : null}
          </div>
          {(L.listening || heard) && <p className="text-center text-[14px] text-ink-2">{L.listening ? (L.interim || '듣는 중…') : `인식: ${heard}`}</p>}
          {L.error && <Notice tone="error">{L.error}</Notice>}
          {phase === 'scored' && mode === 'role' && <div className="grid grid-cols-2 gap-2">
            <button onClick={retry} className="h-12 rounded-2xl bg-white border border-zinc-200 font-bold flex items-center justify-center gap-1.5"><Icon name="reset" size={17} />다시 말하기</button>
            <button onClick={next} className="h-12 rounded-2xl bg-ink text-white font-bold flex items-center justify-center gap-1.5">다음<Icon name="right" size={17} /></button>
          </div>}
        </>}
      </div>}

      <button onClick={() => { TTS.cancel(); Speech.abort(); onExit && onExit(); }} className="text-[14px] text-ink-3 underline self-center py-2">그만하고 설정으로</button>
    </div>
  );
}

/* =========================================================
   12) Step 2. 역할극
   ========================================================= */
const BLINDS = [['full', '전체 대본'], ['hint', '빈칸 힌트'], ['ko', '한글만'], ['none', '모두 가리기']];
function RolePlay({ stage, onGoNext }) {
  const { data, update } = useStore();
  const [round, setRound] = useState(1);
  const [blind, setBlind] = useState('full');
  const [run, setRun] = useState(0);
  const [summary, setSummary] = useState(null);
  const rec = stageRec(data, stage.id);
  const userRole = round === 1 ? 'B' : 'A';
  const finish = (avg) => {
    update(d => { const s = d.stages[stage.id] = stageRec(d, stage.id); s.role = s.role || {}; s.role[round] = Math.max(s.role[round] || 0, avg); });
    setSummary({ avg, round }); setRun(0);
    if (avg >= 85) Confetti.fire();
  };
  return (
    <div className="space-y-4">
      <div className="bg-white rounded-3xl p-4 border border-zinc-100 shadow-sm space-y-3">
        <div className="text-[13px] font-bold text-ink-2">회차 선택</div>
        <div className="grid grid-cols-2 gap-2">
          {[1, 2].map(n => <button key={n} onClick={() => { setRound(n); setRun(0); setSummary(null); }} disabled={!!run}
            className={`rounded-2xl p-3 text-left border ${round === n ? 'border-brand-500 bg-brand-50' : 'border-zinc-200 bg-white'}`}>
            <div className="font-bold text-[15px]">{n}회차 {rec.role && rec.role[n] != null && <span className="font-en text-emerald-600 text-[13px]">· {rec.role[n]}%</span>}</div>
            <div className="text-[12px] text-ink-3">AI {n === 1 ? 'A' : 'B'}({stage.roles[n === 1 ? 'A' : 'B']}) · 나 {n === 1 ? 'B' : 'A'}({stage.roles[n === 1 ? 'B' : 'A']})</div>
          </button>)}
        </div>
        <div className="text-[13px] font-bold text-ink-2 pt-1 flex items-center gap-1"><Icon name="eye" size={15} />대본 가리기 (진행 중에도 바꿀 수 있어요)</div>
        <div className="flex gap-2 overflow-x-auto noscroll">{BLINDS.map(([k, l]) => <Chip key={k} active={blind === k} onClick={() => setBlind(k)}>{l}</Chip>)}</div>
      </div>

      {run ? <DialogueRunner key={run} stage={stage} userRole={userRole} blind={blind} mode="role" onFinish={finish} onExit={() => setRun(0)} />
        : <>
          {summary && <div className="pop bg-ink text-white rounded-3xl p-5">
            <div className="text-[13px] text-white/60">{summary.round}회차 평균 일치율</div>
            <div className="font-en font-extrabold text-[40px] leading-tight">{summary.avg}%</div>
            <p className="text-[14px] text-white/80 mb-3">{summary.round === 1 ? '이제 역할을 바꿔서 A의 대사를 말해 볼까요?' : '두 역할 모두 완료! 스피드 챌린지로 반사 속도를 높여요.'}</p>
            {summary.round === 1 ? <button onClick={() => { setRound(2); setSummary(null); setRun(Date.now()); }} className="w-full h-12 rounded-2xl bg-brand-500 font-bold flex items-center justify-center gap-2"><Icon name="repeat" size={18} />역할 바꿔서 2회차 시작</button>
              : <button onClick={onGoNext} className="w-full h-12 rounded-2xl bg-brand-500 font-bold">Step 3 스피드 챌린지</button>}
          </div>}
          <button onClick={() => { setSummary(null); setRun(Date.now()); }} className="w-full h-14 rounded-2xl bg-brand-500 text-white font-bold text-[16px] flex items-center justify-center gap-2 shadow"><Icon name="play" size={18} fill="currentColor" />{round}회차 역할극 시작</button>
          <p className="text-[13px] text-ink-3 text-center">AI가 먼저 말하면, 내 차례에 마이크를 눌러 대사를 말해요.</p>
        </>}
    </div>
  );
}

/* =========================================================
   13) Step 3. 스피드 챌린지
   ========================================================= */
const SPEEDS = [{ r: 0.8, t: 10 }, { r: 1.0, t: 8 }, { r: 1.2, t: 6 }, { r: 1.5, t: 5 }];
function SpeedChallenge({ stage }) {
  const { data, update } = useStore();
  const rec = stageRec(data, stage.id);
  const [sp, setSp] = useState(() => SPEEDS.find(s => s.r > (rec.speedBadge || 0)) || SPEEDS[3]);
  const [role, setRole] = useState('B');
  const [run, setRun] = useState(0);
  const [summary, setSummary] = useState(null);
  const finish = (avg, timeouts) => {
    const cleared = avg >= 70;
    update(d => { const s = d.stages[stage.id] = stageRec(d, stage.id); s.speed = s.speed || {}; s.speed[sp.r] = Math.max(s.speed[sp.r] || 0, avg); if (cleared) s.speedBadge = Math.max(s.speedBadge || 0, sp.r); });
    setSummary({ avg, timeouts, cleared, r: sp.r }); setRun(0);
    if (cleared) Confetti.fire();
  };
  const nextSp = SPEEDS.find(s => s.r > sp.r);
  return (
    <div className="space-y-4">
      <div className="bg-white rounded-3xl p-4 border border-zinc-100 shadow-sm space-y-3">
        <div className="text-[13px] font-bold text-ink-2 flex items-center gap-1"><Icon name="zap" size={15} />AI 재생 속도 · 응답 제한 시간</div>
        <div className="grid grid-cols-4 gap-2">
          {SPEEDS.map(s => {
            const got = (rec.speedBadge || 0) >= s.r;
            return <button key={s.r} disabled={!!run} onClick={() => setSp(s)} className={`rounded-2xl py-2.5 border text-center ${sp.r === s.r ? 'border-brand-500 bg-brand-50' : 'border-zinc-200 bg-white'}`}>
              <div className="font-en font-extrabold text-[18px]">{s.r.toFixed(1)}x</div>
              <div className="text-[11px] text-ink-3">{s.t}초</div>
              {got && <Icon name="check" size={14} className="mx-auto text-emerald-600" />}
            </button>;
          })}
        </div>
        <div className="text-[13px] font-bold text-ink-2">내 역할</div>
        <div className="flex gap-2">{['A', 'B'].map(r => <Chip key={r} active={role === r} onClick={() => !run && setRole(r)}>{r} · {stage.roles[r]}</Chip>)}</div>
      </div>
      {run ? <DialogueRunner key={run} stage={stage} userRole={role} rate={sp.r} timeLimit={sp.t} blind="ko" mode="speed" onFinish={finish} onExit={() => setRun(0)} />
        : <>
          {summary && <div className={`pop rounded-3xl p-5 ${summary.cleared ? 'bg-ink text-white' : 'bg-white border border-zinc-200'}`}>
            <div className={`text-[13px] ${summary.cleared ? 'text-white/60' : 'text-ink-3'}`}>{summary.r.toFixed(1)}x 결과 · 시간 초과 {summary.timeouts}회</div>
            <div className="font-en font-extrabold text-[40px] leading-tight">{summary.avg}%</div>
            <p className={`text-[14px] mb-3 ${summary.cleared ? 'text-white/80' : 'text-ink-2'}`}>{summary.cleared ? `${summary.r.toFixed(1)}x 클리어! 배지를 얻었어요.` : '평균 70% 이상이면 클리어예요. 한 번 더!'}</p>
            {summary.cleared && nextSp && <button onClick={() => { setSp(nextSp); setSummary(null); }} className="w-full h-12 rounded-2xl bg-brand-500 text-white font-bold">{nextSp.r.toFixed(1)}x 도전하기</button>}
            {summary.cleared && !nextSp && <div className="flex items-center gap-2 font-bold"><Icon name="trophy" />1.5x 마스터 달성!</div>}
          </div>}
          <button onClick={() => { setSummary(null); setRun(Date.now()); }} className="w-full h-14 rounded-2xl bg-brand-500 text-white font-bold text-[16px] flex items-center justify-center gap-2 shadow"><Icon name="zap" size={18} fill="currentColor" />{sp.r.toFixed(1)}x 챌린지 시작</button>
          <p className="text-[13px] text-ink-3 text-center">한글 뜻만 보고 {sp.t}초 안에 영어로 말해요. 고민하지 말고 바로!</p>
        </>}
    </div>
  );
}

/* =========================================================
   14) 학습하기 탭
   ========================================================= */
const STEPS = [['shadow', '따라하기', 'mic'], ['role', '역할극', 'users'], ['speed', '스피드', 'zap']];
function StudyTab({ stageId, setStageId, step, setStep }) {
  const { data } = useStore();
  const stage = CONTENT_BY_ID[stageId] || CONTENT[0];
  const st = stageStats(data, stage.id);
  const [picker, setPicker] = useState(false);
  useEffect(() => { TTS.cancel(); }, [step, stageId]);
  return (
    <div className="space-y-3">
      <button onClick={() => setPicker(p => !p)} className="w-full text-left bg-ink text-white rounded-2xl px-4 py-2.5 flex items-center gap-3">
        <span className="w-10 h-10 rounded-full bg-brand-500 grid place-items-center font-en font-extrabold text-[16px] shrink-0">{pad(stage.id)}</span>
        <span className="flex-1 min-w-0">
          <span className="block text-[16px] font-black leading-tight truncate">{stage.title}</span>
          <span className="block font-en text-white/60 text-[12px] truncate">Lv.{stage.level} · {stage.titleEn}</span>
        </span>
        <span className="text-[12px] text-white/70 underline shrink-0">바꾸기</span>
      </button>
      {picker && <p className="text-[13px] text-ink-2 px-1">{stage.situation}</p>}
      {picker && <div className="bg-white rounded-3xl border border-zinc-100 p-2 pop max-h-[60vh] overflow-y-auto">
        {CONTENT.map(s => <button key={s.id} onClick={() => { setStageId(s.id); setPicker(false); setStep('shadow'); }} className={`w-full flex items-center gap-3 p-3 rounded-2xl text-left ${s.id === stage.id ? 'bg-brand-50' : ''}`}>
          <span className="font-en font-bold w-8 text-ink-3">{pad(s.id)}</span><span className="flex-1 font-medium">{s.title}</span><span className="font-en text-[13px] text-ink-3">{stageStats(data, s.id).best}%</span>
        </button>)}
      </div>}
      <div className="grid grid-cols-3 gap-1.5 bg-white rounded-2xl p-1 border border-zinc-100">
        {STEPS.map(([k, l, ic], i) => <button key={k} onClick={() => setStep(k)} className={`h-10 rounded-xl flex items-center justify-center gap-1.5 text-[14px] font-bold transition ${step === k ? 'bg-brand-500 text-white' : 'text-ink-2'}`}>
          {st.steps[i] ? <Icon name="check" size={16} /> : <Icon name={ic} size={16} />}<span>{i + 1}. {l}</span>
        </button>)}
      </div>
      <EnvBanner />
      {step === 'shadow' && <Shadowing key={'s' + stage.id} stage={stage} onGoNext={() => setStep('role')} />}
      {step === 'role' && <RolePlay key={'r' + stage.id} stage={stage} onGoNext={() => setStep('speed')} />}
      {step === 'speed' && <SpeedChallenge key={'p' + stage.id} stage={stage} />}
    </div>
  );
}

/* =========================================================
   15) 로드맵 탭
   ========================================================= */
function RoadmapTab({ openStage }) {
  const { data } = useStore();
  const streak = calcStreak(data.days);
  const statsAll = STAGES.map(s => ({ s, st: stageStats(data, s.id) }));
  const cleared = statsAll.filter(x => x.st.steps.every(Boolean)).length;
  const next = statsAll.find(x => x.s.ready && !x.st.steps.every(Boolean)) || statsAll[0];
  const chapters = ROADMAP.chapters.map((c, ci) => ({ name: c.name, items: statsAll.filter(x => x.s.chapter === ci) }));
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3">
        <div className="bg-white rounded-3xl p-4 border border-zinc-100">
          <div className="flex items-center gap-1 text-[13px] text-ink-3"><Icon name="flame" size={16} className="text-brand-500" />연속 학습</div>
          <div className="font-en font-extrabold text-[34px] leading-tight">{streak}<span className="text-[16px] font-sans font-bold ml-1">일</span></div>
        </div>
        <div className="bg-white rounded-3xl p-4 border border-zinc-100">
          <div className="flex items-center gap-1 text-[13px] text-ink-3"><Icon name="target" size={16} className="text-sky2" />전체 진행률</div>
          <div className="font-en font-extrabold text-[34px] leading-tight">{cleared}<span className="text-[16px] text-ink-3">/{STAGES.length}</span></div>
          <div className="h-1.5 rounded-full bg-zinc-100 mt-1"><div className="h-full rounded-full bg-sky2" style={{ width: `${cleared / STAGES.length * 100}%` }} /></div>
        </div>
      </div>
      <button onClick={() => openStage(next.s.id)} className="w-full text-left bg-brand-500 text-white rounded-3xl p-5 flex items-center gap-4 shadow">
        <div className="flex-1"><div className="text-[12px] text-white/80">오늘의 추천 스테이지</div><div className="text-[20px] font-black leading-tight">{next.s.id}. {next.s.title}</div>
          <div className="text-[13px] text-white/80 mt-1">3단계 중 {next.st.steps.filter(Boolean).length}단계 완료</div></div>
        <span className="w-12 h-12 rounded-full bg-white text-brand-600 grid place-items-center shrink-0"><Icon name="play" fill="currentColor" /></span>
      </button>
      {chapters.map((ch, ci) => (
        <section key={ci}>
          <div className="flex items-baseline justify-between mb-2 px-1">
            <h2 className="text-[17px] font-black">Chapter {ci + 1}. {ch.name}</h2>
            <span className="text-[12px] text-ink-3 font-en">{ch.items.filter(x => x.st.steps.every(Boolean)).length}/{ch.items.length}</span>
          </div>
          <div className="bg-white rounded-3xl border border-zinc-100 p-2">
            {ch.items.map(({ s, st }, i) => {
              const all = st.steps.every(Boolean);
              return (
                <button key={s.id} onClick={() => s.ready && openStage(s.id)} disabled={!s.ready} className="w-full flex items-center gap-3 p-2.5 rounded-2xl text-left relative">
                  {i < ch.items.length - 1 && <span className="absolute left-[30px] top-[52px] w-0.5 h-[22px] bg-zinc-200" />}
                  <span className={`w-10 h-10 rounded-full grid place-items-center font-en font-bold text-[15px] shrink-0 ${all ? 'bg-emerald-500 text-white' : s.ready ? 'bg-brand-50 text-brand-700 border-2 border-brand-200' : 'bg-zinc-100 text-zinc-400'}`}>
                    {all ? <Icon name="check" size={18} /> : s.ready ? s.id : <Icon name="lock" size={16} />}
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className={`block text-[15px] font-bold truncate ${s.ready ? '' : 'text-zinc-400'}`}>{s.title}</span>
                    {s.ready ? <span className="flex items-center gap-1.5 mt-1">
                      {st.steps.map((ok, k) => <span key={k} className={`h-1.5 w-6 rounded-full ${ok ? 'bg-emerald-500' : 'bg-zinc-200'}`} />)}
                      {st.badge > 0 && <span className="text-[11px] font-bold text-brand-700 bg-brand-50 px-1.5 rounded ml-1">{st.badge.toFixed(1)}x</span>}
                    </span> : <span className="block text-[12px] text-zinc-400">대본 준비 중</span>}
                  </span>
                  {s.ready && <span className="font-en font-bold text-[15px] text-ink-2 w-12 text-right">{st.best}%</span>}
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

/* =========================================================
   16) 단어장 탭
   ========================================================= */
const ALL_VOCAB = CONTENT.flatMap(s => (s.vocab || []).map(v => ({ ...v, stageId: s.id, key: s.id + '::' + v.word })));
function VocabTab() {
  const { data, update, touchDay } = useStore();
  const [stageF, setStageF] = useState('all');
  const [weakOnly, setWeakOnly] = useState(false);
  const [i, setI] = useState(0);
  const [flip, setFlip] = useState(false);
  const [test, setTest] = useState(null);
  const [showEx, setShowEx] = useState(false);
  const advTimer = useRef(null);
  const L = useListener();
  const engine = useEngine();
  const list = ALL_VOCAB.filter(v => (stageF === 'all' || v.stageId === stageF) && (!weakOnly || data.weak[v.key]));
  const v = list[Math.min(i, list.length - 1)];
  useEffect(() => { setI(0); }, [stageF, weakOnly]);
  useEffect(() => { setFlip(false); setTest(null); setShowEx(false); clearTimeout(advTimer.current); }, [i, stageF, weakOnly]);
  useEffect(() => () => clearTimeout(advTimer.current), []);
  const target = v ? v.word.replace(/~/g, ' ').replace(/\(.*?\)/g, '') : '';
  const grade = text => {
    if (!text || !v) { setTest({ text, score: 0 }); return; }
    const r = scoreSpeech(target, text); touchDay();
    setTest({ text, ...r });
    update(d => { if (r.score >= 80) delete d.weak[v.key]; else d.weak[v.key] = true; });
    if (r.score >= 80) { Tap.success(); Confetti.fire(); }
    // 통과하면 자동으로 다음 카드 (취약 단어 보기에서는 통과한 카드가 목록에서 빠지므로 같은 위치 유지)
    if (data.settings.autoNext && r.score >= 80) advTimer.current = setTimeout(() => { if (weakOnly) { setTest(null); setFlip(false); setShowEx(false); } else setI(x => Math.min(list.length - 1, x + 1)); }, 1600);
  };
  const onMic = () => { if (L.listening) { L.stop(); return; } TTS.cancel(); setTest(null); L.start(grade); };
  const weakCount = Object.keys(data.weak).length;
  return (
    <div className="space-y-4">
      <div className="flex gap-2 overflow-x-auto noscroll -mx-1 px-1">
        <Chip active={!weakOnly} onClick={() => setWeakOnly(false)}>전체 단어</Chip>
        <Chip active={weakOnly} onClick={() => setWeakOnly(true)}><span className="flex items-center gap-1"><Icon name="star" size={14} fill={weakOnly ? 'currentColor' : 'none'} />취약 단어 {weakCount}</span></Chip>
      </div>
      <label className="sr-only" htmlFor="vstage">스테이지 선택</label>
      <select id="vstage" value={stageF} onChange={e => setStageF(e.target.value === 'all' ? 'all' : +e.target.value)} className="w-full h-11 rounded-xl border border-zinc-300 px-3 text-[16px] bg-white">
        <option value="all">모든 스테이지 ({ALL_VOCAB.length}개 단어)</option>
        {CONTENT.map(s => <option key={s.id} value={s.id}>{s.id}. {s.title}</option>)}
      </select>
      {!v ? <div className="bg-white rounded-3xl p-8 text-center border border-zinc-100">
        <Icon name="sparkle" size={32} className="mx-auto text-brand-500" />
        <p className="font-bold mt-2">{weakOnly ? '취약 단어가 없어요!' : '단어가 없어요'}</p>
        <p className="text-[14px] text-ink-3 mt-1">{weakOnly ? '발음 테스트에서 80% 미만이거나 별표한 단어가 여기에 모여요.' : '다른 스테이지를 골라 보세요.'}</p>
      </div> : <>
        <div className="text-[13px] text-ink-3 flex justify-between"><span>{Math.min(i, list.length - 1) + 1} / {list.length}</span><span>스테이지 {v.stageId} · 카드를 눌러 뒤집기</span></div>
        <div className="flip h-64" onClick={() => setFlip(f => !f)}>
          <div className={`flip-in ${flip ? 'on' : ''}`}>
            <div className="face bg-white rounded-3xl border border-zinc-100 shadow-sm p-6 flex flex-col items-center justify-center text-center">
              <div className="text-[12px] text-ink-3 mb-2">English</div>
              <div className="font-en font-extrabold text-[32px] leading-tight text-balance">{v.word}</div>
              {test && test.wordOk && <WordDiff text={target} result={test} className="text-[16px] mt-3" />}
            </div>
            <div className="face back bg-ink text-white rounded-3xl p-6 flex flex-col justify-center">
              <div className="text-[12px] text-white/50 mb-1">뜻</div>
              <div className="text-[20px] font-black leading-snug">{v.meaning}</div>
              <div className="text-[12px] text-white/50 mt-4 mb-1">예문</div>
              <div className="font-en text-[17px] font-semibold">{v.example}</div>
              <div className="text-[14px] text-white/70 mt-1">{v.exampleKo}</div>
            </div>
          </div>
        </div>
        {showEx && <div className="pop bg-white rounded-2xl border border-zinc-100 p-4">
          <div className="text-[12px] text-ink-3 mb-1">예문</div>
          <p className="font-en text-[18px] font-semibold leading-snug">{v.example}</p>
          <p className="text-[14px] text-ink-2 mt-1">{v.exampleKo}</p>
        </div>}
        <div className="grid grid-cols-4 gap-2">
          <button onClick={() => TTS.speak(target)} className="h-12 rounded-2xl bg-white border border-zinc-200 flex items-center justify-center gap-1.5 text-[14px] font-medium"><Icon name="volume" size={17} />단어</button>
          <button onClick={() => TTS.speak(v.example)} className="h-12 rounded-2xl bg-white border border-zinc-200 flex items-center justify-center gap-1.5 text-[14px] font-medium"><Icon name="volume" size={17} />예문</button>
          <button onClick={() => setShowEx(s => !s)} aria-pressed={showEx} className={`h-12 rounded-2xl border flex items-center justify-center gap-1.5 text-[14px] font-medium ${showEx ? 'bg-ink text-white border-ink' : 'bg-white border-zinc-200'}`}><Icon name="eye" size={17} />{showEx ? '닫기' : '보기'}</button>
          <button onClick={() => update(d => { if (d.weak[v.key]) delete d.weak[v.key]; else d.weak[v.key] = true; })} className={`h-12 rounded-2xl border flex items-center justify-center gap-1.5 text-[14px] font-medium ${data.weak[v.key] ? 'bg-amber-50 border-amber-300 text-amber-800' : 'bg-white border-zinc-200'}`}>
            <Icon name="star" size={17} fill={data.weak[v.key] ? 'currentColor' : 'none'} />{data.weak[v.key] ? '취약' : '체크'}
          </button>
        </div>
        <div className="bg-white rounded-3xl border border-zinc-100 p-4 space-y-3">
          <div className="text-[13px] font-bold text-ink-2 text-center">발음 테스트 · 80% 이상이면 통과{data.settings.autoNext ? ' · 통과하면 다음 카드로' : ''}</div>
          <div className="flex justify-center">{engine === 'none' ? <TypeFallback onSubmit={grade} /> : <MicButton size="sm" listening={L.listening} onClick={onMic} label="단어를 말해 보세요" />}</div>
          {L.listening && <p className="text-center text-[14px] text-ink-2">{L.interim || '듣는 중…'}</p>}
          {L.error && <Notice tone="error">{L.error}</Notice>}
          {test && <div className={`pop text-center rounded-2xl py-2.5 font-bold ${test.score >= 80 ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-600'}`}>
            {test.score >= 80 ? `통과! ${test.score}% · 잘했어요!` : `${test.score}% · 취약 단어에 담았어요`}{test.text && <span className="block text-[12px] font-normal text-ink-3">인식: {test.text}</span>}
          </div>}
        </div>
        <div className="flex gap-2">
          <button onClick={() => setI(x => Math.max(0, x - 1))} className="flex-1 h-12 rounded-2xl bg-white border border-zinc-200 font-bold flex items-center justify-center gap-1"><Icon name="left" size={18} />이전</button>
          <button onClick={() => setI(x => Math.min(list.length - 1, x + 1))} className="flex-1 h-12 rounded-2xl bg-ink text-white font-bold flex items-center justify-center gap-1">다음<Icon name="right" size={18} /></button>
        </div>
      </>}
    </div>
  );
}

/* =========================================================
   17) 마이페이지 탭
   ========================================================= */
function MyTab() {
  const { data, update, reset } = useStore();
  const cloudUser = useCloud().user;
  const engine = useEngine();
  const [confirm, setConfirm] = useState(false);
  const [voices, setVoices] = useState(TTS.voices());
  const [micTest, setMicTest] = useState('');
  const L = useListener();
  useEffect(() => { if (!HAS_TTS) return; const f = () => setVoices(TTS.voices()); speechSynthesis.addEventListener('voiceschanged', f); const t = setTimeout(f, 800); return () => { speechSynthesis.removeEventListener('voiceschanged', f); clearTimeout(t); }; }, []);
  const S = data.settings;
  const stats = READY.map(s => ({ s, st: stageStats(data, s.id) }));
  const tried = stats.filter(x => x.st.best > 0);
  const avg = tried.length ? Math.round(tried.reduce((a, x) => a + x.st.best, 0) / tried.length) : 0;
  const masters = stats.filter(x => x.st.badge > 0);
  const tiles = [['flame', '연속 학습일', calcStreak(data.days) + '일'], ['calendar', '총 학습일', data.days.length + '일'], ['target', '평균 최고 일치율', avg + '%'], ['trophy', '완주 스테이지', stats.filter(x => x.st.steps.every(Boolean)).length + '개']];
  const engineLabel = { native: 'Chrome 음성 인식 (정상)', dictation: 'Claude 받아쓰기 (미리보기 모드)', none: '지원 안 됨 · 직접 입력' }[engine];
  return (
    <div className="space-y-5">
      <AccountCard />
      <InstallCard />
      <div className="grid grid-cols-2 gap-3">
        {tiles.map(([ic, l, v]) => <div key={l} className="bg-white rounded-3xl p-4 border border-zinc-100">
          <div className="flex items-center gap-1 text-[13px] text-ink-3"><Icon name={ic} size={15} className="text-brand-500" />{l}</div>
          <div className="font-en font-extrabold text-[28px] leading-tight">{v}</div>
        </div>)}
      </div>

      <section className="bg-white rounded-3xl p-4 border border-zinc-100">
        <h2 className="font-black text-[16px] mb-2">스피드 배지</h2>
        {masters.length === 0 ? <p className="text-[14px] text-ink-3">스피드 챌린지를 클리어하면 배지가 생겨요.</p>
          : <div className="flex flex-wrap gap-2">{masters.map(({ s, st }) => <span key={s.id} className={`px-3 py-1.5 rounded-full text-[13px] font-bold ${st.badge >= 1.5 ? 'bg-ink text-white' : 'bg-brand-50 text-brand-700'}`}>{s.id}. {s.title} · {st.badge.toFixed(1)}x{st.badge >= 1.5 ? ' 마스터' : ''}</span>)}</div>}
        <div className="mt-4 space-y-2">
          {tried.length === 0 && <p className="text-[13px] text-ink-3">아직 학습한 스테이지가 없어요. 학습하면 스테이지별 최고 일치율이 여기에 쌓여요.</p>}
          {tried.map(({ s, st }) => <div key={s.id} className="flex items-center gap-2 text-[13px]">
            <span className="w-28 truncate text-ink-2">{s.id}. {s.title}</span>
            <div className="flex-1 h-2 rounded-full bg-zinc-100"><div className="h-full rounded-full bg-brand-500" style={{ width: `${st.best}%` }} /></div>
            <span className="font-en font-bold w-10 text-right">{st.best}%</span>
          </div>)}
        </div>
      </section>

      <section className="bg-white rounded-3xl p-4 border border-zinc-100">
        <h2 className="font-black text-[16px] mb-1">학습 설정</h2>
        <div className="py-3">
          <div className="flex justify-between text-[15px] font-medium"><span>목표 일치율</span><b className="font-en">{S.target}%</b></div>
          <input type="range" min="60" max="95" step="5" value={S.target} onChange={e => update(d => { d.settings.target = +e.target.value; })} className="w-full accent-[#FF5A36] h-8" />
        </div>
        <div className="divide-y divide-zinc-100">
          <Toggle on={S.autoNext} onChange={v => update(d => { d.settings.autoNext = v; })} label="목표 달성 시 자동으로 다음 문장" />
          <Toggle on={S.clickSound !== false} onChange={v => update(d => { d.settings.clickSound = v; })} label="버튼 효과음·진동" desc="버튼을 누를 때 작은 '톡' 소리와 짧은 진동이 나요." />
          <Toggle on={S.record} onChange={v => update(d => { d.settings.record = v; })} label="내 목소리 녹음" desc="일부 기기는 녹음과 음성 인식을 동시에 못 해요. 인식이 안 되면 꺼 보세요." />
        </div>
        {voices.length > 0 && <div className="pt-3">
          <label className="text-[15px] font-medium" htmlFor="voice">원어민 목소리</label>
          <select id="voice" value={S.voiceURI} onChange={e => { const u = e.target.value; update(d => { d.settings.voiceURI = u; }); TTS.voiceURI = u; TTS.pick(); TTS.speak('Hi! Let\'s practice English together.'); }} className="mt-1 w-full h-11 rounded-xl border border-zinc-300 px-2 text-[16px] bg-white">
            <option value="">자동 선택 (미국 영어)</option>
            {voices.map(v => <option key={v.voiceURI} value={v.voiceURI}>{v.name} ({v.lang})</option>)}
          </select>
        </div>}
      </section>

      <section className="bg-white rounded-3xl p-4 border border-zinc-100 space-y-3">
        <h2 className="font-black text-[16px]">기기 점검</h2>
        <ul className="text-[14px] space-y-1.5">
          <li className="flex justify-between gap-2"><span className="text-ink-2">음성 인식</span><b className="text-right">{engineLabel}</b></li>
          <li className="flex justify-between gap-2"><span className="text-ink-2">원어민 음성(TTS)</span><b>{HAS_TTS ? `사용 가능 · 영어 음성 ${voices.length}개` : '지원 안 됨'}</b></li>
          <li className="flex justify-between gap-2"><span className="text-ink-2">녹음(MediaRecorder)</span><b>{CAN_RECORD ? '사용 가능' : '이 화면에선 막힘'}</b></li>
          <li className="flex justify-between gap-2"><span className="text-ink-2">브라우저</span><b>{IN_APP ? '인앱 브라우저 (Chrome 권장)' : 'OK'}</b></li>
        </ul>
        <div className="flex items-center gap-3">
          <MicButton size="sm" listening={L.listening} disabled={engine === 'none'} onClick={() => { if (L.listening) { L.stop(); return; } setMicTest(''); L.start(t => setMicTest(t || '(인식된 말이 없어요)')); }} label="마이크 테스트" />
          <p className="text-[14px] text-ink-2 flex-1">{L.listening ? (L.interim || '"Hello, nice to meet you" 라고 말해 보세요') : micTest || '버튼을 누르고 아무 영어 문장이나 말해 보세요.'}</p>
        </div>
        {L.error && <Notice tone="error">{L.error}</Notice>}
      </section>

      <section className="bg-white rounded-3xl p-4 border border-zinc-100">
        {!confirm ? <button onClick={() => setConfirm(true)} className="w-full h-12 rounded-2xl border border-rose-200 text-rose-600 font-bold flex items-center justify-center gap-2"><Icon name="trash" size={17} />학습 기록 초기화</button>
          : <div className="space-y-2"><p className="text-[14px] text-center">모든 점수·배지·연속 학습일이 지워져요. 정말 초기화할까요?</p>
            <div className="grid grid-cols-2 gap-2"><button onClick={() => setConfirm(false)} className="h-12 rounded-2xl border border-zinc-200 font-bold">취소</button><button onClick={() => { reset(); setConfirm(false); }} className="h-12 rounded-2xl bg-rose-500 text-white font-bold">초기화</button></div></div>}
      </section>
      <p className="text-[12px] text-ink-3 text-center">{cloudUser ? '기록은 이 폰과 클라우드에 함께 저장돼요.' : '기록은 이 휴대폰의 브라우저에 저장돼요. 로그인하면 클라우드에도 저장돼요.'}</p>
    </div>
  );
}

/* =========================================================
   18) 앱 셸 + 하단 탭
   ========================================================= */
const TABS = [['roadmap', '로드맵', 'map'], ['study', '학습하기', 'book'], ['vocab', '단어장', 'layers'], ['my', '마이페이지', 'user']];
const TITLES = { roadmap: '나의 로드맵', study: '학습하기', vocab: '단어장', my: '마이페이지' };
function App() {
  const [data, setData] = useState(loadData);
  const [tab, setTab] = useState('roadmap');
  const [stageId, setStageId] = useState(1);
  const [step, setStep] = useState('shadow');
  useEffect(() => { try { localStorage.setItem(STORE_KEY, JSON.stringify(data)); } catch (e) {} }, [data]);
  // 클라우드 동기화: 로그인 직후 합치기 → 이후 변경될 때마다 저장
  const cloud = useCloud();
  const synced = useRef(null);
  const pushTimer = useRef(null);
  const latest = useRef(data); latest.current = data;
  useEffect(() => {
    const u = cloud.user;
    if (!u) { synced.current = null; return; }
    if (synced.current === u.id) return;
    Cloud.set({ status: 'syncing' });
    Cloud.pull().then(remote => {
      const merged = mergeData(latest.current, remote);
      synced.current = u.id;
      setData(merged);
      return Cloud.push(merged);
    }).then(() => Cloud.set({ status: 'saved' })).catch(() => { synced.current = u.id; Cloud.set({ status: 'error' }); });
  }, [cloud.user && cloud.user.id]);
  useEffect(() => {
    if (!cloud.user || synced.current !== cloud.user.id) return;
    clearTimeout(pushTimer.current);
    pushTimer.current = setTimeout(() => {
      Cloud.set({ status: 'saving' });
      Cloud.push(latest.current).then(() => Cloud.set({ status: 'saved' })).catch(() => Cloud.set({ status: 'error' }));
    }, 1500);
  }, [data]);
  useEffect(() => { TTS.voiceURI = data.settings.voiceURI || ''; TTS.pick(); }, []);
  useEffect(() => { Tap.set(data.settings.clickSound); }, [data.settings.clickSound]);
  useEffect(() => { TTS.cancel(); Speech.abort(); window.scrollTo(0, 0); }, [tab]);
  const update = useCallback(fn => setData(d => { const n = JSON.parse(JSON.stringify(d)); fn(n); return n; }), []);
  const touchDay = useCallback(() => update(d => { const t = dayStr(new Date()); if (!d.days.includes(t)) d.days.push(t); }), [update]);
  const reset = useCallback(() => setData(JSON.parse(JSON.stringify({ ...DEFAULT_DATA, settings: data.settings }))), [data.settings]);
  const store = useMemo(() => ({ data, update, touchDay, reset }), [data, update, touchDay, reset]);
  const openStage = id => { setStageId(id); setStep('shadow'); setTab('study'); };
  const streak = calcStreak(data.days);
  return (
    <Store.Provider value={store}>
      <Confetti.Layer />
      <div className="max-w-md mx-auto min-h-screen bg-[#F4F2EF] relative">
        <header className="safe-t sticky top-0 z-30 bg-[#F4F2EF]/90 backdrop-blur border-b border-black/5">
          <div className="h-14 px-4 flex items-center justify-between">
            <h1 className="text-[20px] font-black tracking-tight">{TITLES[tab]}</h1>
            <span className="flex items-center gap-1 bg-white rounded-full pl-2 pr-3 h-8 text-[14px] font-bold border border-zinc-100"><Icon name="flame" size={16} className="text-brand-500" fill={streak ? '#FF5A36' : 'none'} />{streak}일</span>
          </div>
        </header>
        <main className="px-4 pt-4 pb-28">
          {tab === 'roadmap' && <RoadmapTab openStage={openStage} />}
          {tab === 'study' && <StudyTab stageId={stageId} setStageId={setStageId} step={step} setStep={setStep} />}
          {tab === 'vocab' && <VocabTab />}
          {tab === 'my' && <MyTab />}
        </main>
        <nav className="fixed bottom-0 inset-x-0 z-40 bg-white border-t border-zinc-200 safe-b">
          <div className="max-w-md mx-auto grid grid-cols-4">
            {TABS.map(([k, l, ic]) => <button key={k} onClick={() => setTab(k)} className={`h-16 flex flex-col items-center justify-center gap-1 text-[12px] font-bold ${tab === k ? 'text-brand-600' : 'text-ink-3'}`} aria-current={tab === k ? 'page' : undefined}>
              <Icon name={ic} size={22} stroke={tab === k ? 2.4 : 2} />{l}
            </button>)}
          </div>
        </nav>
      </div>
    </Store.Provider>
  );
}

// 버튼 누름 효과: 아주 작은 '톡' 소리 + 짧은 진동. 마이크로 듣는 중이거나 원어민 음성이 나오는 중에는 울리지 않아요.
const Tap = (() => {
  let ctx = null; let on = true;
  function play() {
    try {
      if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state === 'suspended') ctx.resume();
      const t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(880, t); o.frequency.exponentialRampToValueAtTime(520, t + 0.05);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.05, t + 0.006); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
      o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 0.08);
    } catch (e) {}
  }
  document.addEventListener('pointerdown', e => {
    if (!on) return;
    const b = e.target.closest && e.target.closest('button,[role=switch],select');
    if (!b || b.disabled) return;
    const label = b.getAttribute('aria-label') || '';
    if (/말하기 시작|듣기 멈추기/.test(label)) return; // 마이크 버튼은 녹음에 섞이지 않게 제외
    if (Speech.listening || (HAS_TTS && speechSynthesis.speaking)) return;
    play();
    if (navigator.vibrate) try { navigator.vibrate(8); } catch (x) {}
  }, { capture: true, passive: true });
  // 성공 효과음: 도-미-솔-높은 도 짧은 차임
  function success() {
    if (!on) return;
    try {
      if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state === 'suspended') ctx.resume();
      const t0 = ctx.currentTime;
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
        const t = t0 + i * 0.09, o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'triangle'; o.frequency.setValueAtTime(f, t);
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, t + (i === 3 ? 0.6 : 0.25));
        o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 0.65);
      });
      if (navigator.vibrate) navigator.vibrate([12, 40, 12]);
    } catch (e) {}
  }
  return { set: v => { on = v !== false; }, success };
})();

window.__APP_STARTED = true;
ReactDOM.createRoot(document.getElementById('root')).render(<App />);

// 홈 화면 설치(PWA)용 서비스 워커 — 정식 주소(https)에서만
if ('serviceWorker' in navigator && !IN_FRAME && location.protocol === 'https:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}
}
