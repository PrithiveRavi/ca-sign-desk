# CA Sign Desk: project notes and handoff

Web app for a Chartered Accountant (single signatory, Tamil Nadu) to sign financial statements,
audit reports, CA certificates and any PDF. It produces a visible CA block plus a PKCS#7 digital
signature, and gives back the signed PDF. No signed data is stored anywhere.

## Decisions already made by the user (do not re-ask)
- Signature: visible image block **and** cryptographic signature (adbe.pkcs7.detached, SHA-256).
- Content: both (sign uploaded PDFs, and generate certificates from templates).
- Hosting: Cloudflare, with Supabase Auth login. **No storage of signed documents.**
- Settings are stored **online in Supabase**, private to the login: signatory details + signature
  image, and **2 firms** (more can be added), each with its own name, FRN, designation, address,
  seal image and **letterhead PDF**. Same signatory for both firms. One letterhead per firm; choosing
  the firm picks its letterhead.
- Users: one signatory only.
- Signing happens **in the browser**: the .pfx, its password and the PDFs never reach a server.
- Signature block layout: standard CA block (For <Firm> / Chartered Accountants / FRN / signature
  image + optional seal / "Digitally signed by … Date" / Name / Partner or Proprietor / M.No. /
  UDIN / Place / Date).
- Deployment: the app is a **Cloudflare Worker with static assets** (not Pages), connected to GitHub
  through Workers Builds. They declined
  to paste a Cloudflare API token into the session, and Node.js would not install on their Windows PC
  (MSI error 1603), so do not rely on wrangler from their PC.
- The user prefers to be asked questions before Claude builds anything.

## Code layout
- `src/signer.js`: core. `loadP12()` (node-forge), `signPdf()` draws the block with pdf-lib, adds a
  signature placeholder (ByteRange plus a 16 KB Contents field), then signs the byte ranges with CMS.
  `verifyPdfSignature()` is a structural self-check. `blockGeometry()` is shared with the on-screen preview.
- `src/templates.js`: Net Worth, Turnover and General certificate generators (A4, letterhead,
  Indian number format, amount in words). Each returns `{bytes, placement}`. `build(profile, data, letterhead)`:
  with a letterhead `{bytes, topMm, bottomMm}`, page 1 of that PDF is drawn as the background of every
  page and text runs between the two margins; without one, a typed heading is drawn.
- `src/app.js`: UI (Sign PDF / Create Certificate / Settings tabs, pdf.js preview, draggable
  stamp, Supabase login). `__PREVIEW__` build flag: login off plus a "demo certificate" button.
- `src/store.js`: settings storage. Real app: table `public.ca_settings` (one row per user, `data` jsonb,
  RLS = own row only) and private bucket `letterheads` (path `<user_id>/<firm_id>.pdf`, PDF only, 10 MB,
  RLS = own folder only). Keeps a localStorage cache (`casd.settings`, cleared on logout). On first
  login with no server row it uploads the old one-firm browser data (`casd.profile`, `casd.sigImg`,
  `casd.sealImg`) as firm 1. Preview build: everything in localStorage.
  Settings shape: `{ me:{name,mno,place,showDigitalLine}, sigImg, firms:[{id,firm,frn,designation,address,
  phone,email,sealImg,letterhead:{path,name,info,topMm,bottomMm}}], activeFirm }`. In app.js, `profile`,
  `sigImg` and `sealImg` are derived from it for the active firm (`recompute()`).
- `src/config.js`: Supabase URL and publishable key (project ref `vgyxalpccuzlwbnhvblh`).
- `public/`: index.html and app.css. `build.mjs` bundles with esbuild into `dist/` (real app) and
  `preview/` (demo build). The pdf.js worker is copied as `pdf.worker.min.js` (a .js extension, so
  static hosts serve the right MIME type).
- `wrangler.jsonc`: Workers static-assets config (`./dist`). This is the live deployment config.

Build: `npm ci && npm run build`. Tested: pdfsig (poppler) reports "Signature is Valid / Total
document signed" for signed files; Playwright end-to-end tests passed.

A private preview artifact exists (login off, demo certificate):
https://claude.ai/artifact/LgUdadWUYGCSGY5L3xMvN6 (slug 9f60ab69-f26b-4898-8935-fe49248f53cb).
It was built from `preview/`.

## Current status (as of 2026-12-11)
- **Live at https://sign.taxchennai.org** (also `ca-sign-desk.prithiveandco.workers.dev`).
- Cloudflare account: **Prithiveandco@gmail.com's Account** (`837674f2aa38cc7041cd07b6b3d823b5`). It holds
  the Worker `ca-sign-desk` and the zone `taxchennai.org`. The user's other account (Taxchennai8) is empty;
  the connector sees both, so pass `account_id` explicitly.
- Hosting: Worker with static assets (`./dist`), no bindings. `sign.taxchennai.org` is a Workers custom
  domain (Cloudflare created the DNS record and certificate; the certificate is active).
- Workers Builds is connected to `PrithiveRavi/ca-sign-desk`: every push to `main` runs `npm run build`
  then `npx wrangler deploy`. No local tooling needed on the user's PC.
- The old `ca-sign-desk.pages.dev` NXDOMAIN was because the app was never a Pages project.
- Other records on `taxchennai.org` (apex → Pages `taxchennai-live`, www, cmareportgenerator,
  gstintelligence) belong to other apps: do not touch them.
- Supabase (project "PrithiveRavi's Project", ref `vgyxalpccuzlwbnhvblh`, org "PrithiveRavi's Org"):
  the user set Site URL and Redirect URLs to `https://sign.taxchennai.org`, created their account and
  turned off new sign-ups. In the dashboard the project shows by name, not ref; give the user direct
  links such as `https://supabase.com/dashboard/project/vgyxalpccuzlwbnhvblh/auth/url-configuration`.

- Supabase migration `ca_settings_and_letterheads` applied (table, RLS, bucket, storage policies). RLS was
  checked by SQL impersonation: own row/file visible; another user and anon see nothing.

## Next steps
0. Firms + letterheads feature: built and tested on branch `claude/firms-letterheads` (preview build in
   Playwright, signatures valid with pdfsig). The online (Supabase) code path could not be exercised
   from the session because its network blocks supabase.co; the user should check it after merge.
   The user has not yet sent their 2 real letterhead PDFs; they upload them in Settings.
1. The user should test the live site end to end (login, Settings, sign a PDF, check in Adobe Reader).
   This session's network could not reach the site, so it was not checked from here.
2. Find out the user's DSC type. They were not sure. Most Indian Class 3 DSCs since 2021 are on USB
   tokens (ePass2003, ProxKey, HYP2003, mToken), and a browser cannot use those. If it is a token,
   propose and (after asking) build a small Windows local signer helper (PKCS#11 / Windows cert store,
   localhost API that signs a hash) that the web app calls in place of the .pfx path. Until then the
   user can use "Visible stamp only" and sign with the token's own utility.

## Known limits
- RSA .pfx/.p12 only. Re-signing an already-signed PDF invalidates the old signature (the app warns).
  Encrypted PDFs must be unlocked first. pdf-lib rewrites the file (no incremental update).
