// Pokalbių asistentas – interneto programėlė (veikia iPhone Safari, pridėjus prie pradžios ekrano).
// Įrašas → tekstas (Groq / OpenAI Whisper) → analizė (Claude API arba nemokamai per Claude programėlę).

const SEG_SEC = Number(new URLSearchParams(location.search).get('seg')) || 300; // įrašas skaidomas į 5 min. dalis: mažesni failai, tekstas ruošiamas jau įrašant
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fmtDur = sec => {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
};
const fmtDate = t => new Date(t).toLocaleString('lt-LT', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

// ---------- Nustatymai (localStorage, tik šiame telefone) ----------
const S = {
  get(k, d = '') { try { return localStorage.getItem('pa.' + k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('pa.' + k, v); } catch {} },
};

// ---------- IndexedDB: įrašai ir garso dalys ----------
const DB = (() => {
  let opening;
  const open = () => opening ??= new Promise((res, rej) => {
    const r = indexedDB.open('pokalbiai', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('recs', { keyPath: 'id' });
      r.result.createObjectStore('segs', { keyPath: ['recId', 'idx'] });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const run = async (store, mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction(store, mode);
      const req = fn(t.objectStore(store));
      t.oncomplete = () => res(req?.result);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  };
  const range = id => IDBKeyRange.bound([id, 0], [id, Infinity]);
  return {
    put: (store, v) => run(store, 'readwrite', s => s.put(v)),
    get: (store, k) => run(store, 'readonly', s => s.get(k)),
    all: store => run(store, 'readonly', s => s.getAll()),
    segs: id => run('segs', 'readonly', s => s.getAll(range(id))),
    async remove(id) {
      await run('recs', 'readwrite', s => s.delete(id));
      await run('segs', 'readwrite', s => s.delete(range(id)));
    },
  };
})();

async function updateRec(id, patch) {
  const rec = await DB.get('recs', id);
  if (!rec) return null;
  Object.assign(rec, patch);
  await DB.put('recs', rec);
  return rec;
}

// ---------- Kalbos atpažinimas ----------
const STT = {
  groq: { name: 'Groq', url: 'https://api.groq.com/openai/v1/audio/transcriptions', model: 'whisper-large-v3', keys: 'https://console.groq.com/keys' },
  openai: { name: 'OpenAI', url: 'https://api.openai.com/v1/audio/transcriptions', model: 'gpt-4o-transcribe', keys: 'https://platform.openai.com/api-keys' },
};

async function errorText(r) {
  try { const j = await r.json(); return j.error?.message || JSON.stringify(j); } catch { return r.statusText || 'nežinoma klaida'; }
}

async function transcribe(blob, mime, prompt) {
  const id = S.get('stt', 'groq'), p = STT[id], key = S.get('key.' + id);
  if (!key) throw new Error(`Įveskite ${p.name} API raktą nustatymuose (⚙︎).`);
  const ext = /webm/.test(mime) ? 'webm' : /ogg/.test(mime) ? 'ogg' : /wav/.test(mime) ? 'wav' : 'm4a';
  for (let attempt = 0; ; attempt++) {
    const fd = new FormData();
    fd.append('file', blob, 'audio.' + ext);
    fd.append('model', p.model);
    fd.append('language', S.get('lang', 'lt'));
    fd.append('response_format', 'json');
    if (prompt) fd.append('prompt', prompt);
    let r;
    try {
      r = await fetch(p.url, { method: 'POST', headers: { Authorization: 'Bearer ' + key }, body: fd });
    } catch {
      if (attempt < 3) { await sleep(5000 * (attempt + 1)); continue; }
      throw new Error('Nėra ryšio su ' + p.name + '. Patikrinkite internetą ir bandykite dar kartą.');
    }
    if (r.ok) return ((await r.json()).text || '').trim();
    if ((r.status === 429 || r.status >= 500) && attempt < 5) {
      // nemokamo plano limitas arba laikina klaida – palaukiame ir kartojame
      const wait = Math.min(Number(r.headers.get('retry-after')) || 20 * (attempt + 1), 120);
      Queue.note = `${p.name} prašo palaukti ${wait} s…`; UI.refresh();
      await sleep(wait * 1000);
      Queue.note = '';
      continue;
    }
    throw new Error(`${p.name} klaida (${r.status}): ${await errorText(r)}`);
  }
}

// ---------- Analizė su Claude ----------
const SYSTEM = `You analyze transcripts of recorded conversations (meetings, calls, interviews). The transcript was produced by automatic speech recognition, so it has no speaker labels and may contain recognition errors; infer meaning from context and do not invent facts that are not supported by the transcript.

Write every field in the same language as the transcript (usually Lithuanian).

- title: a short, specific title for the conversation (max ~8 words).
- summary: 3–6 sentences covering the purpose, the main discussion and the outcome.
- participants: names or roles of people who can be identified from the conversation; empty list if none.
- topics: the main topics in the order they were discussed, each with a 1–2 sentence summary and the key points.
- agreements: every concrete decision, agreement or commitment that was made. owner is the person responsible and deadline is the due date or time frame, each as an empty string when the conversation does not state it. Only include things that were actually agreed, not ideas that were merely mentioned.
- open_questions: issues raised but left unresolved, or that need follow-up.`;

const str = d => ({ type: 'string', description: d });
const strList = d => ({ type: 'array', items: { type: 'string' }, description: d });
const SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['title', 'summary', 'participants', 'topics', 'agreements', 'open_questions'],
  properties: {
    title: str('Short conversation title'),
    summary: str('Overall summary'),
    participants: strList('Identified participants'),
    topics: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['title', 'summary', 'key_points'],
      properties: { title: str('Topic name'), summary: str('1-2 sentence summary'), key_points: strList('Key points') },
    } },
    agreements: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['decision', 'owner', 'deadline'],
      properties: { decision: str('What was agreed'), owner: str('Responsible person or empty string'), deadline: str('Deadline or empty string') },
    } },
    open_questions: strList('Unresolved questions or follow-ups'),
  },
};

