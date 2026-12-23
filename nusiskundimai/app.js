const TO = 'ks@getz.lt';
// Android programėlės (android/) tiltas: pati prisega nuotraukas prie laiško. Naršyklėje jo nėra.
const native = window.Native;

// qty: kiekio lauko pavadinimas; line: žodis laiške; needItem: ar būtina nurodyti prekę
const PROBLEMS = [
  { name: 'Prekių trūkumas', qty: 'Trūksta, vnt.', line: 'trūksta', needItem: true },
  { name: 'Prekių perteklius', qty: 'Per daug, vnt.', line: 'per daug', needItem: true },
  { name: 'Ne ta prekė', qty: 'Gauta, vnt.', line: 'gauta ne ta prekė', needItem: true },
  { name: 'Sugadinta prekė', qty: 'Sugadinta, vnt.', line: 'sugadinta', needItem: true },
  { name: 'Vėluoja pristatymas', qty: 'Kiekis, vnt.', line: 'kiekis', needItem: false },
  { name: 'Kita', qty: 'Kiekis, vnt.', line: 'kiekis', needItem: false },
];
const SOLUTIONS = ['Pristatyti trūkstamas prekes', 'Pakeisti prekę', 'Kreditinė sąskaita', 'Atsiimti prekes', 'Pateikti informaciją'];
const FIELDS = ['client', 'order', 'place', 'problemOther', 'desc', 'solutionNote'];

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const one = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const blank = () => ({ client: '', order: '', place: '', problem: '', problemOther: '', items: [{ code: '', qty: '' }], desc: '', solutions: [], solutionNote: '', photos: [], preparing: false });

/* ---------- Saugykla: IndexedDB (nuotraukos netelpa į localStorage) ---------- */
let dbp;
const db = () => dbp ??= new Promise((ok, no) => {
  const r = indexedDB.open('nusiskundimai', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('cases', { keyPath: 'id' }); r.result.createObjectStore('draft'); };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
async function tx(stores, mode, fn) {
  const t = (await db()).transaction(stores, mode);
  const req = fn(t);
  return new Promise((ok, no) => { t.oncomplete = () => ok(req?.result); t.onerror = t.onabort = () => no(t.error); });
}

let draft = blank(), cases = [];

let saveTimer;
const storageFailed = () => toast('Nepavyko išsaugoti telefone. Patikrinkite, ar yra laisvos vietos.');
function saveDraft() {
  clearTimeout(saveTimer);
  return tx('draft', 'readwrite', t => { t.objectStore('draft').put(draft, 'now'); }).catch(storageFailed);
}
const saveSoon = () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveDraft, 300); };
addEventListener('pagehide', saveDraft);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveDraft(); });

/* ---------- Laiškas ---------- */
const problemOf = c => PROBLEMS.find(p => p.name === c.problem);
const problemText = c => c.problem === 'Kita' ? one(c.problemOther) : c.problem;
const usedItems = c => c.items.filter(i => one(i.code) || one(i.qty));
// „|“ yra temos skirtukas, todėl pačiuose laukuose jo palikti negalima
const subjectOf = c => [c.client, c.order, problemText(c)].map(s => one(s.replaceAll('|', ' '))).join(' | ');

function bodyOf(c) {
  const p = problemOf(c), items = usedItems(c);
  const out = [
    'Sveiki,', '', 'registruojame kliento nusiskundimą.', '',
    `Klientas: ${one(c.client)}`,
    `Užsakymo arba sąskaitos nr.: ${one(c.order)}`,
    `Parduotuvė / pristatymo adresas: ${one(c.place)}`,
    `Problema: ${problemText(c)}`,
  ];
  if (items.length) out.push('', 'Prekės:', ...items.map((i, n) => `${n + 1}. ${one(i.code)} – ${p.line} ${one(i.qty)} vnt.`));
  out.push('', `Aprašymas: ${c.desc.trim()}`);
  out.push('', `Pageidaujamas sprendimas: ${[...c.solutions, one(c.solutionNote)].filter(Boolean).join('; ')}`);
  if (c.photos.length) out.push('', `Nuotraukos: ${c.photos.length} vnt.`);
  return out.join('\n');
}
const mailto = c => `mailto:${TO}?subject=${encodeURIComponent(subjectOf(c))}&body=${encodeURIComponent(bodyOf(c).replaceAll('\n', '\r\n'))}`;

