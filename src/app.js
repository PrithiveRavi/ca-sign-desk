import { createClient } from '@supabase/supabase-js';
import * as pdfjsLib from 'pdfjs-dist';
import { signPdf, loadP12, fmtDate, blockGeometry } from './signer.js';
import { TEMPLATES, inr } from './templates.js';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = './pdf.worker.min.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const LS = {
  get: (k, d) => { try { const v = localStorage.getItem('casd.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set: (k, v) => localStorage.setItem('casd.' + k, JSON.stringify(v)),
  del: (k) => localStorage.removeItem('casd.' + k),
};
const today = () => new Date().toISOString().slice(0, 10);
const dmy = (iso) => { if (!iso) return fmtDate(); const [y, m, d] = iso.split('-'); return `${d}-${m}-${y}`; };
function setMsg(el, text, kind = '') { el.textContent = text; el.className = 'msg ' + kind; }
function b64ToBytes(b64) { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
function bytesToB64(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
function dataUrlToBytes(url) { return b64ToBytes(url.split(',')[1]); }
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ======================= DIALOG (replaces window.confirm) =======================
function ask(text) {
  return new Promise((resolve) => {
    const d = $('#dlg'); $('#dlgText').textContent = text; d.classList.remove('hidden');
    const done = (v) => { d.classList.add('hidden'); $('#dlgOk').onclick = $('#dlgNo').onclick = null; resolve(v); };
    $('#dlgOk').onclick = () => done(true); $('#dlgNo').onclick = () => done(false);
    $('#dlgOk').focus();
  });
}

// ======================= AUTH =======================
const sb = __PREVIEW__ ? null : createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, detectSessionInUrl: true } });
let signupMode = false;

function showAuth() { $('#auth').classList.remove('hidden'); $('#app').classList.add('hidden'); }
function showApp(session) {
  $('#auth').classList.add('hidden'); $('#app').classList.remove('hidden');
  $('#userEmail').textContent = session.user.email;
}

if (__PREVIEW__) {
  showApp({ user: { email: 'Preview mode (login is off)' } });
  $('#logout').classList.add('hidden');
} else {
sb.auth.onAuthStateChange((event, session) => {
  if (event === 'PASSWORD_RECOVERY') {
    showAuth(); $('#authForm').classList.add('hidden'); $('#newPwForm').classList.remove('hidden');
    return;
  }
  if (session) showApp(session); else showAuth();
});
sb.auth.getSession().then(({ data }) => { if (data.session) showApp(data.session); else showAuth(); });
}

$('#toggleSignup').onclick = (e) => {
  e.preventDefault(); signupMode = !signupMode;
  $('#authBtn').textContent = signupMode ? 'Create account' : 'Log in';
  $('#toggleSignup').textContent = signupMode ? 'I have an account' : 'Create account';
  setMsg($('#authMsg'), '');
};
$('#forgotPw').onclick = async (e) => {
  e.preventDefault();
  const email = $('#authEmail').value.trim();
  if (!email) return setMsg($('#authMsg'), 'Enter your email first.', 'err');
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  setMsg($('#authMsg'), error ? error.message : 'Password reset link sent. Check your email.', error ? 'err' : 'ok');
};
$('#authForm').onsubmit = async (e) => {
  e.preventDefault();
  const email = $('#authEmail').value.trim(), password = $('#authPw').value;
  $('#authBtn').disabled = true;
  try {
    if (signupMode) {
      const { data, error } = await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.origin + location.pathname } });
      if (error) throw error;
      setMsg($('#authMsg'), data.session ? 'Account created.' : 'Account created. Confirm via the email we sent, then log in.', 'ok');
    } else {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
    }
  } catch (err) { setMsg($('#authMsg'), err.message || String(err), 'err'); }
  $('#authBtn').disabled = false;
};
$('#newPwForm').onsubmit = async (e) => {
  e.preventDefault();
  const { error } = await sb.auth.updateUser({ password: $('#newPw').value });
  if (error) return setMsg($('#newPwMsg'), error.message, 'err');
  $('#newPwForm').classList.add('hidden'); $('#authForm').classList.remove('hidden');
  const { data } = await sb.auth.getSession(); if (data.session) showApp(data.session);
};
$('#logout').onclick = async () => { p12 = null; renderCert(); if (sb) await sb.auth.signOut(); };

