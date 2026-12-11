// Generates CA certificate PDFs (A4) from form data. Returns {bytes, placement}
// where placement tells the signer where to put the CA block on the last page.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { BLOCK_H } from './signer.js';

const A4 = [595.28, 841.89];
const M = 56; // margin
const MM = 72 / 25.4; // points per mm

// ---------- Indian number formatting / words ----------
export function inr(n) {
  const v = Number(n || 0);
  const neg = v < 0;
  const [i, d] = Math.abs(v).toFixed(2).split('.');
  let last3 = i.slice(-3), rest = i.slice(0, -3);
  if (rest) last3 = ',' + last3;
  const s = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + last3 + '.' + d;
  return (neg ? '-' : '') + s;
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
function two(n) { return n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : ''); }
function three(n) { const h = Math.floor(n / 100), r = n % 100; return (h ? ONES[h] + ' Hundred' + (r ? ' ' : '') : '') + (r ? two(r) : ''); }
function intWords(n) {
  if (n === 0) return 'Zero';
  const parts = [];
  const crore = Math.floor(n / 1e7); n %= 1e7;
  const lakh = Math.floor(n / 1e5); n %= 1e5;
  const th = Math.floor(n / 1e3); n %= 1e3;
  if (crore) parts.push(intWords(crore) + ' Crore');
  if (lakh) parts.push(two(lakh) + ' Lakh');
  if (th) parts.push(two(th) + ' Thousand');
  if (n) parts.push(three(n));
  return parts.join(' ');
}
export function rupeesInWords(v) {
  const neg = v < 0; v = Math.abs(Number(v || 0));
  const r = Math.floor(v), p = Math.round((v - r) * 100);
  let s = 'Rupees ' + intWords(r);
  if (p) s += ' and ' + two(p) + ' Paise';
  return (neg ? 'Minus ' : '') + s + ' Only';
}

