// Pokalbių asistentas – interneto programėlė (veikia iPhone Safari, pridėjus prie pradžios ekrano).
// Įrašas arba įkeltas failas → tekstas (Groq / OpenAI) → analizė (Claude API arba nemokamai per Claude programėlę).

const SEG_SEC = Number(new URLSearchParams(location.search).get('seg')) || 300; // įrašas skaidomas į 5 min. dalis
const MAX_UPLOAD = 24e6;      // Groq nemokamo plano failo riba ~25 MB
const SPLIT_SEC = 600;        // didelis įkeltas failas skaidomas į 10 min. WAV dalis
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fmtDur = sec => {
  sec = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
};
const fmtDate = t => new Date(t).toLocaleString('lt-LT', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const standalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

// ---------- Nustatymai (localStorage, tik šiame įrenginyje) ----------
const S = {
  get(k, d = '') { try { return localStorage.getItem('pa.' + k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('pa.' + k, v); } catch {} },
};

// Raktų perkėlimas tarp įrenginių: QR kodas arba kopijavimas/įklijavimas.
const b64 = s => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = s => atob(s.replace(/-/g, '+').replace(/_/g, '/'));
function exportKeys() {
  const o = { stt: S.get('stt', 'groq') };
  for (const [k, n] of [['groq', 'g'], ['openai', 'o'], ['claude', 'c']]) if (S.get('key.' + k)) o[n] = S.get('key.' + k);
  return b64(JSON.stringify(o));
}
function importKeys(code) {
  const o = JSON.parse(unb64(code));
  let n = 0;
  for (const [k, short] of [['groq', 'g'], ['openai', 'o'], ['claude', 'c']]) if (o[short]) { S.set('key.' + k, o[short]); n++; }
  if (o.stt) S.set('stt', o.stt);
  return n;
}
/** Atpažįsta, kas įklijuota: perkėlimo kodas arba atskiras raktas. Grąžina išsaugotų raktų skaičių. */
function applyPasted(text) {
  text = (text || '').trim();
  const m = text.match(/POKALBIAI:([A-Za-z0-9_-]+)/) || text.match(/#raktai=([A-Za-z0-9_-]+)/);
  if (m) return importKeys(m[1]);
  if (/^gsk_\w{20,}$/.test(text)) { S.set('key.groq', text); S.set('stt', 'groq'); return 1; }
  if (/^sk-ant-[\w-]{20,}$/.test(text)) { S.set('key.claude', text); return 1; }
  if (/^sk-[\w-]{20,}$/.test(text)) { S.set('key.openai', text); S.set('stt', 'openai'); return 1; }
  return 0;
}
async function pasteKeys() {
  let text = '';
  try { text = await navigator.clipboard.readText(); } catch { toast('Nepavyko perskaityti iškarpinės. Įklijuokite raktą nustatymuose.'); return false; }
  const n = applyPasted(text);
  toast(n ? 'Raktas išsaugotas ✓' : 'Iškarpinėje nėra tinkamo rakto.');
  return n > 0;
}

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
  groq: { name: 'Groq', url: 'https://api.groq.com/openai/v1/audio/transcriptions', model: 'whisper-large-v3', format: 'verbose_json', keys: 'https://console.groq.com/keys' },
  openai: { name: 'OpenAI', url: 'https://api.openai.com/v1/audio/transcriptions', model: 'gpt-4o-transcribe', format: 'json', keys: 'https://platform.openai.com/api-keys' },
};

async function errorText(r) {
  try { const j = await r.json(); return j.error?.message || JSON.stringify(j); } catch { return r.statusText || 'nežinoma klaida'; }
}

const splitSentences = text => (text || '').match(/[^.!?…]+[.!?…]*\s*/g)?.map(s => s.trim()).filter(Boolean) || [];

/** Grąžina { text, lines: [{s: sekundė nuo dalies pradžios, t: tekstas}] } */
async function transcribe(blob, mime, prompt) {
  const id = S.get('stt', 'groq'), p = STT[id], key = S.get('key.' + id);
  if (!key) throw new Error(`Įveskite ${p.name} API raktą nustatymuose (⚙︎).`);
  const ext = /webm/.test(mime) ? 'webm' : /ogg/.test(mime) ? 'ogg' : /wav/.test(mime) ? 'wav' : /mpeg|mp3/.test(mime) ? 'mp3' : 'm4a';
  for (let attempt = 0; ; attempt++) {
    const fd = new FormData();
    fd.append('file', blob, 'audio.' + ext);
    fd.append('model', p.model);
    fd.append('language', S.get('lang', 'lt'));
    fd.append('response_format', p.format);
    if (prompt) fd.append('prompt', prompt);
    let r;
    try {
      r = await fetch(p.url, { method: 'POST', headers: { Authorization: 'Bearer ' + key }, body: fd });
    } catch {
      if (attempt < 3) { await sleep(5000 * (attempt + 1)); continue; }
      throw new Error('Nėra ryšio su ' + p.name + '. Patikrinkite internetą ir bandykite dar kartą.');
    }
    if (r.ok) {
      const j = await r.json();
      const text = (j.text || '').trim();
      const lines = Array.isArray(j.segments) && j.segments.length
        ? j.segments.map(x => ({ s: x.start || 0, t: (x.text || '').trim() })).filter(x => x.t)
        : splitSentences(text).map((t, i, a) => ({ s: null, t, i, n: a.length }));
      return { text, lines };
    }
    if ((r.status === 429 || r.status >= 500) && attempt < 5) {
      // nemokamo plano limitas arba laikina klaida – palaukiame ir kartojame
      const wait = Math.min(Number(r.headers.get('retry-after')) || 20 * (attempt + 1), 120);
      Queue.note = `${p.name} prašo palaukti ${wait} s…`; UI.refresh();
      await sleep(wait * 1000);
      Queue.note = '';
      continue;
    }
    if (r.status === 401) throw new Error(`${p.name} raktas netinka. Patikrinkite jį nustatymuose (⚙︎).`);
    if (r.status === 413) throw new Error('Failas per didelis paslaugai.');
    throw new Error(`${p.name} klaida (${r.status}): ${await errorText(r)}`);
  }
}

/** Visų dalių eilutės su laiku nuo pokalbio pradžios. */
function buildLines(segs) {
  const out = [];
  let offset = 0;
  for (const s of segs) {
    const dur = s.duration || 0;
    const lines = s.lines?.length ? s.lines : splitSentences(s.text).map((t, i, a) => ({ s: null, t, i, n: a.length }));
    for (const l of lines) {
      const t = l.s != null ? l.s : (l.n ? dur * l.i / l.n : 0);
      out.push({ t: offset + t, x: l.t });
    }
    offset += dur;
  }
  return out;
}
const getLines = rec => rec.lines?.length ? rec.lines
  : (rec.transcript ? splitSentences(rec.transcript).map(x => ({ t: null, x })) : []);

// ---------- Analizė su Claude ----------
const SYSTEM = `You analyze transcripts of recorded conversations (meetings, calls, interviews). The transcript was produced by automatic speech recognition and is given as numbered lines "[n] text". It has no speaker labels and may contain recognition errors; infer meaning from context and do not invent facts that are not supported by the transcript.

Write every text field in the same language as the transcript (usually Lithuanian).

- title: a short, specific title for the conversation (max ~8 words).
- summary: 3–6 sentences covering the purpose, the main discussion and the outcome.
- participants: names or roles of people who can be identified from the conversation; empty list if none.
- topics: the main topics in the order they were discussed, each with a 1–2 sentence summary and the key points.
- agreements: every concrete decision, agreement or commitment that was made. owner is the person responsible and deadline is the due date or time frame, each as an empty string when the conversation does not state it. Only include things that were actually agreed, not ideas that were merely mentioned.
- open_questions: issues raised but left unresolved, or that need follow-up.
- speaker_turns: who is speaking, as a list of turns. Each turn starts at a line number (start_line) and lasts until the next turn starts. Infer speaker changes from content: questions and answers, people addressing each other by name, changes of viewpoint. Use a person's name when it can be identified, otherwise "Kalbėtojas 1", "Kalbėtojas 2" and so on, using the same label for the same person throughout. The first turn starts at line 0. If the speakers cannot be told apart, return a single turn.`;

const str = d => ({ type: 'string', description: d });
const strList = d => ({ type: 'array', items: { type: 'string' }, description: d });
const SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['title', 'summary', 'participants', 'topics', 'agreements', 'open_questions', 'speaker_turns'],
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
    speaker_turns: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['start_line', 'speaker'],
      properties: { start_line: { type: 'integer', description: 'Line number where this speaker starts' }, speaker: str('Speaker name or "Kalbėtojas N"') },
    } },
  },
};