// ======================= TABS =======================
let activeTab = 'sign';
$$('.tab').forEach((t) => t.onclick = () => {
  activeTab = t.dataset.tab;
  $$('.tab').forEach((x) => x.classList.toggle('active', x === t));
  $$('.tabpane').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== activeTab));
  if (activeTab === 'sign') loadPreview(files[selected]?.bytes || null);
  if (activeTab === 'create') loadPreview(generated?.bytes || null, generated?.placement);
  refreshStamp();
});

// ======================= PROFILE / SETTINGS =======================
const DEFAULT_PROFILE = { firm: '', frn: '', name: '', designation: 'Partner', mno: '', place: '', address: '', phone: '', email: '', showDigitalLine: true };
let profile = { ...DEFAULT_PROFILE, ...LS.get('profile', {}) };
const pf = $('#profileForm');
for (const [k, v] of Object.entries(profile)) {
  const el = pf.elements[k]; if (!el) continue;
  if (el.type === 'checkbox') el.checked = !!v; else el.value = v;
}
pf.oninput = pf.onchange = () => {
  for (const el of pf.elements) if (el.name) profile[el.name] = el.type === 'checkbox' ? el.checked : el.value.trim();
  LS.set('profile', profile); refreshStamp();
};

let sigImg = LS.get('sigImg', null), sealImg = LS.get('sealImg', null);
function renderImgs() {
  $('#sigPreview').innerHTML = sigImg ? `<img src="${sigImg}">` : 'No signature image';
  $('#sealPreview').innerHTML = sealImg ? `<img src="${sealImg}">` : 'No seal';
}
renderImgs();

async function processImage(file, removeWhite) {
  const url = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(file); });
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
  const maxW = 900, k = Math.min(1, maxW / img.width);
  const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  const g = c.getContext('2d'); g.drawImage(img, 0, 0, c.width, c.height);
  const d = g.getImageData(0, 0, c.width, c.height), p = d.data;
  let minX = c.width, minY = c.height, maxX = 0, maxY = 0;
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
    const i = (y * c.width + x) * 4;
    if (removeWhite) {
      const lum = Math.min(p[i], p[i + 1], p[i + 2]);
      if (lum > 225) p[i + 3] = 0; else if (lum > 180) p[i + 3] = Math.round(p[i + 3] * (225 - lum) / 45);
    }
    if (p[i + 3] > 20) { if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y; }
  }
  g.putImageData(d, 0, 0);
  if (maxX <= minX || maxY <= minY) return c.toDataURL('image/png');
  const pad = 4;
  const t = document.createElement('canvas');
  t.width = maxX - minX + 1 + 2 * pad; t.height = maxY - minY + 1 + 2 * pad;
  t.getContext('2d').drawImage(c, minX - pad, minY - pad, t.width, t.height, 0, 0, t.width, t.height);
  return t.toDataURL('image/png');
}
$('#sigInput').onchange = async (e) => { const f = e.target.files[0]; if (!f) return; sigImg = await processImage(f, $('#removeWhite').checked); LS.set('sigImg', sigImg); renderImgs(); refreshStamp(); e.target.value = ''; };
$('#sealInput').onchange = async (e) => { const f = e.target.files[0]; if (!f) return; sealImg = await processImage(f, $('#removeWhite').checked); LS.set('sealImg', sealImg); renderImgs(); refreshStamp(); e.target.value = ''; };
$('#sigClear').onclick = () => { sigImg = null; LS.del('sigImg'); renderImgs(); refreshStamp(); };
$('#sealClear').onclick = () => { sealImg = null; LS.del('sealImg'); renderImgs(); refreshStamp(); };

