# CA Sign Desk: project notes and handoff

Web app for a Chartered Accountant (single signatory, Tamil Nadu) to sign financial statements,
audit reports, CA certificates and any PDF. It produces a visible CA block plus a PKCS#7 digital
signature, and gives back the signed PDF. No signed data is stored anywhere.

## Decisions already made by the user (do not re-ask)
- Signature: visible image block **and** cryptographic signature (adbe.pkcs7.detached, SHA-256).
- Content: both (sign uploaded PDFs, and generate certificates from templates).
- Hosting: Cloudflare, with Supabase Auth login. **No storage of signed documents.**
- Users: one signatory only.
- Signing happens **in the browser**: the .pfx, its password and the PDFs never reach a server.
- Signature block layout: standard CA block (For <Firm> / Chartered Accountants / FRN / signature
  image + optional seal / "Digitally signed by … Date" / Name / Partner or Proprietor / M.No. /
  UDIN / Place / Date).
- Deployment: the user deploys through **GitHub → Cloudflare Pages (Git integration)**. They declined
  to paste a Cloudflare API token into the session, and Node.js would not install on their Windows PC
  (MSI error 1603), so do not rely on wrangler from their PC.
- The user prefers to be asked questions before Claude builds anything.

## Code layout
- `src/signer.js`: core. `loadP12()` (node-forge), `signPdf()` draws the block with pdf-lib, adds a
  signature placeholder (ByteRange plus a 16 KB Contents field), then signs the byte ranges with CMS.
  `verifyPdfSignature()` is a structural self-check. `blockGeometry()` is shared with the on-screen preview.
- `src/templates.js`: Net Worth, Turnover and General certificate generators (A4, letterhead,
  Indian number format, amount in words). Each returns `{bytes, placement}`.
- `src/app.js`: UI (Sign PDF / Create Certificate / Settings tabs, pdf.js preview, draggable
  stamp, Supabase login). `__PREVIEW__` build flag: login off plus a "demo certificate" button.
- `src/config.js`: Supabase URL and publishable key (project ref `vgyxalpccuzlwbnhvblh`).
- `public/`: index.html and app.css. `build.mjs` bundles with esbuild into `dist/` (real app) and
  `preview/` (demo build). The pdf.js worker is copied as `pdf.worker.min.js` (a .js extension, so
  static hosts serve the right MIME type).
- `wrangler.jsonc`: Workers static-assets config (`./dist`), in case the project is a Worker, not Pages.

Build: `npm ci && npm run build`. Tested: pdfsig (poppler) reports "Signature is Valid / Total
document signed" for signed files; Playwright end-to-end tests passed.

A private preview artifact exists (login off, demo certificate):
https://claude.ai/artifact/LgUdadWUYGCSGY5L3xMvN6 (slug 9f60ab69-f26b-4898-8935-fe49248f53cb).
It was built from `preview/`.

## Current status (as of 2026-12-11)
- Code pushed to `main` of prithiveravi/ca-sign-desk.
- The user connected Cloudflare Pages to the repo. **`ca-sign-desk.pages.dev` returned NXDOMAIN.**
  The cause is likely that the Pages project / domain lives in the user's *other* Cloudflare account
  (their firm account), not the one the previous session's Cloudflare connector was logged into.
  The real URL may also carry a suffix, or the project may be a Worker (`*.workers.dev`).
- The user has their **own domain** in that Cloudflare account and wants the app on it.

## Next steps
1. With the Cloudflare connector (now logged into the correct account), check Pages projects and
   Workers: find the `ca-sign-desk` project, its real URL, the latest deployment status and the
   build log. The expected build settings are: preset None, build command `npm run build`,
   output `dist`, branch `main`. Fix whatever failed.
2. Ask the user which subdomain they want (e.g. `sign.<their-domain>`), then add it as a custom domain.
3. Supabase Auth (the Supabase MCP has no auth-config tool, so guide the user through the dashboard):
   set the Site URL and Redirect URLs to the final address; the user creates their account; then turn
   OFF "Allow new users to sign up".
4. Find out the user's DSC type. They were not sure. Most Indian Class 3 DSCs since 2021 are on USB
   tokens (ePass2003, ProxKey, HYP2003, mToken), and a browser cannot use those. If it is a token,
   propose and (after asking) build a small Windows local signer helper (PKCS#11 / Windows cert store,
   localhost API that signs a hash) that the web app calls in place of the .pfx path. Until then the
   user can use "Visible stamp only" and sign with the token's own utility.

## Known limits
- RSA .pfx/.p12 only. Re-signing an already-signed PDF invalidates the old signature (the app warns).
  Encrypted PDFs must be unlocked first. pdf-lib rewrites the file (no incremental update).
