// Settings storage: signatory details, firms (with seal images) and letterhead PDFs.
// Real app: Supabase table `ca_settings` (one row per user, RLS) + private bucket `letterheads`.
// Preview build (no login): the same data in this browser's localStorage.
// A localStorage copy is also kept in the real app so the page opens instantly and works offline.

const LSKEY = 'casd.settings';
const lsGet = (k) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : null; } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };

export const newId = () => Math.random().toString(36).slice(2, 10);

export function blankFirm() {
  return { id: newId(), firm: '', frn: '', designation: 'Partner', address: '', phone: '', email: '',
    sealImg: null, letterhead: null /* {path, name, topMm, bottomMm} */ };
}
export function blankSettings() {
  return { v: 1, me: { name: '', mno: '', place: '', showDigitalLine: true }, sigImg: null,
    firms: [blankFirm(), blankFirm()], activeFirm: null };
}

// Builds settings from the old one-firm localStorage keys (casd.profile / sigImg / sealImg), if any.
export function fromLegacy() {
  const p = lsGet('casd.profile'), sig = lsGet('casd.sigImg'), seal = lsGet('casd.sealImg');
  if (!p && !sig && !seal) return null;
  const s = blankSettings();
  if (p) {
    s.me = { name: p.name || '', mno: p.mno || '', place: p.place || '', showDigitalLine: p.showDigitalLine !== false };
    Object.assign(s.firms[0], { firm: p.firm || '', frn: p.frn || '', designation: p.designation || 'Partner',
      address: p.address || '', phone: p.phone || '', email: p.email || '' });
  }
  s.sigImg = sig || null; s.firms[0].sealImg = seal || null;
  return s;
}

function normalise(s) {
  const b = blankSettings();
  s = { ...b, ...(s || {}) };
  s.me = { ...b.me, ...(s.me || {}) };
  if (!Array.isArray(s.firms) || !s.firms.length) s.firms = b.firms;
  s.firms = s.firms.map((f) => ({ ...blankFirm(), ...f }));
  if (!s.firms.some((f) => f.id === s.activeFirm)) s.activeFirm = s.firms[0].id;
  return s;
}

export function createStore(sb) {
  let userId = null;
  const lhCache = new Map(); // path -> Uint8Array

  return {
    online: !!sb,
    setUser(id) { userId = id; },

    cached() { return lsGet(LSKEY) ? normalise(lsGet(LSKEY)) : null; },

    // Returns {settings, migrated}. Server copy wins; if the server has none, the cached or old
    // one-firm browser data is uploaded once.
    async load() {
      if (!sb) {
        const s = lsGet(LSKEY) || fromLegacy();
        return { settings: normalise(s), migrated: false };
      }
      const { data, error } = await sb.from('ca_settings').select('data').eq('user_id', userId).maybeSingle();
      if (error) throw error;
      if (data && data.data && Object.keys(data.data).length) {
        const s = normalise(data.data); lsSet(LSKEY, s); return { settings: s, migrated: false };
      }
      const local = lsGet(LSKEY) || fromLegacy();
      const s = normalise(local);
      if (local) await this.save(s);
      return { settings: s, migrated: !!local };
    },

    async save(s) {
      lsSet(LSKEY, s);
      if (!sb) return;
      const { error } = await sb.from('ca_settings')
        .upsert({ user_id: userId, data: s, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
      if (error) throw error;
    },

    // Letterhead PDFs
    async putLetterhead(firmId, bytes) {
      const path = sb ? `${userId}/${firmId}.pdf` : `local/${firmId}`;
      if (sb) {
        const { error } = await sb.storage.from('letterheads')
          .upload(path, new Blob([bytes], { type: 'application/pdf' }), { upsert: true, contentType: 'application/pdf' });
        if (error) throw error;
      } else if (!lsSet('casd.lh.' + firmId, bytesToB64(bytes))) {
        throw new Error('This letterhead is too large to keep in the browser (preview mode).');
      }
      lhCache.set(path, bytes);
      return path;
    },
    async getLetterhead(path) {
      if (!path) return null;
      if (lhCache.has(path)) return lhCache.get(path);
      let bytes = null;
      if (sb) {
        const { data, error } = await sb.storage.from('letterheads').download(path);
        if (error) throw error;
        bytes = new Uint8Array(await data.arrayBuffer());
      } else {
        const b64 = lsGet('casd.lh.' + path.split('/')[1]);
        if (b64) bytes = b64ToBytes(b64);
      }
      if (bytes) lhCache.set(path, bytes);
      return bytes;
    },
    async removeLetterhead(path) {
      if (!path) return;
      lhCache.delete(path);
      if (sb) { const { error } = await sb.storage.from('letterheads').remove([path]); if (error) throw error; }
      else localStorage.removeItem('casd.lh.' + path.split('/')[1]);
    },
    forget() { lhCache.clear(); },
  };
}

function b64ToBytes(b64) { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
function bytesToB64(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