// ======================= CERTIFICATE (.pfx) =======================
let p12 = null, pfxBytes = null, pfxName = '';
const savedPfx = LS.get('pfx', null);
if (savedPfx) { pfxBytes = b64ToBytes(savedPfx.data); pfxName = savedPfx.name; $('#rememberPfx').checked = true; }
function renderCert(err) {
  const el = $('#certStatus');
  if (err) { el.className = 'cert err'; el.textContent = err; return; }
  if (!p12) {
    el.className = 'cert none';
    el.textContent = pfxBytes ? `File: ${pfxName}. Enter the password and unlock it.` : 'No certificate loaded';
    return;
  }
  const days = Math.floor((p12.validTo - new Date()) / 864e5);
  const expired = days < 0;
  el.className = 'cert ' + (expired ? 'err' : days < 30 ? 'warn' : 'ok');
  el.innerHTML = `<b>${esc(p12.cn)}</b><br>Issuer: ${esc(p12.issuer)}<br>Valid until ${fmtDate(p12.validTo)} ${expired ? '(EXPIRED)' : days < 30 ? `(${days} days left)` : ''}`;
}
renderCert();
$('#pfxInput').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  pfxBytes = new Uint8Array(await f.arrayBuffer()); pfxName = f.name; p12 = null;
  if ($('#rememberPfx').checked) LS.set('pfx', { name: pfxName, data: bytesToB64(pfxBytes) });
  renderCert(); e.target.value = ''; $('#pfxPw').focus();
};
$('#rememberPfx').onchange = (e) => {
  if (e.target.checked && pfxBytes) LS.set('pfx', { name: pfxName, data: bytesToB64(pfxBytes) });
  if (!e.target.checked) LS.del('pfx');
};
async function unlock() {
  if (!pfxBytes) return renderCert('Choose your .pfx / .p12 file first.');
  try { p12 = loadP12(pfxBytes, $('#pfxPw').value); $('#pfxPw').value = ''; renderCert(); refreshStamp(); }
  catch (err) { p12 = null; renderCert(err.message); }
}
$('#loadCert').onclick = unlock;
if (__PREVIEW__) {
  $('#demoCert').classList.remove('hidden');
  $('#demoCert').onclick = async () => {
    $('#demoCert').disabled = true; $('#demoCert').textContent = 'Creating demo certificate...';
    await new Promise((r) => setTimeout(r, 30));
    const forge = (await import('node-forge')).default;
    const keys = forge.pki.rsa.generateKeyPair(2048);
    const cert = forge.pki.createCertificate();
    cert.publicKey = keys.publicKey; cert.serialNumber = '01';
    cert.validity.notBefore = new Date(); cert.validity.notAfter = new Date(Date.now() + 365 * 864e5);
    const attrs = [{ name: 'commonName', value: (profile.name || 'DEMO SIGNER').toUpperCase() + ' (DEMO)' }, { name: 'countryName', value: 'IN' }];
    cert.setSubject(attrs); cert.setIssuer(attrs); cert.sign(keys.privateKey, forge.md.sha256.create());
    p12 = { key: keys.privateKey, cert, chain: [cert], cn: attrs[0].value, validTo: cert.validity.notAfter, validFrom: cert.validity.notBefore, issuer: 'Self-signed demo (not a real DSC)' };
    renderCert(); refreshStamp();
    $('#demoCert').textContent = 'Demo certificate loaded'; 
  };
}
$('#pfxPw').onkeydown = (e) => { if (e.key === 'Enter') unlock(); };

// ======================= FILES (Sign tab) =======================
let files = [], selected = -1;
function renderFiles() {
  const ul = $('#fileList'); ul.innerHTML = '';
  files.forEach((f, i) => {
    const li = document.createElement('li'); li.className = i === selected ? 'sel' : '';
    li.innerHTML = `<span title="${esc(f.name)}">📄 ${esc(f.name)}</span><button title="Remove">✕</button>`;
    li.onclick = () => { selected = i; renderFiles(); loadPreview(f.bytes); };
    li.querySelector('button').onclick = (ev) => {
      ev.stopPropagation(); files.splice(i, 1);
      if (selected >= files.length) selected = files.length - 1;
      renderFiles(); loadPreview(files[selected]?.bytes || null);
    };
    ul.appendChild(li);
  });
}
async function addFiles(list) {
  for (const f of list) {
    if (f.type !== 'application/pdf' && !f.name.toLowerCase().endsWith('.pdf')) continue;
    files.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
  }
  if (selected < 0 && files.length) selected = 0;
  renderFiles(); if (files[selected]) loadPreview(files[selected].bytes);
}
$('#pdfInput').onchange = (e) => { addFiles(e.target.files); e.target.value = ''; };
const drop = $('#drop');
drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
drop.ondragleave = () => drop.classList.remove('over');
drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); addFiles(e.dataTransfer.files); };
$('#signDate').value = today(); $('#signDateC').value = today();
$('#pagesMode').onchange = () => $('#pageListWrap').classList.toggle('hidden', $('#pagesMode').value !== 'list');
$('#scale').oninput = () => refreshStamp();
['#udin', '#udinC', '#signDate', '#signDateC'].forEach((s) => $(s).oninput = () => { $(s).value = $(s).value.toUpperCase().replace(/[^0-9A-Z-]/g, (c) => c); refreshStamp(); });

