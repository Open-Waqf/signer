// what-you-see.spec.ts: the saved PDF shows what the screen showed, and nothing is lost or
// replaced without a word (audit Dec 2026, findings 2, 8, 9, 10, 14).
import fs from 'node:fs';
import {expect, test, type Page} from '@playwright/test';
import {PDFDocument} from 'pdf-lib';
import {signAndRead} from './support/audit';
import {tid} from './support/ui';

const pdfjsLib = () => import('pdfjs-dist/legacy/build/pdf.mjs');

async function blank(title?: string): Promise<Buffer> {
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]);
    if (title) doc.setTitle(title);
    return Buffer.from(await doc.save());
}
async function pick(page: Page, buffer: Buffer, name: string) {
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('btn-select-file').click();
    (await chooser).setFiles({name, mimeType: 'application/pdf', buffer});
}
async function open(page: Page, buffer: Buffer, name = 'doc.pdf') {
    await page.goto('/');
    await pick(page, buffer, name);
    await expect(page.getByTestId('btn-exit')).toBeVisible();
    await expect.poll(() => page.evaluate(() => (document.querySelector('pdf-workspace') as any).totalPages)).toBeGreaterThan(0);
    await expect(page.locator('.loader-overlay')).toHaveCount(0);
}
async function save(page: Page): Promise<Buffer> {
    const download = page.waitForEvent('download');
    await tid(page, 'btn-save').click();
    const chunks: Buffer[] = [];
    for await (const c of await (await download).createReadStream()) chunks.push(c as Buffer);
    return Buffer.concat(chunks);
}
/** The last picture on page 1, as fractions of the page. */
async function savedBox(pdf: Buffer) {
    const pdfjs = await pdfjsLib();
    const doc = await pdfjs.getDocument({data: new Uint8Array(pdf)}).promise;
    const p = await doc.getPage(1);
    const vp = p.getViewport({scale: 1});
    const ops = await p.getOperatorList();
    let box = {left: 0, top: 0, width: 0, height: 0};
    let m = [1, 0, 0, 1, 0, 0];
    const stack: number[][] = [];
    ops.fnArray.forEach((fn: number, i: number) => {
        if (fn === pdfjs.OPS.save) stack.push(m);
        else if (fn === pdfjs.OPS.restore) m = stack.pop()!;
        else if (fn === pdfjs.OPS.transform) {
            const a = ops.argsArray[i];
            m = [a[0] * m[0] + a[1] * m[2], a[0] * m[1] + a[1] * m[3], a[2] * m[0] + a[3] * m[2], a[2] * m[1] + a[3] * m[3], a[4] * m[0] + a[5] * m[2] + m[4], a[4] * m[1] + a[5] * m[3] + m[5]];
        } else if (fn === pdfjs.OPS.paintImageXObject) {
            box = {left: m[4] / vp.width, top: (vp.height - m[5] - m[3]) / vp.height, width: m[0] / vp.width, height: m[3] / vp.height};
        }
    });
    await doc.loadingTask.destroy();
    return box;
}
/** The text of the first item on screen, as fractions of the page. */
const shownBox = (page: Page) => page.locator('pdf-workspace').evaluate((el) => {
    const root = (el as HTMLElement).shadowRoot!;
    const text = root.querySelector('.text-content') as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(text);
    const ink = range.getBoundingClientRect();
    const box = text.getBoundingClientRect();
    const p = root.querySelector('#pdf-canvas')!.getBoundingClientRect();
    return {left: (ink.left - p.left) / p.width, top: (box.top - p.top) / p.height, width: ink.width / p.width, height: box.height / p.height};
});
function expectSame(shown: any, saved: any, what: string) {
    expect(saved.width / shown.width, `${what}: width`).toBeGreaterThan(0.96);
    expect(saved.width / shown.width, `${what}: width`).toBeLessThan(1.04);
    expect(saved.height / shown.height, `${what}: height`).toBeGreaterThan(0.94);
    expect(saved.height / shown.height, `${what}: height`).toBeLessThan(1.06);
    expect(Math.abs(saved.left - shown.left), `${what}: left edge`).toBeLessThan(0.006);
    expect(Math.abs(saved.top - shown.top), `${what}: top edge`).toBeLessThan(0.006);
}

