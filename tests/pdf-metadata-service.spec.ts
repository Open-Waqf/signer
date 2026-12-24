import {expect, test} from '@playwright/test';
import {PDFDocument, PDFHexString} from 'pdf-lib';
import {readMetadataID, setSignaturesSubject} from '../src/lib/pdf/metadata-service';
import {SignaturePayload} from '../src/types';

test('metadata-service roundtrips signature subject data', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    doc.setKeywords(['ref:ABC123']);

    const signatures: SignaturePayload[] = [{
        signerIndex: 1,
        challengeHash: 'a'.repeat(64),
        openedDocumentHash: 'b'.repeat(64),
        previousHashManuallyVerified: true,
        timestampIso: new Date(0).toISOString(),
        signerAnnotationIds: ['x1'],
        validationLog: null,
        refId: 'ABC123',
        auditPageIncluded: true,
        hardwareFallbackUsed: false,
        isHardwareBacked: false,
    }];
    setSignaturesSubject(doc, signatures);
    const bytes = new Uint8Array(await doc.save());

    const meta = await readMetadataID(bytes);
    expect(meta.id).toBe('ABC123');
    expect(meta.signatures).toHaveLength(1);
    expect(meta.signatures[0].openedDocumentHash).toBe('b'.repeat(64));
});

test('metadata-service: a filled form is not a certificate signature, a real one is', async () => {
    const form = await PDFDocument.create();
    const page = form.addPage([300, 300]);
    const field = form.getForm().createTextField('name');
    field.setText('Amina');
    field.addToPage(page, {x: 20, y: 200});
    form.getForm().createTextField('empty').addToPage(page, {x: 20, y: 100});
    expect((await readMetadataID(await form.save())).hasStandardSignature).toBe(false);

    // The same form, also signed: the other fields must not hide the signature.
    const signature = form.context.register(form.context.obj({Type: 'Sig', Filter: 'Adobe.PPKLite', ByteRange: [0, 10, 20, 10], Contents: PDFHexString.of('00')}));
    form.getForm().acroForm.addField(form.context.register(form.context.obj({FT: 'Sig', T: PDFHexString.fromText('Signature1'), V: signature})));
    expect((await readMetadataID(await form.save())).hasStandardSignature).toBe(true);
});