// ---------- layout helper ----------
class Writer {
  // lh: optional {page: embedded letterhead page, topMm, bottomMm}
  constructor(doc, fonts, profile, lh) {
    this.doc = doc; this.f = fonts; this.profile = profile; this.lh = lh || null;
    this.bottom = this.lh ? Math.max(8, Number(this.lh.bottomMm) || 0) * MM : M + 20;
    this.newPage();
  }
  newPage() {
    this.page = this.doc.addPage(A4);
    if (this.lh) {
      const bg = this.lh.page, k = Math.min(A4[0] / bg.width, A4[1] / bg.height);
      const w = bg.width * k, h = bg.height * k;
      this.page.drawPage(bg, { x: (A4[0] - w) / 2, y: (A4[1] - h) / 2, width: w, height: h });
      this.y = A4[1] - Math.max(8, Number(this.lh.topMm) || 0) * MM;
    } else {
      this.y = A4[1] - M;
      this.letterhead();
    }
  }
  letterhead() {
    const p = this.profile, pg = this.page, W = A4[0];
    if (!p.firm) return;
    const navy = rgb(0.1, 0.2, 0.42);
    const t = p.firm.toUpperCase();
    const w = this.f.b.widthOfTextAtSize(t, 17);
    pg.drawText(t, { x: (W - w) / 2, y: this.y - 14, size: 17, font: this.f.b, color: navy });
    this.y -= 30;
    const sub = 'CHARTERED ACCOUNTANTS';
    const w2 = this.f.r.widthOfTextAtSize(sub, 9.5);
    pg.drawText(sub, { x: (W - w2) / 2, y: this.y, size: 9.5, font: this.f.r, color: navy });
    this.y -= 13;
    const lines = [p.address, [p.phone && 'Ph: ' + p.phone, p.email && 'Email: ' + p.email].filter(Boolean).join('  |  ')].filter(Boolean);
    for (const l of lines) {
      const ww = this.f.r.widthOfTextAtSize(l, 8.5);
      pg.drawText(l, { x: (W - ww) / 2, y: this.y, size: 8.5, font: this.f.r, color: rgb(0.25, 0.25, 0.3) });
      this.y -= 11;
    }
    this.y -= 2;
    pg.drawLine({ start: { x: M, y: this.y }, end: { x: W - M, y: this.y }, thickness: 1.2, color: navy });
    this.y -= 22;
  }
  ensure(h) { if (this.y - h < this.bottom) this.newPage(); }
  wrap(text, font, size, width) {
    const out = [];
    for (const para of String(text).split('\n')) {
      const words = para.split(/\s+/).filter(Boolean);
      let line = '';
      for (const w of words) {
        const t = line ? line + ' ' + w : w;
        if (font.widthOfTextAtSize(t, size) > width && line) { out.push(line); line = w; } else line = t;
      }
      out.push(line);
    }
    return out;
  }
  para(text, { size = 10.5, bold = false, align = 'justify', gap = 8, indent = 0 } = {}) {
    const font = bold ? this.f.b : this.f.r;
    const width = A4[0] - 2 * M - indent;
    const lines = this.wrap(text, font, size, width);
    const lh = size * 1.45;
    lines.forEach((ln, i) => {
      this.ensure(lh);
      const x = M + indent;
      const isLast = i === lines.length - 1 || lines[i + 1] === undefined;
      if (align === 'center') {
        const w = font.widthOfTextAtSize(ln, size);
        this.page.drawText(ln, { x: (A4[0] - w) / 2, y: this.y, size, font });
      } else if (align === 'justify' && !isLast && ln.includes(' ')) {
        const words = ln.split(' ');
        const tw = words.reduce((a, w) => a + font.widthOfTextAtSize(w, size), 0);
        const sp = (width - tw) / (words.length - 1);
        if (sp > size * 1.2) { this.page.drawText(ln, { x, y: this.y, size, font }); }
        else { let cx = x; for (const w of words) { this.page.drawText(w, { x: cx, y: this.y, size, font }); cx += font.widthOfTextAtSize(w, size) + sp; } }
      } else this.page.drawText(ln, { x, y: this.y, size, font });
      this.y -= lh;
    });
    this.y -= gap;
  }
  title(t) {
    this.ensure(30);
    const size = 13, font = this.f.b;
    const w = font.widthOfTextAtSize(t, size);
    const x = (A4[0] - w) / 2;
    this.page.drawText(t, { x, y: this.y, size, font });
    this.page.drawLine({ start: { x, y: this.y - 2.5 }, end: { x: x + w, y: this.y - 2.5 }, thickness: 0.8 });
    this.y -= 26;
  }
  // cols: [{label, w (fraction), align}] rows: array of arrays; opts.boldRows set of indexes
  table(cols, rows, { boldRows = new Set(), header = true } = {}) {
    const W = A4[0] - 2 * M, size = 9.5, pad = 4;
    const xs = []; let acc = M; for (const c of cols) { xs.push(acc); acc += c.w * W; }
    const drawRow = (cells, bold, fill) => {
      const font = bold ? this.f.b : this.f.r;
      const wrapped = cells.map((c, i) => this.wrap(String(c ?? ''), font, size, cols[i].w * W - 2 * pad));
      const h = Math.max(...wrapped.map((l) => l.length)) * size * 1.3 + 2 * pad;
      this.ensure(h);
      if (fill) this.page.drawRectangle({ x: M, y: this.y - h, width: W, height: h, color: rgb(0.92, 0.94, 0.97) });
      wrapped.forEach((lines, i) => {
        lines.forEach((ln, j) => {
          const ty = this.y - pad - size - j * size * 1.3 + 1;
          let tx = xs[i] + pad;
          if (cols[i].align === 'right') tx = xs[i] + cols[i].w * W - pad - font.widthOfTextAtSize(ln, size);
          this.page.drawText(ln, { x: tx, y: ty, size, font });
        });
      });
      this.page.drawRectangle({ x: M, y: this.y - h, width: W, height: h, borderColor: rgb(0.4, 0.4, 0.45), borderWidth: 0.5 });
      for (let i = 1; i < xs.length; i++) this.page.drawLine({ start: { x: xs[i], y: this.y }, end: { x: xs[i], y: this.y - h }, thickness: 0.5, color: rgb(0.4, 0.4, 0.45) });
      this.y -= h;
    };
    if (header) drawRow(cols.map((c) => c.label), true, true);
    rows.forEach((r, i) => drawRow(r, boldRows.has(i), false));
    this.y -= 12;
  }
  // reserve room for the CA block on the right; returns placement for signer
  signatureSpace() {
    const need = BLOCK_H + 10;
    if (this.y - need < (this.lh ? this.bottom : M - 10)) this.newPage();
    const idx = this.doc.getPageCount() - 1;
    const yTop = this.y - 4;
    // left side: Place/Date are inside the CA block itself
    return { pages: [idx], perPage: { [idx]: { x: A4[0] - M - 200, yTop } } };
  }
}