/* ---------- Forma ---------- */
$('problems').innerHTML = PROBLEMS.map(p => `<label><input type="radio" name="problem" value="${p.name}"><span>${p.name}</span></label>`).join('');
$('solutions').innerHTML = SOLUTIONS.map(s => `<label><input type="checkbox" name="solution" value="${s}"><span>${s}</span></label>`).join('');

function renderForm() {
  clearErrors();
  for (const f of FIELDS) $(f).value = draft[f];
  for (const r of document.getElementsByName('problem')) r.checked = r.value === draft.problem;
  for (const r of document.getElementsByName('solution')) r.checked = draft.solutions.includes(r.value);
  $('otherBox').hidden = draft.problem !== 'Kita';
  renderItems(); renderPhotos(); checkDup();
}

function renderItems() {
  const qty = problemOf(draft)?.qty ?? 'Kiekis, vnt.';
  $('items').innerHTML = draft.items.map((it, n) => `<div class="prod" data-n="${n}">
    <div><label for="code${n}">Prekės arba brūkšn. kodas</label><div class="code">
      <input id="code${n}" data-k="code" value="${esc(it.code)}" autocomplete="off" autocorrect="off" autocapitalize="characters" spellcheck="false">
      <button type="button" data-scan aria-label="Skenuoti brūkšninį kodą"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 7V4h4M17 4h4v3M21 17v3h-4M7 20H3v-3M7 8v8M10.5 8v8M13.5 8v8M17 8v8"/></svg></button>
    </div></div>
    <div><label for="qty${n}">${qty}</label><input id="qty${n}" data-k="qty" inputmode="numeric" value="${esc(it.qty)}" autocomplete="off"></div>
    ${draft.items.length > 1 ? '<button type="button" class="drop" data-drop>Pašalinti prekę</button>' : ''}
  </div>`).join('');
}

let urls = [];
function renderPhotos() {
  urls.forEach(URL.revokeObjectURL);
  urls = draft.photos.map(b => URL.createObjectURL(b));
  $('photos').innerHTML = urls.map((u, n) => `<div><img src="${u}" alt="Nuotrauka ${n + 1}"><button type="button" data-n="${n}" aria-label="Pašalinti nuotrauką ${n + 1}">×</button></div>`).join('');
}

const orderKey = s => one(s).toUpperCase().replace(/\s/g, '');
function checkDup() {
  const k = orderKey(draft.order);
  const old = k && cases.find(c => orderKey(c.order) === k);
  $('dup').hidden = !old;
  if (old) $('dup').textContent = `Šis numeris jau registruotas ${day(old.sentAt)} (${problemText(old)}). Jei tai tas pats nusiskundimas, atsakykite toje pačioje laiškų gijoje.`;
}

$('form').addEventListener('input', e => {
  const el = e.target;
  if (FIELDS.includes(el.id)) draft[el.id] = el.value;
  else if (el.dataset.k) draft.items[el.closest('.prod').dataset.n][el.dataset.k] = el.value;
  else if (el.name === 'problem') { draft.problem = el.value; $('otherBox').hidden = el.value !== 'Kita'; clearErrors(); renderItems(); }
  else if (el.name === 'solution') draft.solutions = [...document.getElementsByName('solution')].filter(x => x.checked).map(x => x.value);
  else return;
  if (el.id === 'order') checkDup();
  if (el.classList.contains('bad')) { el.classList.remove('bad'); el.removeAttribute('aria-invalid'); }
  saveSoon();
});
$('client').addEventListener('change', () => {
  const known = cases.find(c => one(c.client) === one(draft.client));
  if (known && !draft.place) { draft.place = $('place').value = known.place; saveSoon(); }
});
$('order').addEventListener('change', () => { draft.order = $('order').value = one(draft.order).toUpperCase(); saveSoon(); });

