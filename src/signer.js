// Core PDF signing: visible CA signature block + PKCS#7 (CMS) detached digital signature.
// Everything runs locally (browser or Node); nothing is sent anywhere.
import {
  PDFDocument, PDFName, PDFNumber, PDFHexString, PDFString, PDFArray,
  StandardFonts, rgb,
} from 'pdf-lib';
import forge from 'node-forge';

const SIG_BYTES = 16384;                 // room reserved for the CMS signature
const BR_PLACEHOLDER = '**********';

// ---------- helpers ----------
export function bytesToBinary(u8) {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
  return s;
}

export function fmtDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()}`;
}

function fmtStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const a = Math.abs(off);
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} ${sign}${p(Math.floor(a / 60))}:${p(a % 60)}`;
}

// ---------- certificate (.pfx / .p12) ----------
export function loadP12(pfxBytes, password) {
  let p12;
  try {
    const asn1 = forge.asn1.fromDer(bytesToBinary(pfxBytes));
    p12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, password);
  } catch (e) {
    throw new Error('Could not open the certificate. Check the .pfx file and password. (' + (e.message || e) + ')');
  }
  const oids = forge.pki.oids;
  const keyBags = [
    ...(p12.getBags({ bagType: oids.pkcs8ShroudedKeyBag })[oids.pkcs8ShroudedKeyBag] || []),
    ...(p12.getBags({ bagType: oids.keyBag })[oids.keyBag] || []),
  ];
  const certs = (p12.getBags({ bagType: oids.certBag })[oids.certBag] || []).map((b) => b.cert).filter(Boolean);
  if (!keyBags.length || !keyBags[0].key) throw new Error('No private key found in the certificate file (RSA keys only).');
  if (!certs.length) throw new Error('No certificate found in the .pfx file.');
  const key = keyBags[0].key;
  const cert = certs.find((c) => c.publicKey && c.publicKey.n && c.publicKey.n.equals(key.n)) || certs[0];
  const cn = (cert.subject.getField('CN') || {}).value || 'Signer';
  return { key, cert, chain: certs, cn, validTo: cert.validity.notAfter, validFrom: cert.validity.notBefore,
    issuer: (cert.issuer.getField('CN') || cert.issuer.getField('O') || {}).value || '' };
}

// ---------- visible stamp ----------
// profile: {firm, frn, name, designation, mno, place, showDigitalLine}
// opts: {udin, date, sigImg (bytes), sigImgType, sealImg, sealImgType, signerCN, scale}
// Returns width/height of the block in points (unscaled) for layout.
export const BLOCK_W = 200;
export const BLOCK_H = 165;

async function embedImg(pdfDoc, bytes, type) {
  if (!bytes) return null;
  return type === 'png' ? pdfDoc.embedPng(bytes) : pdfDoc.embedJpg(bytes);
}

export function blockLines(profile, opts) {
  const top = [];
  if (profile.firm) top.push({ t: `For ${profile.firm}`, b: true });
  top.push({ t: 'Chartered Accountants' });
  if (profile.frn) top.push({ t: `FRN: ${profile.frn}` });
  const bottom = [];
  if (profile.name) bottom.push({ t: profile.name, b: true });
  if (profile.designation) bottom.push({ t: profile.designation });
  if (profile.mno) bottom.push({ t: `M.No. ${profile.mno}` });
  if (opts.udin) bottom.push({ t: `UDIN: ${opts.udin}` });
  if (profile.place) bottom.push({ t: `Place: ${profile.place}` });
  bottom.push({ t: `Date: ${opts.date || fmtDate()}` });
  return { top, bottom };
}

// Geometry shared with the on-screen preview (all in points, scale 1, measured down from block top).
export function blockGeometry(profile, opts) {
  const fs = 8.5, lh = 10.5, zoneH = 46, zoneW = 130;
  const { top, bottom } = blockLines(profile, opts);
  const items = [];
  let base = fs;
  for (const l of top) { items.push({ ...l, base }); base += lh; }
  const zoneTop = base - lh + 2;
  const zoneBottom = zoneTop + zoneH;
  base = zoneBottom + fs + 2;
  const bItems = [];
  for (const l of bottom) { bItems.push({ ...l, base }); base += lh; }
  const height = base - lh + 3;
  return { fs, lh, zoneW, zoneH, zoneTop, top: items, bottom: bItems, height, width: BLOCK_W };
}