async function analyzeWithClaude(transcript) {
  const key = S.get('key.claude');
  if (!key) throw new Error('Įveskite Anthropic API raktą nustatymuose arba naudokite „Analizuoti nemokamai“.');
  let r;
  try {
    r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2026-10-21',
        'anthropic-beta': 'server-side-fallback-2026-07-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: S.get('claudeModel', 'claude-opus-5-5'),
        max_tokens: 16000,
        system: SYSTEM,
        messages: [{ role: 'user', content: `<transcript>\n${transcript}\n</transcript>\n\nAnalyze this conversation.` }],
        output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
        fallbacks: 'default', // jei saugos filtras atmeta užklausą, API pats bando atsarginį modelį
      }),
    });
  } catch {
    throw new Error('Nėra ryšio su Claude. Patikrinkite internetą ir bandykite dar kartą.');
  }
  if (!r.ok) throw new Error(`Claude klaida (${r.status}): ${await errorText(r)}`);
  const msg = await r.json();
  if (msg.stop_reason === 'refusal') throw new Error('Claude atsisakė apdoroti šį pokalbį.');
  if (msg.stop_reason === 'max_tokens') throw new Error('Claude atsakymas nutrūko. Bandykite dar kartą.');
  const text = (msg.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  try { return JSON.parse(text); } catch { throw new Error('Nepavyko perskaityti Claude atsakymo.'); }
}

function freePrompt(rec) {
  return `Žemiau – automatiškai atpažintas pokalbio tekstas (be kalbėtojų žymių, gali būti atpažinimo klaidų). Išanalizuok jį lietuviškai ir pateik:

1. **Pavadinimas** – trumpas, konkretus.
2. **Santrauka** – 3–6 sakiniai: tikslas, kas aptarta, kuo baigėsi.
3. **Dalyviai** – jei galima nustatyti vardus ar vaidmenis.
4. **Temos** – pokalbio eigos tvarka, kiekvienai 1–2 sakiniai ir svarbiausi punktai.
5. **Susitarimai** – lentelė: kas nuspręsta | kas atsakingas | terminas. Tik tai, dėl ko tikrai susitarta.
6. **Atviri klausimai** – kas liko neišspręsta ar reikia patikslinti.

Nesugalvok faktų, kurių nėra tekste.

<pokalbis data="${fmtDate(rec.createdAt)}" trukmė="${fmtDur(rec.duration)}">
${rec.transcript}
</pokalbis>`;
}

// ---------- Apdorojimo eilė ----------
const Queue = {
  running: new Set(), again: new Set(), progress: {}, note: '',
  kick(id) {
    if (this.running.has(id)) { this.again.add(id); return; }
    this.run(id);
  },
  async run(id) {
    this.running.add(id);
    try {
      do { this.again.delete(id); await this.transcribeAll(id); } while (this.again.has(id));
      const rec = await DB.get('recs', id);
      if (rec?.recordingDone && rec.status === 'transcribing') await this.finish(rec);
    } catch (e) {
      const rec = await DB.get('recs', id);
      if (rec?.recordingDone) await updateRec(id, { status: 'failed', error: e.message });
      else if (Rec.active?.rec.id === id) Rec.active.warn = e.message + ' Įrašymas tęsiamas, tekstas bus paruoštas vėliau.';
    } finally {
      this.running.delete(id);
      UI.refresh();
    }
  },
  async transcribeAll(id) {
    const segs = await DB.segs(id);
    let prev = '';
    for (const s of segs) {
      if (s.text == null) {
        this.progress[id] = { done: segs.filter(x => x.text != null).length, total: segs.length };
        UI.refresh();
        s.text = await transcribe(s.blob, s.mime, prev.slice(-200));
        await DB.put('segs', s);
      }
      prev = s.text || prev;
    }
    delete this.progress[id];
  },
  async finish(rec) {
    const segs = await DB.segs(rec.id);
    if (segs.some(s => s.text == null)) return;
    const transcript = segs.map(s => s.text.trim()).filter(Boolean).join('\n\n');
    if (!transcript) {
      await updateRec(rec.id, { status: 'failed', error: 'Įraše neatpažinta kalba.' });
      return;
    }
    await updateRec(rec.id, { transcript, status: 'transcribed', error: '' });
    UI.refresh();
    if (S.get('auto', '1') === '1' && S.get('key.claude')) await analyze(rec.id);
  },
};