// letterhead: optional {bytes (PDF), topMm, bottomMm}; page 1 of the PDF is the background of every page.
async function makeWriter(profile, letterhead) {
  const doc = await PDFDocument.create();
  const fonts = { r: await doc.embedFont(StandardFonts.TimesRoman), b: await doc.embedFont(StandardFonts.TimesRomanBold) };
  let lh = null;
  if (letterhead && letterhead.bytes) {
    const [page] = await doc.embedPdf(letterhead.bytes, [0]);
    lh = { page, topMm: letterhead.topMm, bottomMm: letterhead.bottomMm };
  }
  return new Writer(doc, fonts, profile, lh);
}

// Checks that a letterhead PDF can be used; returns its page count and first-page size in mm.
export async function checkLetterhead(bytes) {
  let src;
  try { src = await PDFDocument.load(bytes); }
  catch (e) { throw new Error(/encrypt/i.test(e.message) ? 'This letterhead PDF is password-protected. Save an unprotected copy and upload that.' : 'This file could not be read as a PDF.'); }
  const doc = await PDFDocument.create();
  await doc.embedPdf(src, [0]);
  const { width, height } = src.getPage(0).getSize();
  return { pages: src.getPageCount(), wMm: Math.round(width / MM), hMm: Math.round(height / MM) };
}

function toDMY(s) { if (!s) return ''; const [y, m, d] = s.split('-'); return d ? `${d}-${m}-${y}` : s; }
const sum = (rows) => rows.reduce((a, r) => a + (Number(r.amount) || 0), 0);

function headerRef(w, d) {
  if (d.refNo) w.para(`Ref: ${d.refNo}`, { size: 10, gap: 6, align: 'left' });
  if (d.addressee) w.para(d.addressee, { size: 10.5, gap: 10, align: 'left' });
}

function standardDisclaimer(w, d) {
  w.para(`This certificate is issued at the specific request of ${d.entity || 'the client'}${d.purpose ? ' for the purpose of ' + d.purpose : ''} and should not be used for any other purpose. Our verification is based on the books of account, records and information produced before us and the explanations given to us by the management, which we have relied upon. We have not carried out an audit of the said records for the purpose of this certificate.`, { size: 10 });
}