test.describe('32. What you see is what is saved', () => {
    test('32.1 A date has the same size and place on screen and in the saved PDF @rtl', async ({page}) => {
        await open(page, await blank());
        await tid(page, 'btn-add-date').click();
        await page.getByTestId('select-date-format').selectOption('hijri');
        await page.waitForTimeout(300);
        const shown = await shownBox(page);
        const saved = await savedBox(await save(page));
        expectSame(shown, saved, 'default zoom');
        expect(saved.height * 842, '12 pt text in its 1.5 line').toBeCloseTo(18, 0);
    });

    test('32.2 The same after zooming in and making the text bigger', async ({page}) => {
        await open(page, await blank());
        await tid(page, 'btn-add-date').click();
        await page.getByTestId('btn-font-up').click();
        await page.getByTestId('btn-font-up').click();
        for (let i = 0; i < 2; i++) await tid(page, 'btn-zoom-in').click();
        await page.waitForTimeout(700);
        const shown = await shownBox(page);
        expectSame(shown, await savedBox(await save(page)), 'zoomed');
    });

    test('32.3 White text stays visible in the saved PDF; dark text still blends like ink', async ({page}) => {
        const saveWith = async (color: string) => {
            await open(page, await blank());
            await tid(page, 'btn-add-date').click();
            await page.locator('pdf-workspace').evaluate((el: any, c) => el.updateStyle(el.annotations[0].id, {color: c}), color);
            return (await save(page)).toString('latin1');
        };
        expect(await saveWith('#ffffff')).not.toMatch(/\/BM\s*\/Multiply/);
        expect(await saveWith('#000000')).toMatch(/\/BM\s*\/Multiply/);
    });

    test('32.4 The document keeps its own title', async ({page}) => {
        await open(page, await blank('Rental contract 2026'));
        await tid(page, 'btn-add-date').click();
        const doc = await PDFDocument.load(await save(page), {updateMetadata: false});
        expect(doc.getTitle()).toBe('Rental contract 2026');
    });
});