async function analyze(id) {
  const rec = await updateRec(id, { status: 'analyzing', error: '' });
  UI.refresh();
  try {
    const a = await analyzeWithClaude(rec.transcript);
    const patch = { analysis: a, status: 'done' };
    if (!rec.customTitle && a.title) patch.title = a.title;
    await updateRec(id, patch);
  } catch (e) {
    await updateRec(id, { status: 'transcribed', error: e.message });
  }
  UI.refresh();
}

// ---------- Įrašymas ----------
function pickMime() {
  if (!window.MediaRecorder?.isTypeSupported) return '';
  return ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'].find(m => MediaRecorder.isTypeSupported(m)) || '';
}

const Rec = {
  active: null,
  async start() {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new Error('Ši naršyklė nepalaiko įrašymo. Atnaujinkite iOS.');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch {
      throw new Error('Nėra leidimo naudoti mikrofoną. iPhone: Nustatymai → Safari → Mikrofonas → Leisti.');
    }
    const now = Date.now();
    const rec = { id: uid(), title: 'Pokalbis ' + fmtDate(now), createdAt: now, duration: 0, status: 'recording', recordingDone: false };
    await DB.put('recs', rec);
    const a = this.active = { rec, stream, idx: 0, total: 0, segTime: 0, paused: false, stops: [], warn: '' };
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      a.ctx = new AC();
      a.an = a.ctx.createAnalyser();
      a.an.fftSize = 1024;
      a.ctx.createMediaStreamSource(stream).connect(a.an);
      a.buf = new Uint8Array(a.an.fftSize);
    } catch {}
    this.segment();
    let last = performance.now();
    a.timer = setInterval(() => {
      const t = performance.now(), dt = (t - last) / 1000;
      last = t;
      if (!a.paused) {
        a.total += dt; a.segTime += dt;
        if (a.segTime >= SEG_SEC) this.rotate();
      }
      UI.tick();
    }, 200);
    stream.getAudioTracks()[0].addEventListener('ended', () => {
      if (this.active === a) { a.warn = 'Mikrofonas išjungtas (programėlė buvo uždaryta ar užrakintas ekranas). Įrašas išsaugotas.'; this.stop(); }
    });
    this.wake();
  },
  segment() {
    const a = this.active, mime = pickMime(), idx = a.idx++, startAt = a.total, chunks = [];
    const opts = { audioBitsPerSecond: 48000 };
    if (mime) opts.mimeType = mime;
    const mr = new MediaRecorder(a.stream, opts);
    mr.ondataavailable = e => { if (e.data?.size) chunks.push(e.data); };
    a.stops.push(new Promise(res => {
      mr.onstop = async () => {
        try {
          const blob = new Blob(chunks, { type: mr.mimeType || mime || 'audio/mp4' });
          if (blob.size > 2000) {
            await DB.put('segs', { recId: a.rec.id, idx, blob, mime: blob.type, duration: a.total - startAt, text: null });
            Queue.kick(a.rec.id);
          }
        } finally { res(); }
      };
    }));
    mr.start(1000);
    a.mr = mr;
    a.segTime = 0;
  },
  rotate() {
    const old = this.active.mr;
    this.segment();
    if (old.state !== 'inactive') old.stop();
  },
  togglePause() {
    const a = this.active;
    if (!a) return;
    a.paused = !a.paused;
    try { a.paused ? a.mr.pause() : a.mr.resume(); } catch {}
    UI.tick(true);
  },
  async stop() {
    const a = this.active;
    if (!a || a.stopping) return null;
    a.stopping = true;
    clearInterval(a.timer);
    if (a.mr.state !== 'inactive') a.mr.stop();
    await Promise.all(a.stops);
    a.stream.getTracks().forEach(t => t.stop());
    try { a.ctx?.close(); } catch {}
    this.release();
    await updateRec(a.rec.id, { duration: a.total, recordingDone: true, status: 'transcribing' });
    this.active = null;
    const segs = await DB.segs(a.rec.id);
    if (!segs.length) {
      await DB.remove(a.rec.id);
      toast('Įrašas per trumpas – neišsaugotas.');
      return null;
    }
    Queue.kick(a.rec.id);
    return a.rec.id;
  },
  async cancel() {
    const a = this.active;
    if (!a) return;
    a.stopping = true;
    clearInterval(a.timer);
    try { if (a.mr.state !== 'inactive') a.mr.stop(); } catch {}
    await Promise.all(a.stops);
    a.stream.getTracks().forEach(t => t.stop());
    try { a.ctx?.close(); } catch {}
    this.release();
    this.active = null;
    await DB.remove(a.rec.id);
  },
  level() {
    const a = this.active;
    if (!a?.an || a.paused) return 0;
    a.an.getByteTimeDomainData(a.buf);
    let sum = 0;
    for (const v of a.buf) { const x = (v - 128) / 128; sum += x * x; }
    return Math.min(1, Math.sqrt(sum / a.buf.length) * 5);
  },
  async wake() {
    try { this.lock = await navigator.wakeLock?.request('screen'); } catch {}
  },
  release() {
    try { this.lock?.release(); } catch {}
    this.lock = null;
  },
};

