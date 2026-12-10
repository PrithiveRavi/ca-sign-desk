# CA Sign Desk

Signs financial statements, audit reports, certificates and any PDF with:
- a visible CA block (firm, FRN, signature image, seal, name, M.No., UDIN, place, date), and
- a PKCS#7 / CMS digital signature from your .pfx / .p12 certificate (shows as signed in Adobe Reader).

It can also generate Net Worth, Turnover and General certificates from a form, then sign them.

**Privacy:** all signing runs inside the browser. The certificate, its password and the PDFs never leave
the computer. Supabase is used only for login. Firm details and the signature/seal images are kept in the
browser's local storage.

## Deploy to Cloudflare (once)
    npm install
    npm run build
    npx wrangler login
    npx wrangler deploy

## Supabase setup (project vgyxalpccuzlwbnhvblh)
1. Authentication > URL Configuration: set Site URL to your workers.dev URL and add it to Redirect URLs.
2. Open the site, click "Create account", confirm the email and log in.
3. Authentication > Sign In / Providers: turn OFF "Allow new users to sign up" so only you can log in.

## Limits
- Works with exportable .pfx/.p12 RSA certificates. USB-token DSCs (ePass, ProxKey) cannot be reached
  from a browser.
- Re-signing a PDF that is already digitally signed invalidates the earlier signature (the app warns you).
- Password-protected PDFs must be unlocked first.