// Draw the CA block with its top-left corner at (x, yTop) in PDF points.
async function drawBlock(pdfDoc, page, x, yTop, profile, opts, cache) {
  const s = opts.scale || 1;
  const font = cache.font || (cache.font = await pdfDoc.embedFont(StandardFonts.Helvetica));
  const bold = cache.bold || (cache.bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold));
  if (opts.sigImg && cache.sig === undefined) cache.sig = await embedImg(pdfDoc, opts.sigImg, opts.sigImgType);
  if (opts.sealImg && cache.seal === undefined) cache.seal = await embedImg(pdfDoc, opts.sealImg, opts.sealImgType);
  const fs = 8.5 * s, lh = 10.5 * s;
  const ink = rgb(0.05, 0.05, 0.1);
  const { top, bottom } = blockLines(profile, opts);
  let y = yTop - fs;
  for (const l of top) {
    page.drawText(l.t, { x, y, size: fs, font: l.b ? bold : font, color: ink });
    y -= lh;
  }
  // signature zone
  const zoneH = 46 * s, zoneW = 130 * s;
  const zoneTop = y + lh - 2 * s;
  if (cache.seal) {
    const d = 52 * s;
    page.drawImage(cache.seal, { x: x + zoneW + 4 * s, y: zoneTop - d - 2 * s, width: d, height: d, opacity: 0.9 });
  }
  const showDL = opts.signerCN && profile.showDigitalLine !== false;
  if (cache.sig) {
    const reserved = showDL ? 18 * s : 4 * s;      // keep the digital-signature text clear of the image
    const dim = cache.sig.scaleToFit(zoneW, zoneH - reserved);
    page.drawImage(cache.sig, { x, y: zoneTop - 2 * s - dim.height, width: dim.width, height: dim.height });
  }
  if (showDL) {
    const g = rgb(0.0, 0.45, 0.2);
    const t1 = `Digitally signed by ${opts.signerCN}`;
    const t2 = `Date: ${fmtStamp(opts.when || new Date())}`;
    const fs2 = 6 * s;
    page.drawText(t1, { x: x + 2 * s, y: zoneTop - zoneH + 9 * s, size: fs2, font, color: g, maxWidth: zoneW + 60 * s });
    page.drawText(t2, { x: x + 2 * s, y: zoneTop - zoneH + 2 * s, size: fs2, font, color: g });
  }
  y = zoneTop - zoneH - fs - 2 * s;
  for (const l of bottom) {
    page.drawText(l.t, { x, y, size: fs, font: l.b ? bold : font, color: ink });
    y -= lh;
  }
  return { x, yTop, yBottom: y + lh - 3 * s, width: BLOCK_W * s };
}

// ---------- signature placeholder ----------
function addSigPlaceholder(pdfDoc, page, rect, meta) {
  const ctx = pdfDoc.context;
  const byteRange = PDFArray.withContext(ctx);
  byteRange.push(PDFNumber.of(0));
  byteRange.push(PDFName.of(BR_PLACEHOLDER));
  byteRange.push(PDFName.of(BR_PLACEHOLDER));
  byteRange.push(PDFName.of(BR_PLACEHOLDER));

  const sigDict = ctx.obj({
    Type: 'Sig',
    Filter: 'Adobe.PPKLite',
    SubFilter: 'adbe.pkcs7.detached',
    ByteRange: byteRange,
    Contents: PDFHexString.of('0'.repeat(SIG_BYTES * 2)),
    Reason: PDFString.of(meta.reason || 'Certified'),
    M: PDFString.fromDate(meta.when || new Date()),
    ContactInfo: PDFString.of(meta.contact || ''),
    Name: PDFString.of(meta.name || ''),
    Location: PDFString.of(meta.location || ''),
  });
  const sigRef = ctx.register(sigDict);

  const [x1, y1, x2, y2] = rect;
  const ap = ctx.stream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, Math.max(1, x2 - x1), Math.max(1, y2 - y1)], Resources: {} });
  const apRef = ctx.register(ap);
  const widget = ctx.obj({
    Type: 'Annot',
    Subtype: 'Widget',
    FT: 'Sig',
    Rect: rect,
    V: sigRef,
    T: PDFString.of('CASignature' + Date.now()),
    F: 4,
    P: page.ref,
    AP: { N: apRef },
  });
  const widgetRef = ctx.register(widget);
  page.node.addAnnot(widgetRef);

  const acro = pdfDoc.catalog.getOrCreateAcroForm();
  acro.dict.set(PDFName.of('SigFlags'), PDFNumber.of(3));
  acro.addField(widgetRef);
}

