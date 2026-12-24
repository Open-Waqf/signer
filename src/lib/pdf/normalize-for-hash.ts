// normalize-for-hash.ts: the PDF bytes the signer history is computed on.
// Used by the hash worker AND its main-thread fallback: both must give the same hash, or an
// untouched file is reported as a broken chain (audit Dec 2026).
import {PDFDocument, PDFName} from 'pdf-lib';

export async function normalizeForHash(fileData: Uint8Array): Promise<Uint8Array> {
    const pdfDoc = await PDFDocument.load(fileData, {updateMetadata: false});
    pdfDoc.setSubject('');
    pdfDoc.setCreationDate(new Date(0));
    pdfDoc.setModificationDate(new Date(0));
    // The signer chain payload is mirrored into a redundant /OpenWaqfChain info-dict
    // key by setSignaturesSubject(). It must be left out exactly like Subject: otherwise the
    // integrity anchor computed before finalization never matches the saved file.
    try {
        (pdfDoc as any).getInfoDict().delete(PDFName.of('OpenWaqfChain'));
    } catch {
        // No info dict present (or key already absent): nothing to strip.
    }
    return pdfDoc.save();
}