test.describe('33. Nothing is replaced or broken without a word @phone', () => {
    const pdfName = (page: Page) => page.evaluate(() => (document.querySelector('pdf-workspace') as any).pdfName);
    const arrive = (page: Page, buffer: Buffer, name: string) => page.evaluate(([b64, n]) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        void (document.querySelector('app-root') as any).handleFile(bytes, n);
    }, [buffer.toString('base64'), name]);

    test('33.1 A new file over unfinished work asks; "Keep working" keeps it @rtl', async ({page}) => {
        await open(page, await blank(), 'contract.pdf');
        await tid(page, 'btn-add-date').click();
        await arrive(page, await blank(), 'other.pdf');
        await expect(page.getByTestId('replace-modal')).toBeVisible();
        await expect(page.getByTestId('replace-modal')).toContainText('contract.pdf');
        await page.getByTestId('btn-replace-keep').click();
        await expect(page.getByTestId('replace-modal')).toHaveCount(0);
        expect(await pdfName(page)).toBe('contract.pdf');
        await expect(page.locator('pdf-workspace [data-testid^="annotation-"]')).toHaveCount(1);
    });

    test('33.2 "Open new file" opens it and deletes the old draft', async ({page}) => {
        await open(page, await blank(), 'contract.pdf');
        await tid(page, 'btn-add-date').click();
        await page.waitForTimeout(800);
        await arrive(page, await blank(), 'other.pdf');
        await page.getByTestId('btn-replace-open').click();
        await expect.poll(() => pdfName(page)).toBe('other.pdf');
        await page.waitForTimeout(300);
        await page.reload();
        await expect(page.getByTestId('btn-select-file')).toBeVisible();
        await page.waitForTimeout(300);
        expect(await page.getByTestId('draft-card').count()).toBe(0);
    });

    test('33.3 If the new file cannot be opened, the old work is still there', async ({page}) => {
        await open(page, await blank(), 'contract.pdf');
        await tid(page, 'btn-add-date').click();
        await arrive(page, fs.readFileSync('tests/fixtures/locked-owner.pdf'), 'locked.pdf');
        await page.getByTestId('btn-replace-open').click();
        await expect(page.getByTestId('draft-card')).toContainText('contract.pdf');
        await page.getByTestId('btn-draft-continue').click();
        await expect(page.locator('pdf-workspace [data-testid^="annotation-"]')).toHaveCount(1);
    });

    test('33.4 An unfinished document waiting on the home screen is asked about too', async ({page}) => {
        await open(page, await blank(), 'contract.pdf');
        await tid(page, 'btn-add-date').click();
        await page.waitForTimeout(800);
        page.once('dialog', (d) => d.accept());
        await page.reload();
        await expect(page.getByTestId('draft-card')).toBeVisible();
        await pick(page, await blank(), 'other.pdf');
        await expect(page.getByTestId('replace-modal')).toContainText('contract.pdf');
        await page.getByTestId('btn-replace-keep').click();
        await expect(page.getByTestId('draft-card')).toBeVisible();
    });

    test('33.5 No question when nothing would be lost', async ({page}) => {
        await open(page, await blank(), 'first.pdf');
        await arrive(page, await blank(), 'other.pdf');
        await expect.poll(() => pdfName(page)).toBe('other.pdf');
    });

    test('33.6 A file with a certificate signature shows a warning that fits and pushes the page down @rtl', async ({page}) => {
        await open(page, await blank());
        await tid(page, 'btn-add-date').click();
        await tid(page, 'btn-toggle-advanced').click();
        const chooser = page.waitForEvent('filechooser');
        await tid(page, 'btn-cert-sign').click();
        (await chooser).setFiles('tests/fixtures/test-cert.p12');
        await page.getByTestId('input-cert-password').fill('owq-test-1234');
        await page.getByTestId('btn-cert-confirm').click();
        await expect(page.getByTestId('cert-password-modal')).toBeHidden();
        const signed = await save(page);
        // The draft is deleted just after the file is handed over: a reload before that keeps it,
        // and the app then asks before it opens the next file.
        await expect(page.getByTestId('proof-modal')).toBeVisible();
        await page.locator('pdf-workspace').evaluate((el: any) => el.draftIdle());

        await open(page, signed, 'signed.pdf');
        const banner = page.getByTestId('certificate-warning');
        await expect(banner).toBeVisible();
        const fit = await banner.evaluate((el) => {
            const text = el.querySelector('span')!;
            const canvas = (el.getRootNode() as ShadowRoot).querySelector('#pdf-canvas')!.getBoundingClientRect();
            const b = el.getBoundingClientRect();
            return {cut: text.scrollWidth > text.clientWidth + 1 && getComputedStyle(text).display !== 'inline', inside: b.left >= 0 && b.right <= innerWidth, textInside: text.getBoundingClientRect().bottom <= b.bottom, above: b.bottom <= canvas.top};
        });
        expect(fit).toEqual({cut: false, inside: true, textInside: true, above: true});
        await page.getByTestId('btn-certificate-warning-close').click();
        await expect(banner).toBeHidden();
    });

    test('33.7 An old audit page takes no items: they would be lost at Finish', async ({page}) => {
        const {pdf} = await signAndRead(page);
        await open(page, pdf, 'signed.pdf');
        await page.locator('pdf-workspace').evaluate((el: any) => { el.currentPage = el.totalPages; });
        await tid(page, 'btn-add-date').click();
        await expect(page.locator('.toast.show')).toContainText('audit page is replaced');
        expect(await page.evaluate(() => (document.querySelector('pdf-workspace') as any).annotations.length)).toBe(0);
        await page.locator('pdf-workspace').evaluate((el: any) => { el.currentPage = 1; });
        await tid(page, 'btn-add-date').click();
        expect(await page.evaluate(() => (document.querySelector('pdf-workspace') as any).annotations.length)).toBe(1);
    });

    test('33.8 The audit page says what it is worth, and lists every signer', async ({page}) => {
        test.setTimeout(45000);
        let last = await signAndRead(page);
        expect(last.text).toContain('SIGNER HISTORY');
        expect(last.text).toContain('information, not proof');
        expect(last.text).not.toMatch(/CRYPTOGRAPHIC|Verifier|Valid only/);
        for (let i = 2; i <= 9; i++) last = await signAndRead(page, last.pdf);
        const pdfjs = await pdfjsLib();
        const doc = await pdfjs.getDocument({data: new Uint8Array(last.pdf)}).promise;
        let text = '';
        for (let n = 2; n <= doc.numPages; n++) text += (await (await doc.getPage(n)).getTextContent()).items.map((i: any) => i.str).join(' ');
        expect(doc.numPages, 'the sample page and two audit pages, old ones removed').toBe(3);
        for (let i = 1; i <= 9; i++) expect(text).toContain(`SIGNATURE INDEX: ${i}`);
        await doc.loadingTask.destroy();
    });
});