async function analyzeWithClaude(lines) {
  const key = S.get('key.claude');
  if (!key) throw new Error('Įveskite Anthropic API raktą nustatymuose arba naudokite „Analizuoti nemokamai“.');
  const numbered = lines.map((l, i) => `[${i}] ${l.x}`).join('\n');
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
        messages: [{ role: 'user', content: `<transcript>\n${numbered}\n</transcript>\n\nAnalyze this conversation.` }],
        output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
        fallbacks: 'default', // jei saugos filtras atmeta užklausą, API pats bando atsarginį modelį
      }),
    });
  } catch {
    throw new Error('Nėra ryšio su Claude. Patikrinkite internetą ir bandykite dar kartą.');
  }
  if (r.status === 401) throw new Error('Anthropic raktas netinka. Patikrinkite jį nustatymuose (⚙︎).');
  if (!r.ok) throw new Error(`Claude klaida (${r.status}): ${await errorText(r)}`);
  const msg = await r.json();
  if (msg.stop_reason === 'refusal') throw new Error('Claude atsisakė apdoroti šį pokalbį.');
  if (msg.stop_reason === 'max_tokens') throw new Error('Claude atsakymas nutrūko. Bandykite dar kartą.');
  const text = (msg.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  let a;
  try { a = JSON.parse(text); } catch { throw new Error('Nepavyko perskaityti Claude atsakymo.'); }
  a.speaker_turns = (a.speaker_turns || [])
    .filter(x => Number.isInteger(x.start_line) && x.start_line >= 0 && x.start_line < lines.length)
    .sort((p, q) => p.start_line - q.start_line);
  if (a.speaker_turns.length && a.speaker_turns[0].start_line !== 0) a.speaker_turns[0].start_line = 0;
  return a;
}

