// file-name.spec.ts: names of PDFs that arrive from other apps.
import {expect, test} from '@playwright/test';
import {parseIncomingUrl, safePdfName} from '../src/domain/file-name';

test('31.1 Real Android addresses give a readable, safe name', () => {
    const cases: Array<[string, string]> = [
        // With the name MainActivity asked from Android.
        ['content://com.whatsapp.provider.media/item/4f2c#owq-name=Contrat%20de%20bail.pdf', 'Contrat de bail.pdf'],
        ['content://com.whatsapp.provider.media/item/4f2c#owq-name=%D8%B9%D9%82%D8%AF.pdf', 'عقد.pdf'],
        ['content://x/1#owq-name=Invoice%2012%2F2026%3A%20final', '2026_ final.pdf'],
        // Without it: only the address.
        ['content://com.whatsapp.provider.media/item/4f2c', 'Shared_Document.pdf'],
        ['content://com.android.externalstorage.documents/document/primary%3ADownload%2Fcontract.pdf', 'contract.pdf'],
        ['content://com.android.externalstorage.documents/document/primary%3Acontract.pdf', 'contract.pdf'],
        ['content://com.google.android.apps.nbu.files.provider/1/file%3A%2F%2F%2Fstorage%2Femulated%2F0%2FDownload%2Fcontract.pdf', 'contract.pdf'],
        ['file:///storage/emulated/0/Download/100%25.pdf', '100%.pdf'],
    ];
    for (const [address, name] of cases) {
        const parsed = parseIncomingUrl(address);
        expect(parsed.name, address).toBe(name);
        expect(parsed.url, 'the address to read has no name mark').not.toContain('#owq-name');
    }
});

test('31.2 A name can never leave its folder, be empty, or be endless', () => {
    expect(safePdfName('../../etc/passwd')).toBe('passwd.pdf');
    expect(safePdfName('a\\b\\c.PDF')).toBe('c.pdf');
    expect(safePdfName('')).toBe('Shared_Document.pdf');
    expect(safePdfName('...')).toBe('Shared_Document.pdf');
    expect(safePdfName('???')).toBe('Shared_Document.pdf');
    expect(safePdfName('x'.repeat(500)).length).toBeLessThanOrEqual(124);
});