// ---------- Templates ----------
export const TEMPLATES = {
  networth: {
    label: 'Net Worth Certificate',
    async build(profile, d, letterhead) {
      const w = await makeWriter(profile, letterhead);
      headerRef(w, d);
      w.title('NET WORTH CERTIFICATE');
      w.para('TO WHOMSOEVER IT MAY CONCERN', { bold: true, align: 'center', gap: 10 });
      const who = [d.entity, d.relation, d.address].filter(Boolean).join(', ');
      w.para(`We have verified the books of account, records and documents produced before us by ${who}${d.pan ? ' (PAN: ' + d.pan + ')' : ''} and on the basis of such verification and the information and explanations given to us, we certify that the net worth as on ${toDMY(d.asOn)} is as follows:`);
      const assets = (d.assets || []).filter((r) => r.desc || r.amount);
      const liabs = (d.liabilities || []).filter((r) => r.desc || r.amount);
      const ta = sum(assets), tl = sum(liabs), nw = ta - tl;
      const rows = [];
      const bold = new Set();
      rows.push(['A', 'ASSETS', '']); bold.add(rows.length - 1);
      assets.forEach((r, i) => rows.push([String(i + 1), r.desc, inr(r.amount)]));
      rows.push(['', 'Total Assets (A)', inr(ta)]); bold.add(rows.length - 1);
      rows.push(['B', 'LIABILITIES', '']); bold.add(rows.length - 1);
      liabs.forEach((r, i) => rows.push([String(i + 1), r.desc, inr(r.amount)]));
      rows.push(['', 'Total Liabilities (B)', inr(tl)]); bold.add(rows.length - 1);
      rows.push(['', 'NET WORTH (A - B)', inr(nw)]); bold.add(rows.length - 1);
      w.table([{ label: 'S.No.', w: 0.1 }, { label: 'Particulars', w: 0.62 }, { label: 'Amount (Rs.)', w: 0.28, align: 'right' }], rows, { boldRows: bold });
      w.para(`Net Worth: Rs. ${inr(nw)} (${rupeesInWords(nw)}).`, { bold: true });
      if (d.notes) w.para('Notes: ' + d.notes, { size: 10 });
      standardDisclaimer(w, d);
      const placement = w.signatureSpace();
      return { bytes: await w.doc.save(), placement };
    },
  },
  turnover: {
    label: 'Turnover Certificate',
    async build(profile, d, letterhead) {
      const w = await makeWriter(profile, letterhead);
      headerRef(w, d);
      w.title('TURNOVER CERTIFICATE');
      w.para('TO WHOMSOEVER IT MAY CONCERN', { bold: true, align: 'center', gap: 10 });
      const ids = [d.pan && 'PAN: ' + d.pan, d.gstin && 'GSTIN: ' + d.gstin].filter(Boolean).join(', ');
      w.para(`We have verified the ${d.basis || 'audited financial statements, books of account and GST returns'} of ${d.entity}${d.address ? ', ' + d.address : ''}${ids ? ' (' + ids + ')' : ''} and on the basis of such verification and the information and explanations given to us, we certify that the turnover of the said ${d.entityType || 'entity'} for the financial years mentioned below is as follows:`);
      const rows = (d.years || []).filter((r) => r.fy || r.amount);
      const total = sum(rows);
      const tRows = rows.map((r, i) => [String(i + 1), r.fy, inr(r.amount), r.remarks || '']);
      const bold = new Set();
      if (rows.length > 1 && d.showTotal) { tRows.push(['', 'Total', inr(total), '']); bold.add(tRows.length - 1); }
      w.table([{ label: 'S.No.', w: 0.1 }, { label: 'Financial Year', w: 0.3 }, { label: 'Turnover (Rs.)', w: 0.3, align: 'right' }, { label: 'Remarks', w: 0.3 }], tRows, { boldRows: bold });
      if (d.notes) w.para('Notes: ' + d.notes, { size: 10 });
      standardDisclaimer(w, d);
      const placement = w.signatureSpace();
      return { bytes: await w.doc.save(), placement };
    },
  },
  general: {
    label: 'General Certificate / Letter',
    async build(profile, d, letterhead) {
      const w = await makeWriter(profile, letterhead);
      headerRef(w, d);
      if (d.title) w.title(d.title.toUpperCase());
      if (d.toWhom) w.para('TO WHOMSOEVER IT MAY CONCERN', { bold: true, align: 'center', gap: 10 });
      for (const p of String(d.body || '').split(/\n\s*\n/)) if (p.trim()) w.para(p.trim());
      const placement = w.signatureSpace();
      return { bytes: await w.doc.save(), placement };
    },
  },
};