function freePrompt(rec) {
  const lines = getLines(rec).map(l => (l.t != null ? `[${fmtDur(l.t)}] ` : '') + l.x).join('\n');
  return `Žemiau – automatiškai atpažintas pokalbio tekstas (be kalbėtojų žymių, gali būti atpažinimo klaidų). Išanalizuok jį lietuviškai ir pateik:

1. **Pavadinimas** – trumpas, konkretus.
2. **Santrauka** – 3–6 sakiniai: tikslas, kas aptarta, kuo baigėsi.
3. **Dalyviai** – jei galima nustatyti vardus ar vaidmenis.
4. **Temos** – pokalbio eigos tvarka, kiekvienai 1–2 sakiniai ir svarbiausi punktai.
5. **Susitarimai** – lentelė: kas nuspręsta | kas atsakingas | terminas. Tik tai, dėl ko tikrai susitarta.
6. **Atviri klausimai** – kas liko neišspręsta ar reikia patikslinti.
7. **Kas ką pasakė** – pokalbio eiga pagal kalbėtojus (vardai, jei aišku, kitaip „Kalbėtojas 1“, „Kalbėtojas 2“), su laiku, trumpai perteikiant kiekvieno mintis. Kalbėtojus nustatyk pagal turinį.

Nesugalvok faktų, kurių nėra tekste.

<pokalbis data="${fmtDate(rec.createdAt)}" trukmė="${fmtDur(rec.duration)}">
${lines}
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
      delete this.progress[id];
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
        const res = await transcribe(s.blob, s.mime, prev.slice(-200));
        s.text = res.text;
        s.lines = res.lines;
        await DB.put('segs', s);
      }
      prev = s.text || prev;
    }
  },
  async finish(rec) {
    const segs = await DB.segs(rec.id);
    if (segs.some(s => s.text == null)) return;
    const lines = buildLines(segs);
    const transcript = segs.map(s => s.text.trim()).filter(Boolean).join('\n\n');
    if (!transcript) {
      await updateRec(rec.id, { status: 'failed', error: 'Įraše neatpažinta kalba.' });
      return;
    }
    await updateRec(rec.id, { transcript, lines, status: 'transcribed', error: '' });
    UI.refresh();
    if (S.get('auto', '1') === '1' && S.get('key.claude')) await analyze(rec.id);
  },
};

async function analyze(id) {
  const rec = await updateRec(id, { status: 'analyzing', error: '' });
  UI.refresh();
  try {
    let lines = getLines(rec);
    if (!rec.lines?.length) { lines = buildLines(await DB.segs(id)); if (!lines.length) lines = getLines(rec); }
    const a = await analyzeWithClaude(lines);
    const patch = { analysis: a, lines, status: 'done', done: [] };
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
    const rec = { id: uid(), title: 'Pokalbis ' + fmtDate(now), createdAt: now, duration: 0, status: 'recording', recordingDone: false, source: 'mic' };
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
  if (document.visibilityState === 'visible' && Rec.active) Rec.wake();
});

// ---------- Esamo įrašo įkėlimas ----------
function mediaDuration(blob) {
  return new Promise(res => {
    const el = document.createElement('audio');
    const url = URL.createObjectURL(blob);
    const done = v => { URL.revokeObjectURL(url); res(Number.isFinite(v) ? v : 0); };
    el.preload = 'metadata';
    el.onloadedmetadata = () => done(el.duration);
    el.onerror = () => done(0);
    setTimeout(() => done(0), 8000);
    el.src = url;
  });
}

function wav(samples, rate) {
  const buf = new ArrayBuffer(44 + samples.length * 2), v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

/** Didelį failą iššifruoja (16 kHz mono) ir supjausto į 10 min. WAV dalis. */
async function splitAudio(file) {
  const rate = 16000;
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ctx = new OAC(1, rate, rate);
  const audio = await ctx.decodeAudioData(await file.arrayBuffer());
  let mono = audio.getChannelData(0);
  if (audio.numberOfChannels > 1) {
    const other = audio.getChannelData(1), mix = new Float32Array(mono.length);
    for (let i = 0; i < mono.length; i++) mix[i] = (mono[i] + other[i]) / 2;
    mono = mix;
  }
  const per = SPLIT_SEC * audio.sampleRate, parts = [];
  for (let start = 0; start < mono.length; start += per) {
    const slice = mono.subarray(start, Math.min(start + per, mono.length));
    parts.push({ blob: wav(slice, audio.sampleRate), duration: slice.length / audio.sampleRate });
  }
  return { parts, duration: mono.length / audio.sampleRate };
}

async function importFile(file) {
  if (!file) return;
  toast('Ruošiamas failas…');
  const id = uid();
  const title = file.name.replace(/\.[^.]+$/, '').trim() || 'Įkeltas įrašas';
  let duration = await mediaDuration(file);
  const segs = [];
  if (file.size <= MAX_UPLOAD) {
    segs.push({ blob: new Blob([file], { type: file.type || 'audio/mp4' }), mime: file.type || 'audio/mp4', duration });
  } else {
    try {
      const { parts, duration: d } = await splitAudio(file);
      duration = d;
      parts.forEach(p => segs.push({ blob: p.blob, mime: 'audio/wav', duration: p.duration }));
    } catch {
      toast('Nepavyko apdoroti šio failo telefone. Pabandykite trumpesnį įrašą.');
      return;
    }
  }
  const rec = { id, title, createdAt: file.lastModified || Date.now(), duration, status: 'transcribing', recordingDone: true, source: 'file' };
  await DB.put('recs', rec);
  for (let i = 0; i < segs.length; i++) await DB.put('segs', { recId: id, idx: i, text: null, ...segs[i] });
  Queue.kick(id);
  UI.go('detail', { id });
}

// ---------- Eksportas ----------
function dialogue(rec) {
  const lines = getLines(rec), turns = rec.analysis?.speaker_turns || [];
  if (!turns.length) return lines.map(l => ({ speaker: '', t: l.t, text: l.x }));
  return turns.map((tu, i) => {
    const end = turns[i + 1]?.start_line ?? lines.length;
    const part = lines.slice(tu.start_line, end);
    return { speaker: tu.speaker, t: part[0]?.t ?? null, text: part.map(l => l.x).join(' ') };
  }).filter(b => b.text);
}

function markdown(rec) {
  const a = rec.analysis;
  let md = `# ${rec.title}\n${fmtDate(rec.createdAt)} · ${fmtDur(rec.duration)}\n`;
  if (a) {
    md += `\n## Santrauka\n${a.summary}\n`;
    if (a.participants?.length) md += `\n## Dalyviai\n${a.participants.map(p => '- ' + p).join('\n')}\n`;
    if (a.agreements?.length) md += `\n## Susitarimai\n${a.agreements.map((x, i) => `- [${(rec.done || []).includes(i) ? 'x' : ' '}] ${x.decision}${x.owner ? ' — atsakingas: ' + x.owner : ''}${x.deadline ? ' (terminas: ' + x.deadline + ')' : ''}`).join('\n')}\n`;
    if (a.topics?.length) md += `\n## Temos\n${a.topics.map((t, i) => `\n### ${i + 1}. ${t.title}\n${t.summary}\n${t.key_points.map(k => '- ' + k).join('\n')}`).join('\n')}\n`;
    if (a.open_questions?.length) md += `\n## Atviri klausimai\n${a.open_questions.map(q => '- ' + q).join('\n')}\n`;
  } else if (rec.pasted) {
    md += `\n${rec.pasted}\n`;
  }
  if (rec.transcript) {
    const d = dialogue(rec);
    md += `\n## Pokalbis\n` + (a?.speaker_turns?.length
      ? d.map(b => `**${b.speaker}**${b.t != null ? ' (' + fmtDur(b.t) + ')' : ''}: ${b.text}`).join('\n\n')
      : rec.transcript) + '\n';
  }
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

async function shareRec(id) {
  const rec = await DB.get('recs', id);
  if (!rec) return;
  if (!rec.transcript && !rec.pasted) { toast('Šis įrašas dar neapdorotas.'); return; }
  share(markdown(rec), rec.title);
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
}

// ---------- Ekranai ----------
const STATUS = {
  recording: ['Įrašoma', 'busy'], transcribing: ['Verčiama į tekstą', 'busy'],
  transcribed: ['Laukia analizės', 'wait'], analyzing: ['Analizuojama', 'busy'],
  done: ['Paruošta', 'done'], failed: ['Klaida', 'failed'],
};
const badge = s => {
  const [label, cls] = STATUS[s] || ['', ''];
  return `<span class="badge ${cls}">${cls === 'busy' ? '<span class="spinner sm"></span> ' : ''}${label}</span>`;
};
const SPEAKER_COLORS = 4;
const speakerClass = (name, map) => {
  if (!(name in map)) map[name] = Object.keys(map).length % SPEAKER_COLORS;
  return 'spk' + map[name];
};
const recText = r => [r.title, r.transcript, r.pasted, r.analysis?.summary,
  ...(r.analysis?.agreements || []).map(x => `${x.decision} ${x.owner} ${x.deadline}`),
  ...(r.analysis?.topics || []).map(t => `${t.title} ${t.summary} ${t.key_points.join(' ')}`),
].filter(Boolean).join(' ').toLowerCase();

const ICON = {
  share: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V3M7.5 7.5 12 3l4.5 4.5M5 12v7.5h14V12"/></svg>',
  trash: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5"/></svg>',
  upload: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4M7 9l5-5 5 5M4 15v5h16v-5"/></svg>',
};

const UI = {
  view: { name: 'list' },
  tab: 'summary',
  listTab: 'recs',
  q: '',
  showDone: false,

  go(name, extra = {}) {
    this.view = { name, ...extra };
    if (name === 'detail') this.tab = 'summary';
    window.scrollTo(0, 0);
    this.render();
  },

  refresh() {
    const el = document.activeElement;
    if (el && /INPUT|TEXTAREA|SELECT/.test(el.tagName) && el.type !== 'checkbox' && el.type !== 'file') return; // nekeičiame ekrano, kol rašote
    if ($$('audio').some(a => !a.paused)) return; // ir kol klausotės
    if (this.view.name === 'list') this.list(true);
    else if (this.view.name === 'detail') this.render();
  },

  async render() {
    const v = this.view;
    $('#back').hidden = v.name === 'list';
    $('#gear').hidden = v.name !== 'list';
    if (v.name === 'list') return this.list();
    if (v.name === 'record') return this.record();
    if (v.name === 'detail') return this.detail(v.id);
    if (v.name === 'settings') return this.settings();
    if (v.name === 'keys') return this.keysReceived();
  },

  // ----- Sąrašas: pokalbiai ir susitarimai -----
  async list(onlyResults) {
    $('#title').textContent = 'Pokalbiai';
    this.recs = (await DB.all('recs')).sort((a, b) => b.createdAt - a.createdAt);
    if (this.view.name !== 'list') return;
    if (onlyResults && $('#results')) return this.results();
    const hasKey = !!S.get('key.' + S.get('stt', 'groq'));
    $('#view').innerHTML = `
      ${hasKey ? '' : `<div class="card setup">
        <h3>Pradžiai – Groq raktas</h3>
        <p class="muted small">Nukopijuokite raktą (<b>gsk_…</b>) ir paspauskite „Įklijuoti“. Arba kompiuteryje atidarykite šią programėlę → ⚙︎ → „QR kodas“ ir nuskenuokite telefono kamera.</p>
        <div class="actions"><button class="btn primary" id="pasteKey">Įklijuoti raktą</button><button class="btn" id="openSettings">Nustatymai</button></div>
      </div>`}
      <div class="tabs" role="tablist">
        ${[['recs', 'Pokalbiai'], ['tasks', 'Susitarimai']].map(([k, l]) => `<button role="tab" data-list="${k}" aria-selected="${k === this.listTab}">${l}</button>`).join('')}
      </div>
      ${this.listTab === 'recs'
        ? `<input type="search" id="q" class="search" placeholder="Ieškoti pokalbiuose…" value="${esc(this.q)}" enterkeyhint="search">`
        : `<label class="check" style="margin:0 0 12px"><input type="checkbox" id="showDone" ${this.showDone ? 'checked' : ''}> Rodyti ir atliktus</label>`}
      <div id="results"></div>
      <div class="bottombar">
        <button class="fab" id="new"><span class="dot"></span>Įrašyti pokalbį</button>
        <label class="upl" for="file" aria-label="Įkelti garso failą">${ICON.upload}<span>Įkelti</span></label>
        <input type="file" id="file" class="vh" accept="audio/*,.m4a,.mp3,.wav,.aac,.ogg,.webm,.mp4">
      </div>`;
    $('#pasteKey')?.addEventListener('click', async () => { if (await pasteKeys()) this.list(); });
    $('#openSettings')?.addEventListener('click', () => this.go('settings'));
    $$('[data-list]').forEach(b => b.addEventListener('click', () => { this.listTab = b.dataset.list; this.list(); }));
    $('#q')?.addEventListener('input', e => { this.q = e.target.value; this.results(); });
    $('#showDone')?.addEventListener('change', e => { this.showDone = e.target.checked; this.results(); });
    $('#new').addEventListener('click', () => this.go('record'));
    $('#file').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; importFile(f); });
    this.results();
  },

  results() {
    const box = $('#results');
    if (!box) return;
    const recs = this.recs || [];
    if (this.listTab === 'tasks') return this.tasks(box, recs);

    if (!recs.length) {
      box.innerHTML = `<div class="empty">
        <svg width="72" height="72" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="9" y="2.5" width="6" height="12" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>
        <h2>Dar nėra įrašų</h2>
        <p class="muted">Įrašykite pokalbį arba įkelkite garso failą – programėlė paruoš tekstą, santrauką, temas ir susitarimus.</p></div>`;
      return;
    }
    const words = this.q.toLowerCase().split(/\s+/).filter(Boolean);
    const found = words.length ? recs.filter(r => { const t = recText(r); return words.every(w => t.includes(w)); }) : recs;
    if (!found.length) { box.innerHTML = `<p class="muted center">Nieko nerasta.</p>`; return; }
    const snippet = r => {
      if (!words.length) return '';
      const t = (r.transcript || r.analysis?.summary || '').replace(/\s+/g, ' ');
      const i = t.toLowerCase().indexOf(words[0]);
      if (i < 0) return '';
      const s = Math.max(0, i - 40);
      return `<span class="snip">${s ? '…' : ''}${esc(t.slice(s, i))}<mark>${esc(t.slice(i, i + words[0].length))}</mark>${esc(t.slice(i + words[0].length, i + 80))}…</span>`;
    };
    box.innerHTML = `<div class="list">${found.map(r => `
      <div class="row" data-id="${esc(r.id)}">
        <button class="item">
          <b>${esc(r.title)}</b>
          ${snippet(r)}
          <span class="meta"><span>${esc(fmtDate(r.createdAt))}</span><span>${esc(fmtDur(r.duration))}</span>${r.source === 'file' ? '<span>įkeltas</span>' : ''}${badge(r.status)}</span>
        </button>
        <div class="acts">
          <button class="act share">${ICON.share}<span>Persiųsti</span></button>
          <button class="act del">${ICON.trash}<span>Ištrinti</span></button>
        </div>
      </div>`).join('')}</div>
      ${S.get('swiped') ? '' : '<p class="hint center">Patraukite pokalbį į kairę – persiųsti arba ištrinti.</p>'}`;

    const rows = $$('.row', box);
    rows.forEach(row => {
      const id = row.dataset.id;
      row.addEventListener('scroll', () => {
        if (row.scrollLeft > 20) {
          rows.forEach(o => { if (o !== row && o.scrollLeft > 0) o.scrollTo({ left: 0, behavior: 'smooth' }); });
          if (!S.get('swiped')) S.set('swiped', '1');
        }
      }, { passive: true });
      $('.item', row).addEventListener('click', () => {
        if (row.scrollLeft > 20) row.scrollTo({ left: 0, behavior: 'smooth' });
        else this.go('detail', { id });
      });
      $('.share', row).addEventListener('click', () => shareRec(id));
      const del = $('.del', row);
      del.addEventListener('click', async () => {
        if (!del.dataset.armed) {
          del.dataset.armed = '1';
          $('span', del).textContent = 'Tikrai?';
          setTimeout(() => { if (del.isConnected) { delete del.dataset.armed; $('span', del).textContent = 'Ištrinti'; } }, 3000);
          return;
        }
        await DB.remove(id);
        toast('Ištrinta.');
        this.list(true);
      });
    });
  },

  tasks(box, recs) {
    const items = recs.flatMap(r => (r.analysis?.agreements || []).map((a, i) => ({ r, a, i, done: (r.done || []).includes(i) })));
    const shown = items.filter(x => this.showDone || !x.done);
    const open = items.filter(x => !x.done).length;
    if (!items.length) {
      box.innerHTML = `<p class="muted center">Susitarimų dar nėra. Jie atsiras, kai pokalbiai bus išanalizuoti per Claude API.</p>`;
      return;
    }
    box.innerHTML = `<p class="muted small">Neatlikta: <b>${open}</b> iš ${items.length}</p>
      ${shown.length ? shown.map(x => `
      <div class="card task ${x.done ? 'isdone' : ''}">
        <label class="tick"><input type="checkbox" data-rec="${esc(x.r.id)}" data-i="${x.i}" ${x.done ? 'checked' : ''} aria-label="Atlikta"></label>
        <div>
          <p>${esc(x.a.decision)}</p>
          <div class="tags">${x.a.owner ? `<span>Atsakingas: <b>${esc(x.a.owner)}</b></span>` : ''}${x.a.deadline ? `<span>Terminas: <b>${esc(x.a.deadline)}</b></span>` : ''}</div>
          <button class="link" data-open="${esc(x.r.id)}">${esc(x.r.title)} · ${esc(fmtDate(x.r.createdAt))}</button>
        </div>
      </div>`).join('') : '<p class="muted center">Visi susitarimai atlikti.</p>'}`;
    $$('input[data-rec]', box).forEach(cb => cb.addEventListener('change', async () => {
      await toggleDone(cb.dataset.rec, Number(cb.dataset.i), cb.checked);
      this.list(true);
    }));
    $$('[data-open]', box).forEach(b => b.addEventListener('click', () => { this.go('detail', { id: b.dataset.open }); this.tab = 'agree'; this.render(); }));
  },

  // ----- Įrašymas -----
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
        <p class="note">Įrašymo metu laikykite programėlę atidarytą – užrakinus ekraną ar perjungus programėlę, iPhone įrašymą sustabdo. Ekranas neužges savaime.</p>
      </div>`;
    this.levels = new Array(32).fill(0);
    this.lastState = null;
    this.tick(true);
  },

  tick(force) {
    if (this.view.name !== 'record' || !$('#clock')) return;
    const a = Rec.active;
    $('#clock').textContent = fmtDur(a?.total || 0);
    this.levels.shift();
    this.levels.push(Rec.level());
    const wave = $('#wave');
    wave.classList.toggle('on', !!a && !a.paused);
    $$('i', wave).forEach((el, i) => { el.style.height = (6 + this.levels[i] * 80) + 'px'; });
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

  // ----- Pokalbio rezultatai -----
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
      const partial = !rec.transcript && segs.some(s => s.text) ? buildLines(segs.filter(s => s.text)) : null;
      const blocks = partial ? partial.map(l => ({ speaker: '', t: l.t, text: l.x })) : dialogue(rec);
      const colors = {};
      body = blocks.length
        ? `<div class="actions"><button class="btn" id="copyText">Kopijuoti tekstą</button></div>
           ${a?.speaker_turns?.length > 1 ? '<p class="hint" style="margin-top:0">Kalbėtojai nustatyti pagal pokalbio turinį, ne pagal balsą – gali pasitaikyti netikslumų.</p>' : ''}
           <div class="card dialog">${blocks.map(b => `<div class="turn">
              <div class="who">${b.speaker ? `<b class="${speakerClass(b.speaker, colors)}">${esc(b.speaker)}</b>` : ''}${b.t != null ? `<span>${esc(fmtDur(b.t))}</span>` : ''}</div>
              <p>${esc(b.text)}</p></div>`).join('')}</div>`
        : `<p class="muted center">Tekstas dar ruošiamas.</p>`;
    } else if (t === 'audio') {
      body = segs.length
        ? segs.map(s => `<div class="card"><h3>${segs.length > 1 ? `${s.idx + 1} dalis · ` : ''}${esc(fmtDur(s.duration))}</h3><audio controls preload="none" data-idx="${s.idx}"></audio></div>`).join('')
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
        ? a.agreements.map((x, i) => {
            const done = (rec.done || []).includes(i);
            return `<div class="card task agree ${done ? 'isdone' : ''}">
              <label class="tick"><input type="checkbox" data-i="${i}" ${done ? 'checked' : ''} aria-label="Atlikta"></label>
              <div><p>${esc(x.decision)}</p>
              <div class="tags">${x.owner ? `<span>Atsakingas: <b>${esc(x.owner)}</b></span>` : ''}${x.deadline ? `<span>Terminas: <b>${esc(x.deadline)}</b></span>` : ''}</div></div></div>`;
          }).join('')
        : `<p class="muted center">Konkrečių susitarimų nerasta.</p>`;
    } else if (t === 'topics') {
      body = (a.topics || []).map((tp, i) => `<details class="card topic" ${i === 0 ? 'open' : ''}>
          <summary><span class="n">${i + 1}</span><span>${esc(tp.title)}</span></summary>
          <p class="muted" style="margin:0 0 8px">${esc(tp.summary)}</p>
          <ul>${tp.key_points.map(k => `<li>${esc(k)}</li>`).join('')}</ul></details>`).join('') || `<p class="muted center">Temų nerasta.</p>`;
    }

    $('#view').innerHTML = `
      <div class="head"><span>${esc(fmtDate(rec.createdAt))}</span><span>${esc(fmtDur(rec.duration))}</span>${rec.source === 'file' ? '<span>įkeltas failas</span>' : ''}${badge(rec.status)}</div>
      ${status}${analyzeBox}
      <div class="tabs" role="tablist">${tabs.map(([k, l]) => `<button role="tab" data-tab="${k}" aria-selected="${k === t}">${l}</button>`).join('')}</div>
      ${body}
      <div class="actions" style="margin-top:24px">
        <button class="btn" id="share" ${rec.transcript ? '' : 'disabled'}>${ICON.share} Persiųsti</button>
        <button class="btn" id="rename">Pervadinti</button>
        ${a || rec.pasted ? `<button class="btn" id="reanalyze" ${busy ? 'disabled' : ''}>Analizuoti iš naujo</button>` : ''}
        <button class="btn red" id="del">${ICON.trash} Ištrinti</button>
      </div>
      <div id="dialog"></div>`;

    $$('[data-tab]').forEach(b => b.addEventListener('click', () => { this.tab = b.dataset.tab; this.render(); }));
    $$('audio[data-idx]').forEach(el => {
      const s = segs.find(x => x.idx === Number(el.dataset.idx));
      el.src = URL.createObjectURL(s.blob);
    });
    $$('.task input[data-i]').forEach(cb => cb.addEventListener('change', async () => {
      await toggleDone(id, Number(cb.dataset.i), cb.checked);
      this.render();
    }));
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
    $('#copyText')?.addEventListener('click', () => copy(markdown(rec).split('## Pokalbis\n')[1] || rec.transcript || '', 'Tekstas nukopijuotas.'));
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
        <div class="actions"><button class="btn danger" id="yesDel">Ištrinti</button><button class="btn" id="noDel">Atšaukti</button></div></div>`;
      $('#dialog').scrollIntoView({ behavior: 'smooth' });
      $('#yesDel').addEventListener('click', async () => { await DB.remove(id); this.go('list'); });
      $('#noDel').addEventListener('click', () => { $('#dialog').innerHTML = ''; });
    });
  },

  // ----- Nustatymai -----
  settings() {
    $('#title').textContent = 'Nustatymai';
    const stt = S.get('stt', 'groq'), model = S.get('claudeModel', 'claude-opus-5-5');
    const phone = standalone() || /iPhone|iPad|Android/.test(navigator.userAgent);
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
          <div class="inline"><input type="password" id="sttKey" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(S.get('key.' + stt))}"><button type="button" class="btn" id="pasteHere">Įklijuoti</button></div>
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
        <button class="btn primary" type="submit" style="width:100%">Išsaugoti</button>
        <fieldset style="margin-top:28px">
          <legend>Perkelti raktus į ${phone ? 'kitą įrenginį' : 'telefoną'}</legend>
          <p class="hint" style="margin-top:0">Įveskite raktus čia, išsaugokite ir paspauskite „QR kodas“. Nuskenuokite jį iPhone kamera – raktai bus perkelti be kopijavimo.</p>
          <div class="actions"><button type="button" class="btn" id="showQr">QR kodas</button><button type="button" class="btn" id="copyCode">Kopijuoti perkėlimo kodą</button></div>
          <div id="qr"></div>
        </fieldset>
        <fieldset>
          <legend>Privatumas</legend>
          <p class="hint" style="margin-top:0">Įrašai ir raktai saugomi tik šiame įrenginyje. Apdorojimui garsas siunčiamas pasirinktai paslaugai (Groq ar OpenAI), o tekstas – Anthropic. QR kode yra jūsų raktai – nerodykite jo kitiems. Svarbius pokalbius eksportuokite („Persiųsti“).</p>
        </fieldset>
      </form>`;
    const hint = () => {
      const p = STT[$('#stt').value];
      $('#sttHint').innerHTML = `Raktą gausite <a href="${p.keys}" target="_blank" rel="noopener">${p.keys.replace('https://', '')}</a>. Jis prasideda ${p === STT.groq ? '<b>gsk_</b>' : '<b>sk-</b>'}.`;
    };
    hint();
    const save = () => {
      const id = $('#stt').value;
      S.set('stt', id);
      S.set('key.' + id, $('#sttKey').value.trim());
      S.set('lang', $('#lang').value);
      S.set('key.claude', $('#claudeKey').value.trim());
      S.set('claudeModel', $('#model').value);
      S.set('auto', $('#auto').checked ? '1' : '0');
    };
    $('#stt').addEventListener('change', () => { $('#sttKey').value = S.get('key.' + $('#stt').value); hint(); });
    $('#pasteHere').addEventListener('click', async () => {
      try {
        const text = (await navigator.clipboard.readText()).trim();
        if (applyPasted(text) && /POKALBIAI:|#raktai=/.test(text)) { toast('Raktai perkelti ✓'); this.settings(); return; }
        $('#sttKey').value = text;
      } catch { toast('Nepavyko perskaityti iškarpinės – įklijuokite ranka.'); }
    });
    $('#showQr').addEventListener('click', async () => {
      save();
      if (!S.get('key.groq') && !S.get('key.openai') && !S.get('key.claude')) { toast('Pirmiausia įveskite raktą.'); return; }
      try {
        await loadScript('qrcode.js');
        const qr = window.qrcode(0, 'M');
        qr.addData(location.origin + location.pathname + '#raktai=' + exportKeys());
        qr.make();
        $('#qr').innerHTML = `<div class="qr">${qr.createSvgTag({ cellSize: 6, margin: 3, scalable: true })}</div>
          <p class="hint center">Atidarykite iPhone <b>Kamerą</b>, nukreipkite į kodą ir paspauskite pasirodžiusią nuorodą.</p>`;
        $('#qr').scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch { toast('Nepavyko sukurti QR kodo.'); }
    });
    $('#copyCode').addEventListener('click', () => { save(); copy('POKALBIAI:' + exportKeys(), 'Kodas nukopijuotas. Kitame įrenginyje: ⚙︎ → „Įklijuoti“.'); });
    $('#form').addEventListener('submit', e => {
      e.preventDefault();
      save();
      document.activeElement?.blur();
      toast('Išsaugota.');
      this.go('list');
    });
  },

  // ----- Atidaryta per QR kodą -----
  keysReceived() {
    $('#title').textContent = 'Raktai gauti';
    $('#back').hidden = false;
    const code = 'POKALBIAI:' + exportKeys();
    $('#view').innerHTML = `
      <div class="card setup">
        <h3>✓ Raktai išsaugoti</h3>
        ${standalone()
          ? '<p>Galite pradėti įrašinėti.</p><button class="btn primary" id="go">Pradėti</button>'
          : `<p>Raktai išsaugoti šioje Safari kortelėje. <b>Programėlė pradžios ekrane turi atskirą atmintį</b>, todėl:</p>
             <ol>
               <li>Paspauskite <b>„Kopijuoti raktus“</b>.</li>
               <li>Jei programėlės pradžios ekrane dar nėra: Safari apačioje „Bendrinti“ → „Pridėti prie pradžios ekrano“.</li>
               <li>Atidarykite programėlę „Pokalbiai“ ir paspauskite <b>„Įklijuoti raktą“</b>.</li>
             </ol>
             <div class="actions"><button class="btn primary" id="copyKeys">Kopijuoti raktus</button><button class="btn" id="go">Naudoti čia, Safari</button></div>`}
      </div>`;
    $('#copyKeys')?.addEventListener('click', () => copy(code, 'Nukopijuota! Dabar atidarykite programėlę ir paspauskite „Įklijuoti raktą“.'));
    $('#go').addEventListener('click', () => this.go('list'));
  },
};
window.UI = UI;

async function toggleDone(id, i, on) {
  const rec = await DB.get('recs', id);
  if (!rec) return;
  const set = new Set(rec.done || []);
  on ? set.add(i) : set.delete(i);
  rec.done = [...set];
  await DB.put('recs', rec);
}

function loadScript(src) {
  if (window.qrcode) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = rej;
    document.head.appendChild(s);
  });
}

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
  // Atidaryta per QR kodą: išsaugome raktus ir išvalome adresą.
  const m = location.hash.match(/raktai=([A-Za-z0-9_-]+)/);
  let fromQr = false;
  if (m) {
    try { fromQr = importKeys(m[1]) > 0; } catch {}
    history.replaceState(null, '', location.pathname + location.search);
  }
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
  fromQr ? UI.go('keys') : UI.render();
})();