// ======================= PREVIEW =======================
let pdfDoc = null, pageNum = 1, viewScale = 1, pageSizePt = [595, 842];
let place = { fx: 0.6, fy: 0.72 };
let userMoved = false;
let renderTask = null;

async function loadPreview(bytes, placement) {
  if (!bytes) {
    pdfDoc = null; $('#pageWrap').classList.add('hidden'); $('#emptyState').classList.remove('hidden');
    $('#pageInfo').textContent = 'No document'; return;
  }
  try {
    pdfDoc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
  } catch (err) {
    pdfDoc = null; $('#emptyState').textContent = 'Could not open this PDF: ' + err.message;
    $('#pageWrap').classList.add('hidden'); $('#emptyState').classList.remove('hidden'); return;
  }
  pageNum = pdfDoc.numPages;
  if (placement) {
    const idx = placement.pages[0];
    pageNum = idx + 1;
    const pg = await pdfDoc.getPage(pageNum); const vp = pg.getViewport({ scale: 1 });
    const pp = placement.perPage[idx];
    place = { fx: pp.x / vp.width, fy: (vp.height - pp.yTop) / vp.height };
  }
  $('#emptyState').classList.add('hidden'); $('#pageWrap').classList.remove('hidden'); $('#stampBox').classList.remove('hidden');
  renderPage();
}
async function renderPage() {
  if (!pdfDoc) return;
  const page = await pdfDoc.getPage(pageNum);
  const base = page.getViewport({ scale: 1 });
  pageSizePt = [base.width, base.height];
  const stage = $('#stage');
  viewScale = Math.min((stage.clientWidth - 40) / base.width, (stage.clientHeight - 36) / base.height, 1.6);
  const vp = page.getViewport({ scale: viewScale });
  const canvas = $('#pdfCanvas'), dpr = window.devicePixelRatio || 1;
  canvas.width = Math.floor(vp.width * dpr); canvas.height = Math.floor(vp.height * dpr);
  canvas.style.width = vp.width + 'px'; canvas.style.height = vp.height + 'px';
  if (renderTask) renderTask.cancel();
  renderTask = page.render({ canvasContext: canvas.getContext('2d'), viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null });
  try { await renderTask.promise; } catch {}
  renderTask = null;
  $('#pageInfo').textContent = ($('#stampBox').classList.contains('hidden') ? 'Signed copy - ' : '') + `Page ${pageNum} of ${pdfDoc.numPages}`;
  refreshStamp();
}
$('#prevPage').onclick = () => { if (pdfDoc && pageNum > 1) { pageNum--; renderPage(); } };
$('#nextPage').onclick = () => { if (pdfDoc && pageNum < pdfDoc.numPages) { pageNum++; renderPage(); } };
window.addEventListener('resize', () => { clearTimeout(window._rz); window._rz = setTimeout(renderPage, 150); });

function currentOpts() {
  const c = activeTab === 'create';
  return { udin: (c ? $('#udinC') : $('#udin')).value.trim(), date: dmy((c ? $('#signDateC') : $('#signDate')).value), scale: parseFloat($('#scale').value) };
}
function refreshStamp() {
  const box = $('#stampBox'), inner = $('#stampInner');
  if (!pdfDoc) return;
  const opts = currentOpts();
  const g = blockGeometry(profile, opts);
  const s = viewScale * opts.scale;
  const W = pageSizePt[0] * viewScale, H = pageSizePt[1] * viewScale;
  box.style.width = g.width * s + 'px'; box.style.height = g.height * s + 'px';
  box.style.left = place.fx * W + 'px'; box.style.top = place.fy * H + 'px';
  const line = (l) => `<div style="position:absolute;left:0;top:${l.base - g.fs * 0.82}px;font-size:${g.fs}px;${l.b ? 'font-weight:700' : ''}">${esc(l.t)}</div>`;
  let html = g.top.map(line).join('');
  const showDL = profile.showDigitalLine !== false && !$('#visibleOnly').checked;
  if (sigImg) html += `<img src="${sigImg}" style="position:absolute;left:0;top:${g.zoneTop + 2}px;max-width:${g.zoneW}px;height:${g.zoneH - (showDL ? 18 : 4)}px">`;
  if (sealImg) html += `<img src="${sealImg}" style="position:absolute;left:${g.zoneW + 4}px;top:${g.zoneTop + 2}px;width:52px;height:52px">`;
  if (showDL) {
    const cn = p12 ? p12.cn : '(certificate name)';
    html += `<div class="dl" style="position:absolute;left:2px;top:${g.zoneTop + g.zoneH - 16}px;font-size:6px;line-height:7px">Digitally signed by ${esc(cn)}<br>Date: ${dmy((activeTab === 'create' ? $('#signDateC') : $('#signDate')).value)} (time added at signing)</div>`;
  }
  html += g.bottom.map(line).join('');
  inner.style.width = g.width + 'px'; inner.style.height = g.height + 'px'; inner.style.position = 'relative';
  inner.style.transform = `scale(${s})`;
  inner.innerHTML = html;
}
$('#visibleOnly').onchange = refreshStamp;