document.addEventListener('visibilitychange', () => {
  // grįžus į programėlę ekrano užraktą reikia paprašyti iš naujo
  if (document.visibilityState === 'visible' && Rec.active) Rec.wake();
});

// ---------- Eksportas ----------
function markdown(rec) {
  const a = rec.analysis;
  let md = `# ${rec.title}\n${fmtDate(rec.createdAt)} · ${fmtDur(rec.duration)}\n`;
  if (a) {
    md += `\n## Santrauka\n${a.summary}\n`;
    if (a.participants?.length) md += `\n## Dalyviai\n${a.participants.map(p => '- ' + p).join('\n')}\n`;
    if (a.agreements?.length) md += `\n## Susitarimai\n${a.agreements.map(x => `- ${x.decision}${x.owner ? ' — atsakingas: ' + x.owner : ''}${x.deadline ? ' (terminas: ' + x.deadline + ')' : ''}`).join('\n')}\n`;
    if (a.topics?.length) md += `\n## Temos\n${a.topics.map((t, i) => `\n### ${i + 1}. ${t.title}\n${t.summary}\n${t.key_points.map(k => '- ' + k).join('\n')}`).join('\n')}\n`;
    if (a.open_questions?.length) md += `\n## Atviri klausimai\n${a.open_questions.map(q => '- ' + q).join('\n')}\n`;
  } else if (rec.pasted) {
    md += `\n${rec.pasted}\n`;
  }
  if (rec.transcript) md += `\n## Pilnas tekstas\n${rec.transcript}\n`;
  return md;
}

async function copy(text, okMsg) {
  try { await navigator.clipboard.writeText(text); toast(okMsg); return true; }
  catch { toast('Nepavyko nukopijuoti.'); return false; }
}

