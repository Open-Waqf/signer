# Open Waqf Signer (الموقّع)

A free app to sign PDF documents on your phone or computer, and to check signed ones. No ads, no account, no tracking.
It works without internet, and your documents never leave your device.

* **Android:** [Open Signer on Google Play](https://play.google.com/store/apps/details?id=org.openwaqf.signer)
  (Android 7 or newer)
* **Website:** [sign.open-waqf.org](https://sign.open-waqf.org) (iPhone, computer, any recent browser)

To keep the website as an app: on iPhone, open it in Safari, tap Share, then **Add to Home Screen**. On a computer,
click the install icon in the address bar of Chrome, Edge or Brave.

## What it does

* **Sign.** Draw your signature, or type your name in a handwriting style. In the saved PDF it looks like real ink.
* **Add** the date (numbers, words or Hijri), initials, text, your name, or a stamp from a picture.
* **Save once, use again.** Your signatures and stamps are kept on your device.
* **Continue later.** Unfinished work is kept if the app is closed.
* **Several signers.** Each signer is listed, and a 6-digit code helps the next one notice a file that changed on the way.
* **Check a file.** Paste the fingerprint the sender gave you, and the app says Intact or Changed.
* **Use your own certificate** (.p12/.pfx) for a digital signature that Adobe Acrobat can check.
* **5 languages.** English, Arabic, French, Spanish and Italian. A native speaker has not yet reviewed the Spanish and
  Italian texts.
* **Scans too.** Scanned, turned and cropped pages work. A PDF locked with a password is refused with a clear message.

When you save with a connection, a fingerprint of the signed document (never the document) is sent to a public
timestamp service. [How signing and checking work](docs/how-signing-works.md) explains this, what each check proves, and
what kind of signature this is.

## For developers

You need Node.js 22 or newer.

```bash
git clone https://github.com/Open-Waqf/signer.git
cd signer
npm ci
npm run dev      # the app at http://localhost:5173
npm run check    # types, translations and the browser tests
```

* [Build, test and release](docs/development.md): Android build, phone tests, signing, release command, timestamp relay.
* [Architecture](docs/architecture/) and [dependency rules](docs/DEPENDENCIES.md): read the rules before an upgrade.

## Licence

[PolyForm Perimeter 1.0.1](LICENSE). Free to use, also at work. You may not offer a competing app made from this code,
even a free one, without our written permission.

**Why this licence?** This app is a gift: free, with no ads. We do not want someone to copy it, add ads or trackers, and
sell it to the people it was made for. We chose PolyForm Perimeter because it still lets everyone use the app at work.
It also blocks free copies, so if you want to publish one for a good purpose, write to us: contact@open-waqf.org

An [Open Waqf](https://open-waqf.org) project.