// drag
(() => {
  const box = $('#stampBox'); let start = null;
  box.onpointerdown = (e) => { box.setPointerCapture(e.pointerId); start = { x: e.clientX, y: e.clientY, l: box.offsetLeft, t: box.offsetTop }; };
  box.onpointermove = (e) => {
    if (!start) return;
    const W = pageSizePt[0] * viewScale, H = pageSizePt[1] * viewScale;
    const l = Math.max(0, Math.min(W - box.offsetWidth, start.l + e.clientX - start.x));
    const t = Math.max(0, Math.min(H - box.offsetHeight, start.t + e.clientY - start.y));
    box.style.left = l + 'px'; box.style.top = t + 'px';
    place = { fx: l / W, fy: t / H }; userMoved = true;
  };
  box.onpointerup = () => { start = null; };
})();

// ======================= CERTIFICATE TEMPLATES =======================
const fyNow = (() => { const d = new Date(); const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1; return y; })();
const fy = (y) => `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
const SCHEMAS = {
  networth: [
    ['refNo', 'Reference No.'], ['addressee', 'Addressed to (optional)', 'textarea-s'],
    ['entity', 'Name of person / entity'], ['relation', 'S/o, D/o, W/o or constitution (optional)'],
    ['pan', 'PAN'], ['address', 'Address'], ['asOn', 'Net worth as on', 'date'],
    ['assets', 'Assets', 'rows2', [{ desc: 'Immovable property (market value)', amount: '' }, { desc: 'Bank balances and deposits', amount: '' }, { desc: 'Investments', amount: '' }]],
    ['liabilities', 'Liabilities', 'rows2', [{ desc: 'Loans outstanding', amount: '' }]],
    ['purpose', 'Purpose (e.g. visa application, bank loan, tender)'], ['notes', 'Notes (optional)', 'textarea-s'],
  ],
  turnover: [
    ['refNo', 'Reference No.'], ['addressee', 'Addressed to (optional)', 'textarea-s'],
    ['entity', 'Name of entity'], ['entityType', 'Constitution', 'select', ['proprietorship concern', 'partnership firm', 'company', 'LLP', 'entity']],
    ['pan', 'PAN'], ['gstin', 'GSTIN'], ['address', 'Address'],
    ['basis', 'Verified from', 'text', 'audited financial statements, books of account and GST returns'],
    ['years', 'Turnover by year', 'rows3', [fyNow - 3, fyNow - 2, fyNow - 1].map((y) => ({ fy: fy(y), amount: '', remarks: 'Audited' }))],
    ['showTotal', 'Show total row', 'check'],
    ['purpose', 'Purpose (e.g. tender, bank loan)'], ['notes', 'Notes (optional)', 'textarea-s'],
  ],
  general: [
    ['refNo', 'Reference No.'], ['addressee', 'Addressed to (optional)', 'textarea-s'],
    ['title', 'Title', 'text', 'Certificate'], ['toWhom', 'Add "To whomsoever it may concern"', 'check', true],
    ['body', 'Body (blank line between paragraphs)', 'textarea'],
  ],
};
let tplData = {};
const sel = $('#tplSelect');
for (const [k, t] of Object.entries(TEMPLATES)) sel.add(new Option(t.label, k));
function buildForm() {
  const key = sel.value, form = $('#tplForm');
  if (!tplData[key]) {
    tplData[key] = {};
    for (const [n, , type, def] of SCHEMAS[key]) tplData[key][n] = type && type.startsWith('rows') ? structuredClone(def) : def ?? (type === 'date' ? today() : '');
  }
  const d = tplData[key];
  form.innerHTML = '';
  for (const [n, label, type = 'text', opt] of SCHEMAS[key]) {
    if (type === 'rows2' || type === 'rows3') {
      const fs = document.createElement('fieldset');
      const three = type === 'rows3';
      const draw = () => {
        fs.innerHTML = `<legend>${esc(label)}</legend>`;
        d[n].forEach((r, i) => {
          const div = document.createElement('div'); div.className = 'rowgrid' + (three ? ' three' : '');
          div.innerHTML = three
            ? `<input placeholder="FY" value="${esc(r.fy)}" data-k="fy"><input placeholder="Amount" inputmode="decimal" value="${esc(r.amount)}" data-k="amount"><input placeholder="Remarks" value="${esc(r.remarks)}" data-k="remarks"><button type="button">✕</button>`
            : `<input placeholder="Description" value="${esc(r.desc)}" data-k="desc"><input placeholder="Amount" inputmode="decimal" value="${esc(r.amount)}" data-k="amount"><button type="button">✕</button>`;
          div.querySelectorAll('input').forEach((inp) => inp.oninput = () => { r[inp.dataset.k] = inp.dataset.k === 'amount' ? inp.value.replace(/[^0-9.\-]/g, '') : inp.value; tot(); });
          div.querySelector('button').onclick = () => { d[n].splice(i, 1); draw(); };
          fs.appendChild(div);
        });
        const add = document.createElement('button'); add.type = 'button'; add.className = 'btn ghost sm'; add.textContent = '+ Add row';
        add.onclick = () => { d[n].push(three ? { fy: '', amount: '', remarks: '' } : { desc: '', amount: '' }); draw(); };
        const t = document.createElement('div'); t.className = 'total';
        const tot = () => { t.textContent = 'Total: Rs. ' + inr(d[n].reduce((a, r) => a + (Number(r.amount) || 0), 0)); };
        fs.append(add, t); tot();
      };
      draw(); form.appendChild(fs); continue;
    }
    const lab = document.createElement('label');
    if (type === 'check') {
      lab.className = 'check';
      lab.innerHTML = `<input type="checkbox" ${d[n] ? 'checked' : ''}> ${esc(label)}`;
      lab.querySelector('input').onchange = (e) => d[n] = e.target.checked;
    } else if (type === 'select') {
      lab.innerHTML = `${esc(label)}<select>${opt.map((o) => `<option ${d[n] === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
      if (!d[n]) d[n] = opt[0];
      lab.querySelector('select').onchange = (e) => d[n] = e.target.value;
    } else if (type.startsWith('textarea')) {
      lab.innerHTML = `${esc(label)}<textarea ${type === 'textarea-s' ? 'style="min-height:50px"' : 'style="min-height:200px"'}></textarea>`;
      const ta = lab.querySelector('textarea'); ta.value = d[n] || ''; ta.oninput = () => d[n] = ta.value;
    } else {
      lab.innerHTML = `${esc(label)}<input type="${type === 'date' ? 'date' : 'text'}">`;
      const inp = lab.querySelector('input'); inp.value = d[n] || '';
      inp.oninput = () => d[n] = (n === 'pan' || n === 'gstin') ? (inp.value = inp.value.toUpperCase()) : inp.value;
    }
    form.appendChild(lab);
  }
}
sel.onchange = buildForm; buildForm();

let generated = null;
async function generate() {
  const key = sel.value;
  const d = tplData[key];
  const { bytes, placement } = await TEMPLATES[key].build(profile, d);
  const slug = (d.entity || d.title || key).replace(/[^\w]+/g, '_').slice(0, 40);
  generated = { name: `${TEMPLATES[key].label.replace(/\W+/g, '_')}_${slug}.pdf`, bytes, placement };
  await loadPreview(bytes, placement);
  userMoved = false;
}
$('#previewCert').onclick = () => generate().catch((e) => setMsg($('#signMsg'), e.message, 'err'));

// ======================= SIGN =======================
function parsePages(str, n) {
  const out = new Set();
  for (const part of str.split(',')) {
    const m = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/); if (!m) continue;
    const a = +m[1], b = m[2] ? +m[2] : a;
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) if (i >= 1 && i <= n) out.add(i - 1);
  }
  return [...out].sort((a, b) => a - b);
}
let dlCap = null;
if (window.claude && window.claude.use) window.claude.use('downloads').then((d) => { dlCap = d; }).catch(() => {});
async function saveFile(name, bytes, url) {
  if (dlCap) {
    try { await dlCap.save({ filename: name, data: new Blob([bytes], { type: 'application/pdf' }) }); }
    catch (e) { if (e && e.code !== 'declined') setMsg($('#signMsg'), 'Download not available here: ' + (e.message || e.code), 'err'); }
    return;
  }
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
}
function download(name, bytes) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  saveFile(name, bytes, url);
  const li = document.createElement('li');
  li.innerHTML = `<span title="${esc(name)}">✔ ${esc(name)}</span><span class="acts"><a href="#" data-a="view">View</a> <a href="${url}" download="${esc(name)}" data-a="dl">Download</a></span>`;
  li.querySelector('[data-a=dl]').onclick = (e) => { e.preventDefault(); saveFile(name, bytes, url); };
  li.querySelector('[data-a=view]').onclick = (e) => { e.preventDefault(); viewSigned(name, bytes); };
  $('#results').prepend(li);
}
async function viewSigned(name, bytes) {
  await loadPreview(bytes);
  $('#stampBox').classList.add('hidden');
  $('#pageInfo').textContent = `Signed: ${name} - page ${pageNum} of ${pdfDoc.numPages}`;
}
const signedName = (n) => n.replace(/\.pdf$/i, '') + '_signed.pdf';

$('#signBtn').onclick = async () => {
  const msg = $('#signMsg');
  const visibleOnly = $('#visibleOnly').checked;
  if (!visibleOnly && !p12) return setMsg(msg, 'Unlock your certificate first, or tick "Visible stamp only".', 'err');
  if (!visibleOnly && p12.validTo < new Date()) return setMsg(msg, 'Your certificate has expired.', 'err');
  if (!sigImg && !(await ask('No signature image is set (Settings). Sign without the image?'))) return;
  const opts = currentOpts();
  if (opts.udin && !/^\d{8}[A-Z0-9]{10}$/.test(opts.udin) && !(await ask('The UDIN does not look like the usual 18-character format. Continue?'))) return;

  let jobs;
  if (activeTab === 'create') {
    const keep = userMoved ? { ...place } : null;
    await generate();
    if (keep) { place = keep; userMoved = true; refreshStamp(); }
    jobs = [{ name: generated.name, bytes: generated.bytes, reason: 'Certificate', fixedPage: generated.placement.pages[0] }];
  } else {
    if (!files.length) return setMsg(msg, 'Choose a PDF first.', 'err');
    jobs = files.map((f) => ({ name: f.name, bytes: f.bytes, reason: $('#docType').value }));
  }
  const btn = $('#signBtn'); btn.disabled = true;
  let done = 0;
  for (const job of jobs) {
    setMsg(msg, `Signing ${job.name}…`);
    try {
      const text = new TextDecoder('latin1').decode(job.bytes.subarray(0, Math.min(job.bytes.length, 5e7)));
      if (/\/ByteRange\s*\[/.test(text) && !(await ask(`${job.name} is already digitally signed. Signing it again will make the existing signature invalid. Continue?`))) continue;
      let pages = $('#pagesMode').value;
      if (job.fixedPage !== undefined) pages = [job.fixedPage];
      else if (pages === 'current') pages = [pageNum - 1];
      else if (pages === 'list') pages = parsePages($('#pageList').value, 10000);
      const out = await signPdf(job.bytes, {
        profile,
        opts: {
          ...opts,
          reason: `${job.reason} certified by ${profile.name || 'Chartered Accountant'}${opts.udin ? ' | UDIN ' + opts.udin : ''}`,
          sigImg: sigImg ? dataUrlToBytes(sigImg) : null, sigImgType: 'png',
          sealImg: sealImg ? dataUrlToBytes(sealImg) : null, sealImgType: 'png',
        },
        placement: { pages, fx: place.fx, fy: place.fy },
        p12: visibleOnly ? null : p12,
      });
      download(signedName(job.name), out); done++;
    } catch (err) {
      const m = /encrypt/i.test(err.message) ? 'This PDF is password-protected. Remove the protection and try again.' : err.message;
      setMsg(msg, `${job.name}: ${m}`, 'err'); btn.disabled = false; return;
    }
  }
  setMsg(msg, `${done} file(s) signed. Downloads started.`, 'ok');
  btn.disabled = false;
};