async function share(text, title) {
  if (navigator.share) {
    try { await navigator.share({ title, text }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  await copy(text, 'Nukopijuota – įklijuokite, kur reikia.');
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

// ---------- Ekranai ----------
const STATUS = {
  recording: ['Įrašoma', 'busy'], transcribing: ['Verčiama į tekstą', 'busy'],
  transcribed: ['Laukia analizės', 'wait'], analyzing: ['Analizuojama', 'busy'],
  done: ['Paruošta', 'done'], failed: ['Klaida', 'failed'],
};
const badge = s => {
  const [label, cls] = STATUS[s] || ['', ''];
  return `<span class="badge ${cls}">${cls === 'busy' ? '<span class="spinner" style="width:11px;height:11px;border-width:2px"></span> ' : ''}${label}</span>`;
};

const UI = {
  view: { name: 'list' },
  tab: 'summary',

  go(name, extra = {}) {
    this.view = { name, ...extra };
    if (name === 'detail') this.tab = 'summary';
    window.scrollTo(0, 0);
    this.render();
  },

  refresh() {
    const el = document.activeElement;
    if (el && /INPUT|TEXTAREA|SELECT/.test(el.tagName)) return; // nekeičiame ekrano, kol rašote
    if ([...document.querySelectorAll('audio')].some(a => !a.paused)) return; // ir kol klausotės
    if (this.view.name === 'list' || this.view.name === 'detail') this.render();
  },

  async render() {
    const v = this.view;
    $('#back').hidden = v.name === 'list';
    $('#gear').hidden = v.name !== 'list';
    if (v.name === 'list') return this.list();
    if (v.name === 'record') return this.record();
    if (v.name === 'detail') return this.detail(v.id);
    if (v.name === 'settings') return this.settings();
  },

  async list() {
    $('#title').textContent = 'Pokalbiai';
    const recs = (await DB.all('recs')).sort((a, b) => b.createdAt - a.createdAt);
    if (this.view.name !== 'list') return;
    const fab = `<button class="fab" id="new"><span class="dot"></span>Įrašyti pokalbį</button>`;
    if (!recs.length) {
      $('#view').innerHTML = `
        <div class="empty">
          <svg width="72" height="72" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="9" y="2.5" width="6" height="12" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>
          <h2>Dar nėra įrašų</h2>
          <p class="muted">Įrašykite pokalbį – programėlė paruoš tekstą, santrauką, temas ir susitarimus.</p>
          ${!S.get('key.' + S.get('stt', 'groq')) ? `<p><button class="btn primary" id="setup">Pirmiausia – nustatymai</button></p>` : ''}
        </div>${fab}`;
      $('#setup')?.addEventListener('click', () => this.go('settings'));
    } else {
      $('#view').innerHTML = `<div class="list">${recs.map(r => `
        <button class="item" data-id="${esc(r.id)}">
          <b>${esc(r.title)}</b>
          <span class="meta"><span>${esc(fmtDate(r.createdAt))}</span><span>${esc(fmtDur(r.duration))}</span>${badge(r.status)}</span>
        </button>`).join('')}</div>${fab}`;
      document.querySelectorAll('.item').forEach(b => b.addEventListener('click', () => this.go('detail', { id: b.dataset.id })));
    }
    $('#new').addEventListener('click', () => this.go('record'));
  },

  record() {
    $('#title').textContent = 'Naujas įrašas';
    $('#back').hidden = false;
    $('#view').innerHTML = `
      <div class="rec">
        <p class="consent">Prieš įrašydami informuokite pašnekovus ir gaukite jų sutikimą.</p>
        <div class="clock" id="clock">0:00</div>
        <div class="wave" id="wave">${'<i></i>'.repeat(32)}</div>
        <p class="warn" id="warn" hidden></p>
        <div class="controls" id="controls"></div>
        <p class="note" id="note">Įrašymo metu laikykite programėlę atidarytą – užrakinus ekraną ar perjungus programėlę, iPhone įrašymą sustabdo. Ekranas neužges savaime.</p>
      </div>`;
    this.levels = new Array(32).fill(0);
    this.tick(true);
  },

  tick(force) {
    if (this.view.name !== 'record') return;
    const a = Rec.active;
    $('#clock').textContent = fmtDur(a?.total || 0);
    this.levels.shift();
    this.levels.push(Rec.level());
    const wave = $('#wave');
    wave.classList.toggle('on', !!a && !a.paused);
    wave.querySelectorAll('i').forEach((el, i) => { el.style.height = (6 + this.levels[i] * 80) + 'px'; });
    const w = $('#warn');
    w.hidden = !a?.warn;
    w.textContent = a?.warn || '';
    const state = !a ? 'idle' : a.paused ? 'paused' : 'rec';
    if (!force && state === this.lastState) return;
    this.lastState = state;
    $('#title').textContent = state === 'idle' ? 'Naujas įrašas' : state === 'paused' ? 'Pristabdyta' : 'Įrašoma…';
    const c = $('#controls');
    if (state === 'idle') {
      c.innerHTML = `<button class="big" id="start" aria-label="Pradėti įrašymą"><span class="dot"></span></button>`;
      $('#start').addEventListener('click', async () => {
        try { await Rec.start(); this.tick(true); }
        catch (e) { w.hidden = false; w.textContent = e.message; }
      });
    } else {
      c.innerHTML = `
        <button class="round" id="pause" aria-label="${state === 'paused' ? 'Tęsti' : 'Pristabdyti'}">
          ${state === 'paused'
            ? '<svg width="28" height="28" viewBox="0 0 24 24"><path d="M7 4.5v15l12-7.5z" fill="currentColor"/></svg>'
            : '<svg width="28" height="28" viewBox="0 0 24 24"><rect x="6" y="4.5" width="4" height="15" rx="1.2" fill="currentColor"/><rect x="14" y="4.5" width="4" height="15" rx="1.2" fill="currentColor"/></svg>'}
        </button>
        <button class="big" id="stop" aria-label="Baigti ir išsaugoti"><span class="sq"></span></button>`;
      $('#pause').addEventListener('click', () => Rec.togglePause());
      $('#stop').addEventListener('click', async () => {
        $('#stop').disabled = true;
        const id = await Rec.stop();
        id ? this.go('detail', { id }) : this.go('list');
      });
    }
  },

  async detail(id) {
    const rec = await DB.get('recs', id);
    if (this.view.name !== 'detail' || this.view.id !== id) return;
    if (!rec) return this.go('list');
    $('#title').textContent = rec.title;
    const segs = await DB.segs(id);
    const a = rec.analysis;
    const pr = Queue.progress[id];
    const busy = rec.status === 'transcribing' || rec.status === 'analyzing';

    let status = '';
    if (rec.status === 'transcribing') {
      const pct = pr ? Math.round(pr.done / pr.total * 100) : 0;
      status = `<div class="card"><span class="spinner"></span> Verčiama į tekstą${pr ? ` – ${pr.done} iš ${pr.total} dalių` : '…'}
        <div class="progress"><i style="width:${pct}%"></i></div>
        <p class="hint">${esc(Queue.note || 'Galite uždaryti šį ekraną – darbas tęsis, kol programėlė atidaryta.')}</p></div>`;
    } else if (rec.status === 'analyzing') {
      status = `<div class="card"><span class="spinner"></span> Claude analizuoja pokalbį… (iki minutės)</div>`;
    }
    if (rec.error) {
      status += `<div class="card"><p class="warn" style="margin:0 0 10px">${esc(rec.error)}</p>
        <button class="btn" id="retry">Bandyti dar kartą</button> <button class="btn" id="toSettings">Nustatymai</button></div>`;
    }

    let analyzeBox = '';
    if (rec.transcript && !a && !rec.pasted && !busy) {
      analyzeBox = `<div class="card">
        <h3>Santrauka ir susitarimai</h3>
        <p class="muted small" style="margin-top:0">Pasirinkite, kaip išanalizuoti pokalbį.</p>
        <div class="actions">
          <button class="btn primary" id="free">Analizuoti nemokamai (Claude programėlė)</button>
          <button class="btn" id="api" ${S.get('key.claude') ? '' : 'disabled'}>Automatiškai (Claude API)</button>
        </div>
        <p class="hint">Nemokamai: tekstas su nurodymais nukopijuojamas, atidarykite Claude programėlę ir įklijuokite. Atsakymą galite įklijuoti atgal žemiau.</p>
        <label for="paste">Claude atsakymas (nebūtina)</label>
        <textarea id="paste" placeholder="Įklijuokite Claude atsakymą, kad jis būtų išsaugotas prie šio įrašo">${esc(rec.pasted || '')}</textarea>
        <div class="actions"><button class="btn" id="savePaste">Išsaugoti atsakymą</button></div>
      </div>`;
    }

    const tabs = [['summary', 'Santrauka'], ['agree', 'Susitarimai'], ['topics', 'Temos'], ['text', 'Tekstas'], ['audio', 'Garsas']];
    const t = this.tab;
    let body = '';
    if (t === 'text') {
      const partial = segs.filter(s => s.text).map(s => s.text).join('\n\n');
      body = rec.transcript || partial
        ? `<div class="actions"><button class="btn" id="copyText">Kopijuoti tekstą</button></div><div class="card transcript">${esc(rec.transcript || partial)}</div>`
        : `<p class="muted center">Tekstas dar ruošiamas.</p>`;
    } else if (t === 'audio') {
      body = segs.length
        ? segs.map(s => `<div class="card"><h3>${s.idx + 1} dalis · ${esc(fmtDur(s.duration))}</h3><audio controls preload="none" data-idx="${s.idx}"></audio></div>`).join('')
        : `<p class="muted center">Garso nėra.</p>`;
    } else if (!a) {
      body = rec.pasted && t === 'summary'
        ? `<div class="card pasted">${esc(rec.pasted.replace(/\*\*/g, '').replace(/^#{1,6}\s*/gm, ''))}</div>`
        : `<p class="muted center">${rec.pasted ? 'Claude atsakymas – skiltyje „Santrauka“.' : 'Analizė dar neparuošta.'}</p>`;
    } else if (t === 'summary') {
      body = `<p class="summary">${esc(a.summary)}</p>
        ${a.participants?.length ? `<h4>Dalyviai</h4><p>${esc(a.participants.join(', '))}</p>` : ''}
        ${a.agreements?.length ? `<h4>Svarbiausi susitarimai</h4><ul>${a.agreements.slice(0, 3).map(x => `<li>${esc(x.decision)}</li>`).join('')}</ul>
          ${a.agreements.length > 3 ? `<p><button class="btn" data-tab="agree">Visi susitarimai (${a.agreements.length})</button></p>` : ''}` : ''}
        ${a.open_questions?.length ? `<h4>Atviri klausimai</h4><ul>${a.open_questions.map(q => `<li>${esc(q)}</li>`).join('')}</ul>` : ''}`;
    } else if (t === 'agree') {
      body = a.agreements?.length
        ? a.agreements.map(x => `<div class="card agree"><p>${esc(x.decision)}</p>
            <div class="tags">${x.owner ? `<span>Atsakingas: <b>${esc(x.owner)}</b></span>` : ''}${x.deadline ? `<span>Terminas: <b>${esc(x.deadline)}</b></span>` : ''}</div></div>`).join('')
        : `<p class="muted center">Konkrečių susitarimų nerasta.</p>`;
    } else if (t === 'topics') {
      body = (a.topics || []).map((tp, i) => `<details class="card topic" ${i === 0 ? 'open' : ''}>
          <summary><span class="n">${i + 1}</span><span>${esc(tp.title)}</span></summary>
          <p class="muted" style="margin:0 0 8px">${esc(tp.summary)}</p>
          <ul>${tp.key_points.map(k => `<li>${esc(k)}</li>`).join('')}</ul></details>`).join('') || `<p class="muted center">Temų nerasta.</p>`;
    }

    $('#view').innerHTML = `
      <div class="head"><span>${esc(fmtDate(rec.createdAt))}</span><span>${esc(fmtDur(rec.duration))}</span>${badge(rec.status)}</div>
      ${status}${analyzeBox}
      <div class="tabs" role="tablist">${tabs.map(([k, l]) => `<button role="tab" data-tab="${k}" aria-selected="${k === t}">${l}</button>`).join('')}</div>
      ${body}
      <div class="actions" style="margin-top:24px">
        <button class="btn" id="share" ${rec.transcript ? '' : 'disabled'}>Dalintis</button>
        <button class="btn" id="rename">Pervadinti</button>
        ${a || rec.pasted ? `<button class="btn" id="reanalyze" ${busy ? 'disabled' : ''}>Analizuoti iš naujo</button>` : ''}
        <button class="btn red" id="del">Ištrinti</button>
      </div>
      <div id="dialog"></div>`;

    document.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => { this.tab = b.dataset.tab; this.render(); }));
    document.querySelectorAll('audio[data-idx]').forEach(el => {
      const s = segs.find(x => x.idx === Number(el.dataset.idx));
      el.src = URL.createObjectURL(s.blob);
    });
    $('#retry')?.addEventListener('click', async () => {
      if (rec.transcript) { await updateRec(id, { error: '' }); analyze(id); }
      else { await updateRec(id, { status: 'transcribing', error: '' }); Queue.kick(id); this.render(); }
    });
    $('#toSettings')?.addEventListener('click', () => this.go('settings'));
    $('#free')?.addEventListener('click', async () => {
      if (await copy(freePrompt(rec), 'Nukopijuota! Atidarykite Claude ir įklijuokite.')) {
        $('#dialog').innerHTML = `<div class="card"><p style="margin-top:0"><b>Tekstas nukopijuotas.</b> Atidarykite Claude, naujame pokalbyje paspauskite ir palaikykite teksto laukelį → „Įklijuoti“ → siųsti.</p>
          <a class="btn primary" href="https://claude.ai/new" target="_blank" rel="noopener">Atidaryti Claude</a></div>`;
        $('#dialog').scrollIntoView({ behavior: 'smooth' });
      }
    });
    $('#api')?.addEventListener('click', () => analyze(id));
    $('#reanalyze')?.addEventListener('click', () => {
      if (S.get('key.claude')) analyze(id);
      else copy(freePrompt(rec), 'Nukopijuota! Atidarykite Claude ir įklijuokite.');
    });
    $('#savePaste')?.addEventListener('click', async () => {
      const text = $('#paste').value.trim();
      const patch = { pasted: text, status: text ? 'done' : 'transcribed' };
      const m = text.match(/^#*\s*\**\s*(?:1\.\s*)?\**Pavadinimas\**\s*[:–-]?\s*\**\s*\n?\s*(.+)$/im);
      if (m && !rec.customTitle) patch.title = m[1].replace(/[*#]/g, '').trim().slice(0, 80);
      await updateRec(id, patch);
      $('#paste').blur();
      this.tab = 'summary';
      toast('Išsaugota.');
      this.render();
    });
    $('#copyText')?.addEventListener('click', () => copy(rec.transcript || segs.filter(s => s.text).map(s => s.text).join('\n\n'), 'Tekstas nukopijuotas.'));
    $('#share').addEventListener('click', () => share(markdown(rec), rec.title));
    $('#rename').addEventListener('click', () => {
      $('#dialog').innerHTML = `<div class="card"><label for="newTitle" style="margin-top:0">Naujas pavadinimas</label>
        <input type="text" id="newTitle" value="${esc(rec.title)}">
        <div class="actions"><button class="btn primary" id="okTitle">Išsaugoti</button><button class="btn" id="noTitle">Atšaukti</button></div></div>`;
      $('#newTitle').focus();
      $('#okTitle').addEventListener('click', async () => {
        const v = $('#newTitle').value.trim();
        $('#newTitle').blur();
        if (v) await updateRec(id, { title: v, customTitle: true });
        this.render();
      });
      $('#noTitle').addEventListener('click', () => { $('#dialog').innerHTML = ''; });
    });
    $('#del').addEventListener('click', () => {
      $('#dialog').innerHTML = `<div class="card"><p style="margin-top:0">Ištrinti šį įrašą visam laikui?</p>
        <div class="actions"><button class="btn primary" id="yesDel" style="background:var(--red);border-color:var(--red);color:#fff">Ištrinti</button><button class="btn" id="noDel">Atšaukti</button></div></div>`;
      $('#dialog').scrollIntoView({ behavior: 'smooth' });
      $('#yesDel').addEventListener('click', async () => { await DB.remove(id); this.go('list'); });
      $('#noDel').addEventListener('click', () => { $('#dialog').innerHTML = ''; });
    });
  },

  settings() {
    $('#title').textContent = 'Nustatymai';
    const stt = S.get('stt', 'groq'), model = S.get('claudeModel', 'claude-opus-5-5');
    $('#view').innerHTML = `
      <form class="settings" id="form">
        <fieldset>
          <legend>Garsas → tekstas</legend>
          <label for="stt">Paslauga</label>
          <select id="stt">
            <option value="groq" ${stt === 'groq' ? 'selected' : ''}>Groq (nemokamas planas)</option>
            <option value="openai" ${stt === 'openai' ? 'selected' : ''}>OpenAI (mokama, ~0,36 $/val.)</option>
          </select>
          <label for="sttKey">API raktas</label>
          <input type="password" id="sttKey" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(S.get('key.' + stt))}">
          <p class="hint" id="sttHint"></p>
          <label for="lang">Pokalbių kalba</label>
          <select id="lang">
            ${[['lt', 'Lietuvių'], ['en', 'Anglų'], ['ru', 'Rusų'], ['pl', 'Lenkų'], ['de', 'Vokiečių']].map(([v, l]) => `<option value="${v}" ${S.get('lang', 'lt') === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select>
        </fieldset>
        <fieldset>
          <legend>Analizė su Claude</legend>
          <p class="hint" style="margin-top:0">Nebūtina. Be rakto analizuosite nemokamai per Claude programėlę (kopijuoti → įklijuoti).</p>
          <label for="claudeKey">Anthropic API raktas</label>
          <input type="password" id="claudeKey" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(S.get('key.claude'))}">
          <p class="hint">Raktą gausite <a href="https://platform.claude.com/settings/keys" target="_blank" rel="noopener">platform.claude.com</a> (mokama pagal naudojimą).</p>
          <label for="model">Modelis</label>
          <select id="model">
            <option value="claude-opus-5-5" ${model === 'claude-opus-5-5' ? 'selected' : ''}>Claude Opus 5.5 – geriausia kokybė (~0,15 $/val.)</option>
            <option value="claude-sonnet-5-5" ${model === 'claude-sonnet-5-5' ? 'selected' : ''}>Claude Sonnet 5.5 – pigiau (~0,08 $/val.)</option>
          </select>
          <label class="check"><input type="checkbox" id="auto" ${S.get('auto', '1') === '1' ? 'checked' : ''}> Analizuoti automatiškai, kai tekstas paruoštas</label>
        </fieldset>
        <fieldset>
          <legend>Privatumas</legend>
          <p class="hint" style="margin-top:0">Įrašai ir raktai saugomi tik šiame telefone. Apdorojimui garsas siunčiamas pasirinktai paslaugai (Groq ar OpenAI), o tekstas – Anthropic. Svarbius pokalbius eksportuokite („Dalintis“).</p>
        </fieldset>
        <button class="btn primary" type="submit" style="width:100%">Išsaugoti</button>
      </form>`;
    const hint = () => {
      const p = STT[$('#stt').value];
      $('#sttHint').innerHTML = `Raktą gausite <a href="${p.keys}" target="_blank" rel="noopener">${p.keys.replace('https://', '')}</a>.`;
    };
    hint();
    $('#stt').addEventListener('change', () => { $('#sttKey').value = S.get('key.' + $('#stt').value); hint(); });
    $('#form').addEventListener('submit', e => {
      e.preventDefault();
      const id = $('#stt').value;
      S.set('stt', id);
      S.set('key.' + id, $('#sttKey').value.trim());
      S.set('lang', $('#lang').value);
      S.set('key.claude', $('#claudeKey').value.trim());
      S.set('claudeModel', $('#model').value);
      S.set('auto', $('#auto').checked ? '1' : '0');
      document.activeElement?.blur();
      toast('Išsaugota.');
      this.go('list');
    });
  },
};
window.UI = UI;

$('#back').addEventListener('click', async () => {
  if (UI.view.name === 'record' && Rec.active) {
    if (!Rec.active.total || Rec.active.total < 3) await Rec.cancel();
    else { toast('Pirmiausia sustabdykite įrašymą (■).'); return; }
  }
  UI.go('list');
});
$('#gear').addEventListener('click', () => UI.go('settings'));

window.addEventListener('beforeunload', e => { if (Rec.active) { e.preventDefault(); e.returnValue = ''; } });

// ---------- Paleidimas ----------
(async () => {
  try { await navigator.storage?.persist?.(); } catch {}
  // Jei programėlė buvo uždaryta įrašant ar apdorojant – tęsiame su tuo, kas išsaugota.
  for (const r of await DB.all('recs')) {
    if (r.status === 'recording') {
      const segs = await DB.segs(r.id);
      if (!segs.length) { await DB.remove(r.id); continue; }
      await updateRec(r.id, { status: 'transcribing', recordingDone: true, duration: segs.reduce((s, x) => s + (x.duration || 0), 0) });
      Queue.kick(r.id);
    } else if (r.status === 'transcribing') {
      Queue.kick(r.id);
    } else if (r.status === 'analyzing') {
      await updateRec(r.id, { status: 'transcribed', error: 'Analizė nutrūko. Bandykite dar kartą.' });
    }
  }
  UI.render();
})();