$('addItem').onclick = () => { draft.items.push({ code: '', qty: '' }); renderItems(); $(`code${draft.items.length - 1}`).focus(); saveSoon(); };
$('items').onclick = e => {
  const n = +e.target.closest('.prod')?.dataset.n;
  if (e.target.closest('[data-drop]')) { draft.items.splice(n, 1); renderItems(); saveSoon(); }
  if (e.target.closest('[data-scan]')) scan(n);
};

async function shrink(file) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const cv = Object.assign(document.createElement('canvas'), { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) });
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
  bmp.close();
  return toBlob(cv, 'image/jpeg', .85);
}
const toBlob = (cv, type, q) => new Promise((ok, no) => cv.toBlob(b => b ? ok(b) : no(new Error('toBlob')), type, q));

$('photoInput').onchange = async e => {
  const files = [...e.target.files], target = draft;
  e.target.value = '';
  for (const f of files) {
    try { target.photos.push(await shrink(f)); } catch { toast(`Nepavyko atidaryti nuotraukos ${f.name}`); }
  }
  if (target === draft) { renderPhotos(); saveDraft(); }
};
$('photos').onclick = e => {
  const b = e.target.closest('button');
  if (b) { draft.photos.splice(+b.dataset.n, 1); renderPhotos(); saveDraft(); }
};
$('clear').onclick = () => {
  if (confirm('Išvalyti visą formą?')) { draft = blank(); renderForm(); saveDraft(); scrollTo(0, 0); }
};

/* ---------- Tikrinimas ---------- */
function clearErrors() {
  document.querySelectorAll('.err').forEach(x => x.remove());
  document.querySelectorAll('.bad').forEach(x => { x.classList.remove('bad'); x.removeAttribute('aria-invalid'); });
}
function validate() {
  clearErrors();
  let first;
  const fail = (el, msg, after = el) => {
    after.insertAdjacentHTML(after.matches('.prod, fieldset') ? 'beforeend' : 'afterend', `<p class="err">${msg}</p>`);
    if (el.matches('input:not([type=radio]), textarea')) { el.classList.add('bad'); el.setAttribute('aria-invalid', 'true'); }
    first ??= el;
  };
  if (!one(draft.client)) fail($('client'), 'Įrašykite klientą.');
  if (!one(draft.order)) fail($('order'), 'Įrašykite užsakymo arba sąskaitos numerį.');
  if (!one(draft.place)) fail($('place'), 'Įrašykite parduotuvę arba adresą.');
  if (!draft.problem) fail(document.getElementsByName('problem')[0], 'Pasirinkite problemą.', $('problemBox'));
  if (draft.problem === 'Kita' && !one(draft.problemOther)) fail($('problemOther'), 'Trumpai įvardykite problemą.');
  draft.items.forEach((it, n) => {
    const code = one(it.code), qty = one(it.qty), box = $(`code${n}`).closest('.prod');
    const required = n === 0 && problemOf(draft)?.needItem;
    if (!code && !qty && !required) return;
    if (!code) fail($(`code${n}`), 'Įrašykite arba nuskenuokite prekės kodą.', box);
    if (!/^\d+([.,]\d+)?$/.test(qty) || !parseFloat(qty.replace(',', '.'))) fail($(`qty${n}`), 'Nurodykite kiekį skaičiumi.', box);
  });
  if (!draft.desc.trim()) fail($('desc'), 'Trumpai aprašykite problemą.');
  if (!draft.solutions.length && !one(draft.solutionNote)) fail(document.getElementsByName('solution')[0], 'Pasirinkite arba įrašykite pageidaujamą sprendimą.', $('solutions').parentElement);
  first?.focus({ preventScroll: true });
  first?.closest('div, section')?.scrollIntoView({ block: 'center' });
  return !first;
}

/* ---------- Siuntimas ---------- */
$('form').onsubmit = e => { e.preventDefault(); if (validate()) openSend(); };

