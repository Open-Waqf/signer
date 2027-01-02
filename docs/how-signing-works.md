# How signing and checking work

## What is in a signed file

* **File fingerprint (SHA-256).** When you save, the app computes the SHA-256 fingerprint of the exact file. If the
  receiver gets it in a separate message, **Verify** tells them whether the file they hold is the one you saved, byte
  for byte. This check is the proof. Nothing below is.
* **Signer record and history.** A document ID and the list of signers are written into the PDF metadata. Each entry
  records the fingerprint of the file that signer opened, whether they checked the code, and the time. It shows where
  a file came from, not that it is unchanged: anyone can edit metadata.
* **Audit page.** If you turn it on, a page with a QR code and the list of signers is added at the end. It marks a
  code check that was skipped. The fingerprint is made after this page, so it is shown when you finish, not on it.
* **Timestamp.** At every save with a connection, the app (web and Android) asks a public Time Stamping Authority
  (FreeTSA, through our relay) to timestamp a hash, and stores the reply in the file. There is no switch for it. Only
  the hash is sent, never the file. The app does not check the reply. The hash is the one of the signer history, not
  the file fingerprint, so standard tools can read the reply but not match it to the file. Without a connection the
  clock of the device is used, and labelled as such.
* **Certificate signature (.p12/.pfx).** With your own certificate, the app adds a standard digital signature that
  Adobe Acrobat and other PDF readers can check. The certificate and its password are used in memory for one save and
  never stored.

## Two people sign

1. Alice signs and taps **Finish**. Under **For verification** she finds the file fingerprint and a 6-digit **code for
   the next signer**.
2. Alice sends Bob the PDF, and the code in a separate message.
3. Bob opens the PDF in Signer. A banner says that it was signed before, and offers to check the code. It never blocks
   signing.
4. Bob checks the code or skips it, signs, and taps **Finish**. The new file has a new fingerprint covering both.

A matching code shows that the file was not changed by accident on the way. It is short, so it does not protect against
a deliberate forgery. For that, compare the full fingerprint.

## Checking a signed file

1. Open **Verify**, or scan the QR code on the audit page, and choose the PDF.
2. The answer is at the top: **Not confirmed yet**, until you paste a fingerprint.
3. Paste the fingerprint the sender gave you:
    * **Intact:** the file is exactly the one the sender saved.
    * **Changed:** the file is different, or it is not the one the link was made for.

## What kind of signature is this?

* A drawn or typed signature or a stamp is a **simple electronic signature**. Many everyday agreements accept it, but
  that depends on the country and the document. This is not legal advice.
* A certificate signature is as trustworthy as the certificate you use.
* Signer is **not** a qualified signature service (such as eIDAS QES), which some documents legally require.
* Saving with Signer changes the file, so a digital signature already in it, from another tool, shows as broken after.

## What stays on the device

* Saved signatures, stamps and settings are in the storage of the browser or the app. **Forget My Data** deletes them.
* While you edit, the open PDF and the items you placed are kept too, so they survive the app being closed. They are
  deleted when you finish, leave without saving, or delete them on the home screen.
* On Android 10 and older, the app needs the storage permission to save into Documents and asks at the first save.

Everything happens in the memory of the device. Files under 25 MB work best; a very large one can fail on an old phone.