// ---------- CMS signature over the byte ranges ----------
function finalizeSignature(pdfBytes, p12) {
  const latin = bytesToBinary(pdfBytes);
  const brRe = /\/ByteRange\s*\[\s*0\s+\/\*{10}\s+\/\*{10}\s+\/\*{10}\s*\]/;
  const m = brRe.exec(latin);
  if (!m) throw new Error('Signature placeholder not found');
  const contentsTag = '<' + '0'.repeat(SIG_BYTES * 2) + '>';
  const cStart = latin.indexOf(contentsTag, 0);
  if (cStart < 0) throw new Error('Signature contents placeholder not found');
  const cEnd = cStart + contentsTag.length;
  const range = [0, cStart, cEnd, pdfBytes.length - cEnd];
  let br = `/ByteRange [${range.join(' ')}]`;
  if (br.length > m[0].length) throw new Error('ByteRange overflow');
  br = br + ' '.repeat(m[0].length - br.length);

  const out = new Uint8Array(pdfBytes);
  for (let i = 0; i < br.length; i++) out[m.index + i] = br.charCodeAt(i);

  const signedData = bytesToBinary(out.subarray(0, cStart)) + bytesToBinary(out.subarray(cEnd));

  const p7 = forge.pkcs7.createSignedData();
  p7.content = forge.util.createBuffer(signedData);
  for (const c of p12.chain) p7.addCertificate(c);
  p7.addSigner({
    key: p12.key,
    certificate: p12.cert,
    digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.messageDigest },
      { type: forge.pki.oids.signingTime, value: new Date() },
    ],
  });
  p7.sign({ detached: true });
  const der = forge.asn1.toDer(p7.toAsn1()).getBytes();
  let hex = forge.util.bytesToHex(der);
  if (hex.length > SIG_BYTES * 2) throw new Error('Signature too large for placeholder');
  hex = hex + '0'.repeat(SIG_BYTES * 2 - hex.length);
  for (let i = 0; i < hex.length; i++) out[cStart + 1 + i] = hex.charCodeAt(i);
  return out;
}

// ---------- public API ----------
// placement: {pages: 'last'|'all'|'first'|number[] (0-based), fx, fy}  fx/fy = top-left of block as fraction of page (0..1 from left/top)
// or explicit {perPage: {pageIndex: {x, yTop}}} in points.
export async function signPdf(inputBytes, { profile, opts, placement, p12 }) {
  const pdfDoc = await PDFDocument.load(inputBytes, { ignoreEncryption: false, updateMetadata: false });
  const pages = pdfDoc.getPages();
  const n = pages.length;
  let idx;
  if (Array.isArray(placement.pages)) idx = placement.pages.filter((i) => i >= 0 && i < n);
  else if (placement.pages === 'all') idx = pages.map((_, i) => i);
  else if (placement.pages === 'first') idx = [0];
  else idx = [n - 1];
  if (!idx.length) idx = [n - 1];

  const when = new Date();
  const o = { ...opts, signerCN: p12 ? p12.cn : null, when };
  const cache = {};
  let last = null;
  for (const i of idx) {
    const page = pages[i];
    const { width, height } = page.getSize();
    let x, yTop;
    if (placement.perPage && placement.perPage[i]) ({ x, yTop } = placement.perPage[i]);
    else {
      x = (placement.fx ?? 0.62) * width;
      yTop = height - (placement.fy ?? 0.72) * height;
    }
    const r = await drawBlock(pdfDoc, page, x, yTop, profile, o, cache);
    last = { page, r };
  }

  pdfDoc.setProducer('CA Sign Desk');
  pdfDoc.setModificationDate(when);

  if (!p12) {
    return pdfDoc.save({ useObjectStreams: false });
  }
  const { page, r } = last;
  addSigPlaceholder(pdfDoc, page, [r.x, r.yBottom, r.x + r.width, r.yTop], {
    reason: opts.reason || 'Certified by Chartered Accountant',
    location: profile.place || '',
    name: p12.cn,
    when,
  });
  const saved = await pdfDoc.save({ useObjectStreams: false });
  return finalizeSignature(saved, p12);
}

// Quick structural check of a signature we produced (used in tests / UI).
export function verifyPdfSignature(pdfBytes) {
  const latin = bytesToBinary(pdfBytes);
  const m = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/.exec(latin);
  if (!m) return { ok: false, reason: 'No signature' };
  const [a, b, c, d] = m.slice(1).map(Number);
  const hex = latin.slice(b + 1, c - 1).replace(/(00)+$/, '');
  const der = forge.util.hexToBytes(hex.length % 2 ? hex + '0' : hex);
  const p7 = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(der));
  const signed = latin.slice(a, a + b) + latin.slice(c, c + d);
  const md = forge.md.sha256.create(); md.update(signed);
  // compare with messageDigest attribute
  const attrs = p7.rawCapture.authenticatedAttributes || [];
  let digestOk = false;
  for (const attr of attrs) {
    const oid = forge.asn1.derToOid(attr.value[0].value);
    if (oid === forge.pki.oids.messageDigest) digestOk = attr.value[1].value[0].value === md.digest().getBytes();
  }
  // check RSA signature over authenticated attributes
  const set = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SET, true, attrs);
  const amd = forge.md.sha256.create(); amd.update(forge.asn1.toDer(set).getBytes());
  const cert = p7.certificates[0];
  let sigOk = false;
  try { sigOk = p7.certificates.some((ce) => { try { return ce.publicKey.verify(amd.digest().getBytes(), p7.rawCapture.signature); } catch { return false; } }); } catch {}
  return { ok: digestOk && sigOk, digestOk, sigOk, signer: (cert.subject.getField('CN') || {}).value, coversWholeFile: c + d === pdfBytes.length };
}
