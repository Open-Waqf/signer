# Security

Open Waqf Signer signs and checks PDF files on your device. Your PDF never touches a server. There is no account,
no analytics and no cookies. One thing goes out, and only when you are online: the fingerprint of the saved file
is sent to a public Time Stamping Authority through our relay (a Cloudflare Worker in this repository) to get a
timestamp. A certificate file and its password are used in memory for one save and are never stored.

So a security problem here is most likely one of these:

- The app or the website sends or keeps something it should not: a PDF, a signature, a certificate, a password.
- A changed PDF that the app still shows as unchanged, or a signature or record that the app shows wrongly.
- A weakness in the timestamp relay: using it for something other than timestamps, or learning who signed what.
- A way to make the app run code or show content it should not, for example through an opened PDF or through its
  offline cache.
- A weakness in how the app is built and published: the GitHub Actions of this repository, the website and relay
  deploys, the Android build.

## How to report a problem

Please do not open a public issue for a security problem. Use one of these two private ways:

- On GitHub: the "Report a vulnerability" button in the Security tab of this repository.
- By email: security@open-waqf.org

Say what you found, how to make it happen again, and on which device, browser and app version.

We aim to answer within 7 days. Once a fix is released, the problem is described in the release notes, with your
name if you wish.

## Which versions get fixes

Only the latest release, on the website and on Google Play.

## What is not a security problem

- The legal weight of a signature. `docs/how-signing-works.md` says what kind of signature this is and what it does not prove.
- The signer record in the PDF metadata can be edited by anyone: `docs/how-signing-works.md` says so, and the fingerprint is the
  check that counts.
- Problems that need a phone or a browser that is already taken over (rooted phone, malware, a hostile browser
  extension).
- Flaws in the browser, in Android or in a library itself: please report them to their authors, and tell us so we
  update.
