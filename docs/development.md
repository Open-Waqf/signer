# Build, test and release

## How it is built

* **Core:** TypeScript (strict), Vite, Lit (Web Components).
* **Android:** Capacitor 8 (no iOS app yet; iOS users can install the web app).
* **PDF:** `pdf-lib` (editing and saving) and `pdfjs-dist` (rendering; its fonts, cmaps and image decoders are copied
  into `public/`).
* **Cryptography:** Web Crypto (`crypto.subtle`) for SHA-256, `node-forge` and `@signpdf` for certificate signatures.
* **Offline:** a Workbox service worker (`src/sw.ts`) precaches the app and receives shared files.
* **Module map:** [architecture/](architecture/) (app shell, workspace, PDF pipeline). Dependency rules: [DEPENDENCIES.md](DEPENDENCIES.md).
* **Search engines:** `public/sitemap.xml` lists one page per language, and the app gives each one its own title,
  description and canonical address (`updateMeta` in `src/lib/i18n-service.ts`).

## Setup

* Node.js 22+ (`.nvmrc`; the Capacitor 8 CLI needs it)
* For the Android app: a JDK 21 and the Android SDK (Android Studio installs both)

```bash
npm ci          # install exactly what package-lock.json lists
npm run dev     # the app at http://localhost:5173, reloads on every save
```

TypeScript is pinned to 6.0.x on purpose. Read [DEPENDENCIES.md](DEPENDENCIES.md) before upgrading anything.

## Everyday commands

| Command | What it does |
|---|---|
| `npm run dev` | Run the app in the browser, with live reload |
| `npm run check` | Typecheck, translations and all tests: run before every commit |
| `npm run check -- --build` | The same on every screen, against the production build in `dist/` (offline included). The release script runs this before it tags |
| `npm run test:build` | All tests against the production build |
| `npm run build` | Production build into `dist/` |
| `npm run android:run` | Build and install **Signer Dev** on your USB phone |
| `npm run android:live` | Signer Dev loads from this computer and reloads on every save |
| `npm run test:android` | Maestro flows on your USB phone |
| `npm run android:release` | Signed `.aab` for Play Console |
| `npm run release` | Release a new version (website and Android), see below |

## Check before every commit

```bash
npm run check
```

It runs the typecheck, the translation check (every language has every text, and every
text is used) and the Playwright tests, in that order, and stops at the first failure with
a plain message. The parts also run alone: `npm run typecheck`, `npm run check-i18n`,
`npm test`. Tests use at most 4 browsers at once (1 on CI). After a failure,
`npx playwright show-report` opens the details.

The same tests run on three screens (Playwright projects in `playwright.config.ts`):

| Project | Screen | Runs in |
|---|---|---|
| `phone` | Pixel 5, touch, English: every test | `npm run check`, GitHub |
| `phone-ar` | Pixel 5, Arabic (right to left): tests tagged `@rtl` / `@rtl-only` | `npm run check`, GitHub |
| `desktop` | Desktop Chrome: every test | `npm run check -- --desktop`, GitHub |

Tags in a test title choose where it runs: `@desktop` or `@phone` (one screen only), `@rtl`
(also in Arabic), `@rtl-only` (only in Arabic). `tests/support/ui.ts` clicks the right button
for the screen (`tid(page, 'btn-add-date')`). `tests/android.spec.ts` runs the app as if it
were the Android app, through a fake Android bridge (`tests/support/native-fake.ts`): saving
into Documents, the share sheet, "Open with", the Back button. A test for a known, not yet
fixed bug is marked `test.fixme(…, 'Bug <id>: …')` and switched on with the fix.

`npm run test:build` runs the same tests against the production build (`vite preview`), as
GitHub does before deploying.

GitHub (`.github/workflows/deploy.yml`): every push to `develop` runs the checks and
deploys nothing. Only a version tag (`vX.Y.Z`, pushed by `npm run release`) deploys
sign.open-waqf.org, and only if the tag matches `package.json` and all checks pass.

On Ubuntu 26.04, Playwright needs `export PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu24.04-x64`
(put it in `~/.bashrc`).

## Test Certificate Fixture

For Playwright certificate-signing tests, a dummy self-signed PKCS#12 fixture is committed at:

`tests/fixtures/test-cert.p12`

Fixture password (test-only): `owq-test-1234`

## Test on your phone

Plug in your phone with USB debugging on. Both commands install **Signer Dev**
(`org.openwaqf.signer.dev`): it has its own name and data, so it sits next to the Play
Store app without touching it.

```bash
npm run android:run    # build, install and open Signer Dev
npm run android:live   # the phone loads the app from this computer and updates on every save (Ctrl+C to stop)
```

After a live session, run `npm run android:run` once so the phone has a normal build again.

First time only: Settings → About phone → tap "Build number" 7 times, then Developer
options → USB debugging on, plug in, tap "Allow".