const toBase64 = blob => new Promise((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = () => no(r.error);
  r.readAsDataURL(blob);
});
const shareFiles = () => draft.photos.map((b, n) => new File([b], `nuotrauka-${n + 1}.jpg`, { type: 'image/jpeg' }));
function openSend() {
  $('pTo').textContent = TO;
  $('pSubject').textContent = subjectOf(draft);
  $('pBody').textContent = bodyOf(draft);
  $('openMail').href = mailto(draft);
  $('photoStep').hidden = !!native || !draft.photos.length;
  $('photoAuto').hidden = !native || !draft.photos.length;
  $('share').hidden = !!native || !(draft.photos.length && navigator.canShare?.({ files: shareFiles() }));
  $('sendTitle').textContent = draft.preparing ? 'Ar laiškas išsiųstas?' : 'Laiškas paruoštas';
  $('sendDlg').showModal();
}
// Telefonas gali perkrauti programėlę, kol atidarytas paštas, todėl būsena išsaugoma
$('openMail').onclick = async e => {
  if (native) {
    e.preventDefault();
    const photos = await Promise.all(draft.photos.map(toBase64));
    native.send(TO, subjectOf(draft), bodyOf(draft), JSON.stringify(photos));
  }
  draft.preparing = true; saveDraft();
  setTimeout(() => { $('sendTitle').textContent = 'Ar laiškas išsiųstas?'; }, 600);
};
$('closeSend').onclick = () => $('sendDlg').close();
$('sendDlg').addEventListener('close', () => { draft.preparing = false; saveDraft(); });
$('markSent').onclick = async () => {
  const rec = { ...draft, id: newId(), sentAt: Date.now(), done: false };
  delete rec.preparing;
  try {
    await tx(['cases', 'draft'], 'readwrite', t => { t.objectStore('cases').put(rec); t.objectStore('draft').put(blank(), 'now'); });
  } catch { return storageFailed(); }
  cases.unshift(rec);
  draft = blank();
  $('sendDlg').close();
  renderForm(); renderClients(); show('list');
  toast('Įrašyta į registrą');
  navigator.storage?.persist?.();
};

async function copy(text, msg) {
  try { native ? native.copy(text) : await navigator.clipboard.writeText(text); toast(msg); } catch { toast('Nepavyko nukopijuoti'); }
}
document.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => {
  const [text, msg] = { to: [TO, 'Adresas nukopijuotas'], subject: [subjectOf(draft), 'Tema nukopijuota'], body: [bodyOf(draft), 'Tekstas nukopijuotas'] }[b.dataset.copy];
  copy(text, msg);
});
$('share').onclick = async () => {
  try { await navigator.share({ files: shareFiles(), title: subjectOf(draft), text: bodyOf(draft) }); }
  catch (e) { if (e.name !== 'AbortError') toast('Nepavyko bendrinti'); }
};

// mailto: nuoroda negali pridėti failų, o iškarpinė patikimai priima tik vieną PNG,
// todėl visos nuotraukos sudedamos į vieną paveikslą
async function collage(photos) {
  const bmps = await Promise.all(photos.map(b => createImageBitmap(b)));
  const cols = bmps.length === 1 ? 1 : 2, gap = 12;
  const layout = w => {
    const y = Array(cols).fill(0);
    const pos = bmps.map(b => {
      const c = y.indexOf(Math.min(...y)), h = Math.round(b.height * w / b.width), p = [c * (w + gap), y[c], w, h];
      y[c] += h + gap;
      return p;
    });
    return { pos, W: cols * (w + gap) - gap, H: Math.max(...y) - gap };
  };
  let w = cols === 1 ? 1200 : 900, l = layout(w);
  const max = 5e6; // taškų riba, kad laiškas nebūtų per didelis
  if (l.W * l.H > max) l = layout(Math.floor(w * Math.sqrt(max / (l.W * l.H))));
  const cv = Object.assign(document.createElement('canvas'), { width: l.W, height: l.H });
  const g = cv.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, l.W, l.H);
  bmps.forEach((b, i) => { g.drawImage(b, ...l.pos[i]); b.close(); });
  return toBlob(cv, 'image/png');
}
$('copyPhotos').onclick = async () => {
  try {
    // „Safari“ reikalauja, kad write() būtų iškviesta iš karto, todėl paveikslas perduodamas kaip Promise
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': collage(draft.photos) })]);
    toast('Nuotraukos nukopijuotos. Dabar atidarykite laišką.');
  } catch { toast('Nepavyko nukopijuoti. Nuotraukas pridėkite pačiame laiške.'); }
};

