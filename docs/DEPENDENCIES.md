# Dependencies: what ships, what is a tool, and what is pinned

## Two kinds of dependencies

| Kind | Where in package.json | Reaches users? | Examples |
|---|---|---|---|
| **Shipped** | `dependencies` | Yes: bundled into the web app or built into the Android app | lit, pdf-lib, pdfjs-dist, node-forge, @signpdf/*, qrcode, @capacitor/core and plugins, @capacitor/android |
| **Tools** | `devDependencies` | No: they only run on your machine or in CI | vite, vite-plugin-pwa, typescript, @playwright/test, @capacitor/cli, @types/* |

Rule: if a package is not imported by `src/` and not compiled into the Android app, it is a
tool and belongs in `devDependencies`.

## Security alerts: which ones matter

- `npm audit --omit=dev` lists alerts in **shipped** code. These reach users. Fix them quickly,
  with the full test suite.
- `npm audit` (no flag) also lists alerts in **tools**. They run only on your machine with your
  own files, so they are not urgent. Take the fixes when Dependabot offers them, never with
  `npm audit fix --force` (it downgrades major versions).

## Updates (Dependabot)

Once a month, Dependabot (`.github/dependabot.yml`) opens at most:
- one pull request with all npm minor and patch updates together,
- separate pull requests for npm major versions,
- one pull request for the GitHub Actions versions.

Each pull request runs the full checks on GitHub. Merge it if they pass, then pull and
release as usual. Dependabot never proposes TypeScript 7 or any `pdfjs-dist` update (see
below). It does not touch Android Gradle Plugin or Gradle: those follow Android Studio.

## Pinned versions and why

Do not upgrade these, and decline any tool (npm, Dependabot) that offers to.

| What | Kind | Stay on | Why | Before moving on |
|---|---|---|---|---|
| `typescript` | Tool | `6.0.x` | TypeScript 7 ships no `tsserver` (still true for 7.0.2), so IntelliJ loses type checking. | IntelliJ supports TypeScript 7. |

## Upgrade notes (things that broke once, and how they were fixed)

- **Vite 8** reads the `default` export of CommonJS packages as the whole module. The app
  now imports the named class `SignPdf` from `@signpdf/signpdf`. Test 4.5 (certificate
  signing) fails if this comes back.
- **`buffer`** must stay a direct dependency. The certificate signing libraries
  (`@signpdf/*`) expect Node's `Buffer`, and the app loads this package for them at signing
  time. It used to arrive through the QR scanner libraries, so removing those (Nov 2026)
  silently broke certificate signing. Test 4.5 catches this.
- **pdf.js 6** (`pdfjs-dist`):
  - `PDFDocumentProxy.destroy()` is gone. Call `doc.loadingTask.destroy()`.
  - JBIG2 and CCITT (fax) images and JPEG 2000 images, common in scans and archives, are
    decoded with files in `public/wasm/`, passed as `wasmUrl`. Without them those pages
    render blank, with no error. Tests 11.1 (CCITT) and 11.2 (JPEG 2000) catch this.
    The JPEG 2000 files were missing until Nov 2026 (pdf.js 6.5 upgrade).
  - After each pdf.js upgrade, copy `cmaps/`, `standard_fonts/`, the four `jbig2` files and
    the four `openjpeg` files (`LICENSE_*`, `.wasm`, `_nowasm_fallback.js`) from
    `node_modules/pdfjs-dist/` into `public/`. The `_nowasm_fallback.js` files are for old
    WebViews without WebAssembly. Never ship `quickjs-eval.*` (it runs JavaScript from
    PDFs). `qcms_bg.wasm` (exact colour profiles) is left out on purpose: pdf.js falls back
    to its own colour conversion.
  - Versions 5.6.83 up to (not including) 6.2.108 have a JavaScript-execution advisory.
    Never go back into that range.
  - pdf.js 6.5 needs Chromium 119 or newer: it calls `Promise.withResolvers`. Measured with
    old Chromium builds: 115 and older start the app but open no PDF, 93 and older do not even
    start it. 119 is also the last WebView made for Android 7. In the Android app
    `public/old-webview.js` shows a page that says what to update. After a pdf.js upgrade,
    measure again, and change the test in that file if the lowest version moved.
- **Android Gradle Plugin 9 / Gradle 9**: the app's `build.gradle` uses
  `proguard-android-optimize.txt` (AGP 9 rejects `proguard-android.txt`). Upgrade Gradle
  with `./gradlew wrapper --gradle-version <x>` from the `android/` folder.
- **AGP must not be newer than Android Studio supports**, or Studio refuses to sync.
  Android Studio 2025.3 supports AGP up to 9.2 (we use 9.2.1). Update Studio first
  (JetBrains Toolbox), then take the AGP version its upgrade assistant offers.

## Traps to keep

- `vite.config.ts` keeps `optimizeDeps: {entries: ['index.html']}`. Without it, a cold
  Vite cache also scans the web copy that `cap sync` puts in
  `android/app/src/main/assets/public`, and the tests fail.
- Node 22 or newer (`.nvmrc`, `engines` in `package.json`): the Capacitor 8 CLI needs it.
- Keep the `@capacitor/*` packages on the same minor version (for example all 8.5.x).
- The Android app is shrunk by R8 (`minifyEnabled true` in `android/app/build.gradle`, for
  Signer Dev and for the release). After adding or updating a native plugin, test it in
  Signer Dev: a plugin that R8 breaks fails there too.

## Other exact versions (no known trap)

`@capacitor/status-bar` `8.0.4`, `lit` `3.3.3`, `node-forge` `1.4.2`, `pdf-lib` `1.17.1`
and `@playwright/test` `1.64.0` are written as exact versions, but nothing is known to
break on newer releases. Update them like any other package, with the full test suite.
`node-forge` parses user certificates, so take its security releases quickly.
`pdfjs-dist` is exact on purpose: the files copied into `public/` (cmaps, fonts, wasm) must
match its version, so upgrade it by hand following the notes above.