**Over Wi-Fi (no cable):** phone and computer on the same Wi-Fi. On the phone: Developer
options → Wireless debugging on → "Pair device with pairing code". Use the `adb` from the
Android SDK (`~/Android/Sdk/platform-tools/adb`): an older system `adb` (for example
version 34 from the Linux package) fails to pair. Stop the old one first so the two do not
clash.

```bash
adb kill-server                                   # the system adb, if it is running
~/Android/Sdk/platform-tools/adb pair <ip>:<pairing-port> <code>
~/Android/Sdk/platform-tools/adb mdns services    # shows <ip>:<connect-port> (_adb-tls-connect)
~/Android/Sdk/platform-tools/adb connect <ip>:<connect-port>
```

If an emulator is also known, `cap run` asks which device to use: pass the phone, for
example `npm run android:run -- --target <device name from adb devices>`. The project's
scripts already put the SDK's `adb` first. Turn Wireless debugging off when you are done.

## App icons

Icons are generated from `assets/` only when they change. The tool is not installed; run it with npx:

```bash
npx @capacitor/assets generate --android
```

## Phone tests (Maestro)

Seven short flows in `maestro/android/` tap through the real app on your phone, for what only a
real phone shows: opening a PDF, saving into Documents and the Android share sheet, the
Android language picker, the Back button closing the Saved sheet, a draft surviving the app being
closed, **Share to Signer** through the real share sheet, and a typed signature with a Hijri date. They always target Signer Dev, never the Play Store app. After the
run, the command checks through adb that a new signed PDF really is in the phone's Documents
folder. A flow that waits for a bug fix goes in `maestro/android/pending/` (not run) until the fix lands.

```bash
npm run test:android                      # install a fresh Signer Dev, then run all flows
npm run test:android -- --no-install      # use the Signer Dev already on the phone
npm run test:android -- maestro/android/flows/02-sign-save-share.yaml     # one flow
```

Keep the phone unlocked while the flows run. Maestro is installed once with
`curl -Ls "https://get.maestro.mobile.dev" | bash`; the command tells you if it is missing.

## Release a new version

```bash
npm run release                 # 0.41.0 -> 0.42.0 (the middle number goes up)
npm run release -- 1.0.0        # an exact version (never lower)
npm run release -- --dry-run    # show what would happen, change nothing
```

One command does it all, and asks before changing anything:

1. Checks you are on `develop`, have nothing uncommitted, and are not behind GitHub.
2. Lists the commits since the last release and opens your editor for an optional
   "What's new" note (max 500 characters, like Google Play), saved in
   `fastlane/metadata/android/en-US/changelogs/<versionCode>.txt`.
3. Sets the version in `package.json`, `package-lock.json` and `android/app/build.gradle`
   (`versionName`, and `versionCode` + 1).
4. Runs the production build, `npm run check` and an Android build check. If anything fails,
   every file is put back and nothing is committed.
5. Commits `Release X`, tags `vX` and pushes both together.
6. Builds the signed `.aab` (`npm run android:release`) for you to upload in Play Console.

If the push fails (no internet), the release stays committed and tagged on your computer,
and the script prints the one command that finishes it.

## Android release build only

```bash
npm run android:release
```

Builds the signed `.aab` for Play Console (nothing is uploaded). Unlock the Cryptomator vault
first. Signing comes from `android/keystore.properties` (git-ignored: `storeFile`,
`storePassword`, `keyAlias`, `keyPassword`), else from `SIGNER_KEYSTORE`, `SIGNER_KS_PASS`,
`SIGNER_KEY_ALIAS` [`SIGNER_KEY_PASS`], else it asks. The script checks the bundle is signed with the key Play Console expects
(SHA-1 `BB:7B:A6:…:8A:08`) and stops if not. Without any signing setup, Gradle still builds an
unsigned bundle, so Android Studio and CI keep working.

## Timestamp relay (Cloudflare Worker)

If the app is hosted on GitHub Pages, deploy the TSA relay as a separate Cloudflare Worker:

* Worker source: `workers/tsa-relay/src/index.ts`
* Worker config: `workers/tsa-relay/wrangler.toml`
* Recommended route: `https://tsa.open-waqf.org/api/tsa`

Runtime behavior:

* Browser sends RFC 3161 query bytes to `VITE_TSA_RELAY_URL`.
* Relay forwards only timestamp-query bytes to FreeTSA (`https://freetsa.org/tsr`).
* PDF bytes are never uploaded.

App setting (in `.env.production`, so every production build has it: website and Android app):

* `VITE_TSA_RELAY_URL=https://tsa.open-waqf.org/api/tsa`

The dev server does not set it, so timestamps there use the device clock. The relay answers browsers only from the
addresses in `ALLOWED_ORIGIN` (`workers/tsa-relay/wrangler.toml`), and accepts only small RFC 3161 requests.

Required CSP update (already included in `index.html`):

* `connect-src 'self' data: https://tsa.open-waqf.org`

GitHub Actions deploy workflow for relay:

* `.github/workflows/deploy-tsa-relay.yml`
* Requires secrets:
  * `CLOUDFLARE_API_TOKEN`
  * `CLOUDFLARE_ACCOUNT_ID`