/* ---------- Brūkšninis kodas ---------- */
let stream, scanRun = 0;
const loadZXing = () => window.ZXing ? Promise.resolve() : new Promise((ok, no) => {
  const s = document.createElement('script');
  s.src = 'zxing.min.js'; s.onload = ok; s.onerror = () => { s.remove(); no(new Error('zxing')); };
  document.head.append(s);
});
// Kadrus imame patys: ZXing nuolatinio skaitymo ciklas kodo neatpažindavo
async function readCode(video, active) {
  const F = ZXing.BarcodeFormat, mfr = new ZXing.MultiFormatReader();
  mfr.setHints(new Map([
    [ZXing.DecodeHintType.POSSIBLE_FORMATS, [F.EAN_13, F.EAN_8, F.UPC_A, F.CODE_128, F.CODE_39, F.ITF, F.QR_CODE, F.DATA_MATRIX]],
    [ZXing.DecodeHintType.TRY_HARDER, true],
  ]));
  const cv = document.createElement('canvas'), g = cv.getContext('2d', { willReadFrequently: true });
  while (active()) {
    if (video.videoWidth) {
      cv.width = video.videoWidth; cv.height = video.videoHeight;
      g.drawImage(video, 0, 0);
      try {
        return mfr.decodeWithState(new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(new ZXing.HTMLCanvasElementLuminanceSource(cv)))).getText();
      } catch { /* šiame kadre kodo nėra */ }
    }
    await new Promise(r => setTimeout(r, 120));
  }
}
async function scan(n) {
  const run = ++scanRun, target = draft.items[n];
  $('scanMsg').textContent = 'Įjungiama kamera…';
  $('scanDlg').showModal();
  try {
    await loadZXing();
    if (run !== scanRun) return;
    const cam = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } });
    if (run !== scanRun) return cam.getTracks().forEach(t => t.stop()); // atšaukta, kol kamera jungėsi
    stream = cam;
    const video = $('video');
    video.srcObject = cam;
    await video.play();
    $('scanMsg').textContent = 'Nukreipkite kamerą į brūkšninį kodą.';
    const code = await readCode(video, () => run === scanRun);
    if (!code) return;
    target.code = code;
    $('scanDlg').close();
    const i = draft.items.indexOf(target);
    if (i >= 0) { renderItems(); $(`qty${i}`).focus(); saveSoon(); toast(`Nuskenuota: ${code}`); }
  } catch (e) {
    if (run !== scanRun) return;
    $('scanMsg').textContent = e.name === 'NotAllowedError'
      ? 'Neleista naudoti kameros. Leiskite ją naršyklės nustatymuose arba kodą įrašykite ranka.'
      : 'Kameros įjungti nepavyko. Kodą įrašykite ranka.';
  }
}
$('closeScan').onclick = () => $('scanDlg').close();
$('scanDlg').addEventListener('close', () => { scanRun++; stream?.getTracks().forEach(t => t.stop()); stream = null; $('video').srcObject = null; });

/* ---------- Registras ---------- */
const day = t => new Date(t).toLocaleDateString('lt-LT');
let query = '';
function renderList() {
  const open = cases.filter(c => !c.done).length;
  $('openCount').hidden = !open; $('openCount').textContent = open;
  if (!cases.length) {
    $('listView').innerHTML = '<p>Registruotų nusiskundimų dar nėra. Čia matysite tuos, kuriuos išsiuntėte iš šio telefono.</p>';
    return;
  }
  const by = {};
  for (const c of cases) by[c.problem] = (by[c.problem] || 0) + 1;
  const top = Object.entries(by).sort((a, b) => b[1] - a[1]);
  $('listView').innerHTML = `<ul class="stats" aria-label="Nusiskundimai pagal problemą">${top.map(([k, v]) => `<li><span>${esc(k)}</span><i style="width:${v / top[0][1] * 100}%"></i><b>${v}</b></li>`).join('')}</ul>
    <input id="search" type="search" aria-label="Paieška" placeholder="Klientas, numeris arba prekės kodas" value="${esc(query)}">
    <div id="cards"></div>
    <p class="muted">Šis sąrašas saugomas tik šiame telefone. Bendras registras pildomas iš laiškų, gautų ${TO}.</p>`;
  renderCards();
}
function renderCards(openId) {
  const q = query.trim().toLowerCase();
  const hits = cases.filter(c => !q || [subjectOf(c), c.place, ...c.items.map(i => i.code)].join(' ').toLowerCase().includes(q)).sort((a, b) => a.done - b.done || b.sentAt - a.sentAt);
  $('cards').innerHTML = hits.map(c => `<article data-id="${c.id}"><details ${c.id === openId ? 'open' : ''}>
    <summary><b>${esc(one(c.client))}</b>${esc(one(c.order))}, ${esc(problemText(c))}<small>${day(c.sentAt)} <span class="${c.done ? 'done' : 'open'}">${c.done ? 'Išspręsta' : 'Sprendžiama'}</span></small></summary>
    <pre>${esc(bodyOf(c))}</pre>
    <p>Atsakydami klientui palikite ${TO} kopijoje ir rašykite toje pačioje laiškų gijoje.</p>
    <div class="row">
      <button class="btn" type="button" data-a="done">${c.done ? 'Grąžinti į sprendžiamus' : 'Pažymėti išspręstu'}</button>
      <button class="btn" type="button" data-a="to">Kopijuoti ${TO}</button>
      <button class="btn" type="button" data-a="subject">Kopijuoti temą</button>
      <button class="btn red" type="button" data-a="del">Ištrinti</button>
    </div></details></article>`).join('') || '<p>Nieko nerasta.</p>';
}
$('listView').addEventListener('input', e => { if (e.target.id === 'search') { query = e.target.value; renderCards(); } });
$('listView').addEventListener('click', async e => {
  const a = e.target.closest('[data-a]')?.dataset.a;
  if (!a) return;
  const c = cases.find(x => x.id === e.target.closest('article').dataset.id);
  if (a === 'to') return copy(TO, 'Adresas nukopijuotas');
  if (a === 'subject') return copy(subjectOf(c), 'Tema nukopijuota');
  try {
    if (a === 'done') {
      await tx('cases', 'readwrite', t => { t.objectStore('cases').put({ ...c, done: !c.done }); });
      c.done = !c.done;
    }
    if (a === 'del') {
      if (!confirm('Ištrinti šį įrašą iš telefono? Išsiųstas laiškas liks.')) return;
      await tx('cases', 'readwrite', t => { t.objectStore('cases').delete(c.id); });
      cases = cases.filter(x => x !== c);
      renderClients(); checkDup();
    }
  } catch { return storageFailed(); }
  renderList();
  if (cases.length && a === 'done') renderCards(c.id);
});

/* ---------- Bendra ---------- */
function renderClients() {
  $('clients').innerHTML = [...new Set(cases.map(c => one(c.client)))].map(c => `<option value="${esc(c)}">`).join('');
}
function show(v) {
  $('newView').hidden = v !== 'new'; $('listView').hidden = v !== 'list'; $('clear').hidden = v !== 'new';
  $('title').textContent = v === 'new' ? 'Naujas nusiskundimas' : 'Registras';
  document.querySelectorAll('nav button').forEach(b => b.dataset.view === v ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  renderList(); scrollTo(0, 0);
}
document.querySelectorAll('nav button').forEach(b => b.onclick = () => show(b.dataset.view));

let toastTimer;
function toast(msg) {
  // Atidarytas <dialog> uždengia visa kita, todėl pranešimas perkeliamas į jį
  (document.querySelector('dialog[open]') ?? document.body).append($('toast'));
  $('toast').textContent = msg; $('toast').classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('show'), 3500);
}

try {
  cases = (await tx('cases', 'readonly', t => t.objectStore('cases').getAll())).sort((a, b) => b.sentAt - a.sentAt);
  draft = { ...blank(), ...await tx('draft', 'readonly', t => t.objectStore('draft').get('now')) };
} catch { storageFailed(); }
renderForm(); renderClients(); renderList();
if (draft.preparing) openSend();
if (!native) navigator.serviceWorker?.register('sw.js').catch(() => {});

// Android mygtukas „Atgal“: true, jei programėlė jį apdorojo pati
window.onBack = () => {
  const d = document.querySelector('dialog[open]');
  if (d) { d.close(); return true; }
  if (!$('listView').hidden) { show('new'); return true; }
  return false;
};
