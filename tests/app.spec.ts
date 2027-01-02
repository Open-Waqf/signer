import {devices, expect, test} from '@playwright/test';
import {generateTestPDF} from './utils';
import {tid, applyToAllPages, openVerifyDetails} from './support/ui';
import {PDFDocument} from 'pdf-lib';
import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// 🌍 SHARED STATE
// ---------------------------------------------------------------------------
let aliceSignedBuffer: Buffer | null = null;
let signerABuffer: Buffer | null = null;
let signerBBuffer: Buffer | null = null;
let signerCSingleAuditBuffer: Buffer | null = null;
const TINY_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAukB9oN2VN8AAAAASUVORK5CYII=',
    'base64'
);

async function readPdfSignatures(buffer: Buffer): Promise<any[]> {
    const pdf = await PDFDocument.load(buffer, {updateMetadata: false});
    const subject = pdf.getSubject() || '';
    if (!subject.startsWith('OWQ_CHAIN:')) return [];
    const parsed = JSON.parse(subject.slice('OWQ_CHAIN:'.length));
    return Array.isArray(parsed?.signatures) ? parsed.signatures : [];
}

test.describe.serial('🛡️ Open Waqf Signer: robust UX & Navigation Audit', () => {

    test('1. Navigation: Landing Page & Mode Toggles', async ({page}) => {
        await page.goto('/');

        const signModeBtn = page.getByTestId('btn-sign-mode');
        const verifyModeBtn = page.getByTestId('btn-verify-mode');

        await expect(signModeBtn).toBeVisible();
        await expect(verifyModeBtn).toBeVisible();

        await verifyModeBtn.click();
        await expect(verifyModeBtn).toHaveClass(/active/);

        await signModeBtn.click();
        await expect(signModeBtn).toHaveClass(/active/);
    });

    test('2. Navigation: Privacy Dialog & Language Switching', async ({page}) => {
        await page.goto('/');

        // Open Privacy
        await page.getByTestId('link-privacy').click();
        await expect(page.getByRole('dialog', {name: /privacy/i})).toBeVisible();
        await page.getByTestId('btn-close-privacy').click();
        await expect(page.getByRole('dialog', {name: /privacy/i})).not.toBeVisible();

        // Language toggle persistence check (UI side)
        const langSelect = page.getByTestId('select-lang-home');
        await langSelect.selectOption('ar');
        await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

        await page.reload();
        await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

        // Reset to en for subsequent tests
        await page.getByTestId('select-lang-home').selectOption('en');
        await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
    });

    test('2.2 PWA update banner reload triggers service worker activation callback', async ({page}) => {
        await page.goto('/');
        await page.evaluate(() => {
            const app = document.querySelector('app-root') as any;
            (window as any).__updateReloadArg = null;
            app.updateSW = (reload: boolean) => {
                (window as any).__updateReloadArg = reload;
            };
            app.updateAvailable = true;
            app.requestUpdate();
        });

        await expect(page.getByTestId('btn-update-reload')).toBeVisible();
        await page.getByTestId('btn-update-reload').click();
        await expect.poll(async () => page.evaluate(() => (window as any).__updateReloadArg)).toBe(true);
    });

    test('2.3 Modal host uses native dialog element', async ({page}) => {
        await page.goto('/');
        await page.getByTestId('link-privacy').click();
        const hasDialog = await page.locator('owq-modal[open]').first().evaluate((el) => {
            const root = (el as HTMLElement).shadowRoot;
            return !!root?.querySelector('dialog[open]');
        });
        expect(hasDialog).toBe(true);
    });

    test('2.5 RTL: Modal direction follows selected language', async ({page}) => {
        await page.goto('/');

        await page.getByTestId('select-lang-home').selectOption('ar');
        await page.getByTestId('link-privacy').click();
        const rtlModal = await page.locator('owq-modal[open]').first().evaluate((el) => {
            const root = (el as HTMLElement).shadowRoot;
            const card = root?.querySelector('.modal-card') as HTMLElement | null;
            const shell = root?.querySelector('.modal-shell') as HTMLElement | null;
            return {
                overlayDir: shell?.getAttribute('dir') || '',
                cardDir: card?.getAttribute('dir') || '',
                cardDirection: card ? getComputedStyle(card).direction : '',
            };
        });
        expect(rtlModal.overlayDir).toBe('rtl');
        expect(rtlModal.cardDir).toBe('rtl');
        expect(rtlModal.cardDirection).toBe('rtl');
        await page.getByTestId('btn-close-privacy').click();

        await page.getByTestId('select-lang-home').selectOption('en');
        await page.getByTestId('link-privacy').click();
        const ltrModal = await page.locator('owq-modal[open]').first().evaluate((el) => {
            const root = (el as HTMLElement).shadowRoot;
            const card = root?.querySelector('.modal-card') as HTMLElement | null;
            const shell = root?.querySelector('.modal-shell') as HTMLElement | null;
            return {
                overlayDir: shell?.getAttribute('dir') || '',
                cardDir: card?.getAttribute('dir') || '',
                cardDirection: card ? getComputedStyle(card).direction : '',
            };
        });
        expect(ltrModal.overlayDir).toBe('ltr');
        expect(ltrModal.cardDir).toBe('ltr');
        expect(ltrModal.cardDirection).toBe('ltr');
    });

    test('2.6 RTL: Workspace exit confirm modal uses RTL direction', async ({page}) => {
        await page.goto('/');
        await page.getByTestId('select-lang-home').selectOption('ar');
        await page.getByTestId('btn-sample').click();
        await expect(page.getByTestId('btn-exit')).toBeVisible();
        await tid(page, 'btn-add-date').click();
        await page.getByTestId('btn-exit').click();

        const modalDir = await page.locator('owq-modal[open][data-testid=\"exit-confirm-modal\"]').evaluate((el) => {
            const root = (el as HTMLElement).shadowRoot;
            const card = root?.querySelector('.modal-card') as HTMLElement | null;
            const shell = root?.querySelector('.modal-shell') as HTMLElement | null;
            return {
                overlayDir: shell?.getAttribute('dir') || '',
                cardDir: card?.getAttribute('dir') || '',
                cardDirection: card ? getComputedStyle(card).direction : '',
            };
        });
        expect(modalDir.overlayDir).toBe('rtl');
        expect(modalDir.cardDir).toBe('rtl');
        expect(modalDir.cardDirection).toBe('rtl');
    });

    test('3. Diagnostics: Secret Tap Logic', async ({page}) => {
        await page.goto('/');
        const logo = page.getByTestId('logo-img');

        // 5 taps to open diagnostics
        for (let i = 0; i < 5; i++) {
            await logo.click();
        }

        await expect.poll(async () => {
            return page.getByTestId('diagnostics-modal').evaluate((el) => {
                const root = (el as HTMLElement).shadowRoot;
                const dialog = root?.querySelector('dialog');
                return !!dialog?.hasAttribute('open');
            });
        }).toBe(true);
        await page.getByTestId('btn-close-diagnostics').click();
        await expect(page.getByTestId('diagnostics-modal')).not.toBeVisible();
    });

    test('3.2 Sample flow repeatedly opens workspace', async ({page}) => {
        await page.goto('/');
        for (let i = 0; i < 3; i++) {
            await page.getByTestId('btn-sample').click();
            await expect(page.getByTestId('btn-exit')).toBeVisible();
            await page.getByTestId('btn-exit').click();
            await expect(page.getByTestId('btn-select-file')).toBeVisible();
        }
    });

    test('3.5 Arabic: Sample and PDF open still work', async ({page}) => {
        const pdfBuffer = await generateTestPDF();
        await page.goto('/');
        const homeCard = page.locator('.drop-card');
        await expect(homeCard).toBeVisible();
        const widthEn = await homeCard.evaluate((el) => Math.round(el.getBoundingClientRect().width));

        await page.getByTestId('select-lang-home').selectOption('fr');
        const widthFr = await homeCard.evaluate((el) => Math.round(el.getBoundingClientRect().width));
        expect(Math.abs(widthFr - widthEn)).toBeLessThanOrEqual(2);

        await page.getByTestId('select-lang-home').selectOption('ar');
        await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
        const widthAr = await homeCard.evaluate((el) => Math.round(el.getBoundingClientRect().width));
        expect(Math.abs(widthAr - widthEn)).toBeLessThanOrEqual(2);

        await page.getByTestId('btn-sample').click();
        await expect(page.getByTestId('btn-exit')).toBeVisible();
        const exitArrowRtlClass = await page.getByTestId('btn-exit').locator('svg').first()
            .evaluate((el) => el.getAttribute('class') || '');
        expect(String(exitArrowRtlClass)).toContain('exit-icon-rtl');
        const canvasDirectionRtl = await page.locator('pdf-workspace').evaluate((el) => {
            const root = (el as HTMLElement).shadowRoot;
            const canvas = root?.querySelector('#pdf-canvas') as HTMLCanvasElement | null;
            return canvas ? getComputedStyle(canvas).direction : '';
        });
        expect(canvasDirectionRtl).toBe('ltr');
        await tid(page, 'btn-add-date').click();
        const downloadPromise = page.waitForEvent('download');
        await tid(page, 'btn-save').click();
        await downloadPromise;
        await page.getByTestId('btn-saved-done').click(); // Done goes home
        await expect(page.getByTestId('btn-select-file')).toBeVisible();

        const fileChooserPromise = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        const fileChooser = await fileChooserPromise;
        await fileChooser.setFiles({
            name: 'arabic_test.pdf',
            mimeType: 'application/pdf',
            buffer: pdfBuffer,
        });

        await expect(page.getByTestId('btn-exit')).toBeVisible();
        await page.getByTestId('btn-exit').click();
        await page.getByTestId('select-lang-home').selectOption('en');
        await page.getByTestId('btn-sample').click();
        const exitArrowLtrClass = await page.getByTestId('btn-exit').locator('svg').first()
            .evaluate((el) => el.getAttribute('class') || '');
        expect(String(exitArrowLtrClass)).not.toContain('exit-icon-rtl');
    });

    test('4. Workflow: Share Target handoff opens PDF on app start', async ({page}) => {
        const pdfBuffer = await generateTestPDF();
        const pdfBase64 = pdfBuffer.toString('base64');

        await page.goto('/');
        await page.evaluate(async ({base64}) => {
            const binary = atob(base64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

            const cache = await caches.open('owq-share-target');
            await cache.put(
                '/__owq_shared_pdf__',
                new Response(bytes, {
                    headers: {
                        'content-type': 'application/pdf',
                        'x-owq-file-name': encodeURIComponent('shared_test.pdf')
                    }
                })
            );
        }, {base64: pdfBase64});

        await page.reload();
        await expect(page.getByTestId('btn-exit')).toBeVisible({timeout: 15000});
    });

    test('4.5 Workflow: Certificate signing with .p12 works and wrong password is handled', async ({page}) => {
        const certPath = path.join(process.cwd(), 'tests/fixtures/test-cert.p12');
        const certBuffer = fs.readFileSync(certPath);

        await page.goto('/');
        await page.getByTestId('btn-sample').click();
        await expect(page.getByTestId('btn-exit')).toBeVisible();
        await tid(page, 'btn-add-date').click();
        await tid(page, 'btn-toggle-advanced').click();

        const certChooserPromise = page.waitForEvent('filechooser');
        await tid(page, 'btn-cert-sign').click();
        const certChooser = await certChooserPromise;
        await certChooser.setFiles({
            name: 'test-cert.p12',
            mimeType: 'application/x-pkcs12',
            buffer: certBuffer,
        });

        const certModal = page.getByTestId('cert-password-modal');
        await expect(certModal).toBeVisible();

        await page.getByTestId('input-cert-password').fill('wrong-password');
        await page.getByTestId('btn-cert-confirm').click();
        await expect(certModal).toBeVisible();
        await expect(page.locator('.toast')).toContainText(/Invalid certificate or password/i);

        await page.getByTestId('input-cert-password').fill('owq-test-1234');
        await page.getByTestId('btn-cert-confirm').click();
        await expect(certModal).not.toBeVisible();

        const downloadPromise = page.waitForEvent('download');
        await tid(page, 'btn-save').click();
        const download = await downloadPromise;
        expect(download.suggestedFilename()).toMatch(/_signed_\d{4}-\d{2}-\d{2}_\d{4}\.pdf$/);

        const stream = await download.createReadStream();
        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        const signedBuffer = Buffer.concat(chunks);
        const signedRaw = signedBuffer.toString('latin1');
        expect(signedRaw).toContain('/ByteRange');
    });

    test('4.6 Verify mode: Detect CMS signature banner and verify generated hash for p12-signed file', async ({page}) => {
        const certPath = path.join(process.cwd(), 'tests/fixtures/test-cert.p12');
        const certBuffer = fs.readFileSync(certPath);

        await page.goto('/');
        await page.getByTestId('btn-sample').click();
        await expect(page.getByTestId('btn-exit')).toBeVisible();
        await tid(page, 'btn-add-date').click();
        await tid(page, 'btn-toggle-advanced').click();

        const certChooserPromise = page.waitForEvent('filechooser');
        await tid(page, 'btn-cert-sign').click();
        const certChooser = await certChooserPromise;
        await certChooser.setFiles({
            name: 'test-cert.p12',
            mimeType: 'application/x-pkcs12',
            buffer: certBuffer,
        });
        await page.getByTestId('input-cert-password').fill('owq-test-1234');
        await page.getByTestId('btn-cert-confirm').click();
        await expect(page.getByTestId('cert-password-modal')).not.toBeVisible();

        const downloadPromise = page.waitForEvent('download');
        await tid(page, 'btn-save').click();
        const download = await downloadPromise;
        await page.getByTestId('btn-saved-details').click();
        const generatedHash = (await page.getByTestId('saved-doc-hash').innerText()).trim();

        const stream = await download.createReadStream();
        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        const signedBuffer = Buffer.concat(chunks);

        await page.getByTestId('btn-saved-done').click(); // Done goes home
        await page.getByTestId('btn-verify-mode').click();

        const fileChooserPromise = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        const fileChooser = await fileChooserPromise;
        await fileChooser.setFiles({
            name: 'p12_signed.pdf',
            mimeType: 'application/pdf',
            buffer: signedBuffer,
        });

        await expect(page.getByTestId('cms-signature-banner')).toBeVisible();
        await openVerifyDetails(page);
        await expect(page.getByTestId('verify-success-title')).toBeVisible();

        await page.getByTestId('input-verify-hash').fill(generatedHash);
        await page.getByTestId('btn-check-hash').click();
        await expect(page.getByTestId('verify-answer')).toHaveAttribute('data-answer', 'intact');
        // One answer on the screen, not a second message that says the same.
        await expect(page.locator('.toast.show')).toHaveCount(0);

        const chainSuccess = page.getByTestId('chain-success');
        const chainFail = page.getByTestId('chain-fail');
        expect((await chainSuccess.count()) + (await chainFail.count())).toBeGreaterThan(0);
    });

    test('4.7 Share fallback: web share failure still downloads on first click', async ({page}) => {
        await page.addInitScript(() => {
            const navAny = navigator as any;
            (window as any).__owqShareCalled = 0;
            const failingShare = async () => {
                (window as any).__owqShareCalled += 1;
                throw new Error('Simulated share failure');
            };
            const canShare = () => true;

            try {
                Object.defineProperty(navAny, 'share', {value: failingShare, configurable: true});
                Object.defineProperty(navAny, 'canShare', {value: canShare, configurable: true});
            } catch {
                // ignore and try prototype fallback
            }

            try {
                const proto = Object.getPrototypeOf(navAny);
                Object.defineProperty(proto, 'share', {value: failingShare, configurable: true});
                Object.defineProperty(proto, 'canShare', {value: canShare, configurable: true});
            } catch {
                // ignore
            }
        });

        await page.goto('/');
        await page.getByTestId('btn-sample').click();
        await expect(page.getByTestId('btn-exit')).toBeVisible();
        await tid(page, 'btn-add-date').click();

        // Finish saves (first download) and opens the Saved sheet with Share.
        const savedDownload = page.waitForEvent('download');
        await tid(page, 'btn-save').click();
        await savedDownload;

        // Share fails, so the file is still handed to the user as a download.
        const downloadPromise = page.waitForEvent('download');
        await page.getByTestId('btn-share-saved').click();
        const download = await downloadPromise;
        expect(await page.evaluate(() => (window as any).__owqShareCalled)).toBe(1);
        expect(download.suggestedFilename()).toMatch(/_signed_\d{4}-\d{2}-\d{2}_\d{4}\.pdf$/);
    });

    test('4. Workflow: Full Signing Loop with Annotation controls @rtl', async ({page}, testInfo) => {
        const pdfBuffer = await generateTestPDF();
        await page.goto('/');

        const fileChooserPromise = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        const fileChooser = await fileChooserPromise;
        await fileChooser.setFiles({
            name: 'test_doc.pdf',
            mimeType: 'application/pdf',
            buffer: pdfBuffer,
        });

        const workspace = page.locator('pdf-workspace');
        await expect(workspace).toBeVisible();

        // Basic mode by default: advanced tools hidden until expanded
        await expect(tid(page, 'btn-add-text')).toHaveCount(0);
        await tid(page, 'btn-toggle-advanced').click();
        await expect(tid(page, 'btn-add-text')).toBeVisible();

        // Add Date
        await tid(page, 'btn-add-date').click();
        const annotation = page.locator('[data-testid^="annotation-"]').first();
        await expect(annotation).toBeVisible();

        // Test Menu Clickability (The fix verification)
        await annotation.click();
        const stylePopup = page.getByTestId('style-popup');
        await expect(stylePopup).toBeVisible();

        // Action within menu
        await page.getByTestId('btn-font-up').click();
        await applyToAllPages(page);

        // Signature Modal
        await tid(page, 'btn-add-sig').click();
        const sigPad = page.getByTestId('signature-pad');
        await expect(sigPad).toBeVisible();

        const box = await sigPad.boundingBox();
        if (box) {
            await page.mouse.move(box.x + 20, box.y + 20);
            await page.mouse.down();
            await page.mouse.move(box.x + 100, box.y + 100);
            await page.mouse.up();
        }

        await page.getByTestId('btn-save-sig').click();

        // Save
        const downloadPromise = page.waitForEvent('download');
        await tid(page, 'btn-save').click();
        const download = await downloadPromise;
        const stream = await download.createReadStream();
        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        aliceSignedBuffer = Buffer.concat(chunks);

        // Proof modal
        await expect(page.getByTestId('proof-modal')).toBeVisible();
        await page.getByTestId('btn-saved-details').click();
        const savedId = await page.getByTestId('saved-doc-id').innerText();
        expect(savedId.length).toBeGreaterThan(5);
        await page.getByTestId('btn-saved-done').click();

        // Done goes back home (N4).
        await expect(page.getByTestId('btn-select-file')).toBeVisible();
    });

    test('5. Robustness: Exit Confirmation (Dirty State) @rtl', async ({page}) => {
        await page.goto('/');
        await page.getByTestId('btn-sample').click();

        // Exit without changes - no modal
        await page.getByTestId('btn-exit').click();
        await expect(page.getByTestId('btn-select-file')).toBeVisible();

        // Re-enter and make changes
        await page.getByTestId('btn-sample').click();
        await tid(page, 'btn-add-date').click();

        // Exit with changes - should show confirmation
        await page.getByTestId('btn-exit').click();
        await expect(page.getByTestId('exit-confirm-modal')).toBeVisible();

        // Cancel exit
        await page.getByTestId('btn-cancel-exit').click();
        await expect(page.getByTestId('exit-confirm-modal')).not.toBeVisible();
        await expect(page.locator('pdf-workspace')).toBeVisible();

        // Confirm exit
        await page.getByTestId('btn-exit').click();
        await page.getByTestId('btn-confirm-exit').click();
        await expect(page.getByTestId('btn-select-file')).toBeVisible();
    });

    test('6. Strong Navigation: Multi-page & History', async ({page}) => {
        await page.goto('/');
        await page.getByTestId('btn-sample').click();

        const pageIndicator = page.getByTestId('page-indicator');
        // The sample has one page: no "1 of 1" counter (O3). Multi-page is test 15.3.
        await expect(page.getByTestId('btn-exit')).toBeVisible();
        await expect(pageIndicator).toHaveCount(0);

        // Toggle Thumbnails
        const toggleBtn = page.getByTestId('btn-toggle-thumbs');
        const isActive = await toggleBtn.evaluate((el) => el.classList.contains('active'));
        if (!isActive) {
            await toggleBtn.click();
        }
        const thumbPanel = page.locator('.thumb-panel');
        await expect(thumbPanel).toBeVisible();

        const thumb2 = page.getByTestId('thumb-page-2');
        if (await thumb2.count() > 0) {
            await thumb2.click();
            await expect(pageIndicator).toHaveText(/2\s*(?:\/|of)\s*\d+/);
        }

        // Clicking selected thumbnail toggle collapses panel
        await toggleBtn.click();
        await expect(toggleBtn).not.toHaveClass(/active/);
        await expect(thumbPanel).toHaveCount(0);

        // Clicking again re-opens and re-selects
        await toggleBtn.click();
        await expect(toggleBtn).toHaveClass(/active/);
        await expect(thumbPanel).toBeVisible();

        // Undo/Redo Test
        await tid(page, 'btn-add-date').click();
        await expect(page.locator('[data-testid^="annotation-"]')).toHaveCount(1);

        await page.getByTestId('btn-undo').click();
        await expect(page.locator('[data-testid^="annotation-"]')).toHaveCount(0);

        await page.getByTestId('btn-redo').click();
        await expect(page.locator('[data-testid^="annotation-"]')).toHaveCount(1);
    });

    test('6.1 Signature presets persist across reload via IndexedDB @rtl', async ({page}) => {
        await page.goto('/');
        await page.getByTestId('btn-sample').click();
        await tid(page, 'btn-add-sig').click();
        const sigPad = page.getByTestId('signature-pad');
        await expect(sigPad).toBeVisible();

        const box = await sigPad.boundingBox();
        if (!box) throw new Error('Missing signature pad bounds');
        await page.mouse.move(box.x + 18, box.y + 18);
        await page.mouse.down();
        await page.mouse.move(box.x + 90, box.y + 90);
        await page.mouse.up();

        await page.getByTestId('btn-save-preset').click();
        await page.getByTestId('input-preset-name').fill('E2E IndexedDB Preset');
        await page.getByTestId('btn-confirm-preset').click();
        await expect(page.locator('.preset-item[title=\"E2E IndexedDB Preset\"]')).toHaveCount(1);
        await page.evaluate(() => {
            document.querySelector('signature-modal')?.remove();
        });

        await page.reload();
        await page.getByTestId('btn-sample').click();
        await tid(page, 'btn-add-sig').click();
        await expect(page.locator('.preset-item[title=\"E2E IndexedDB Preset\"]')).toHaveCount(1);
    });

    test('6.1.1 Signature pad does not draw a dot on pointer down without movement', async ({page}) => {
        await page.goto('/');
        await page.getByTestId('btn-sample').click();
        await tid(page, 'btn-add-sig').click();
        const sigPad = page.getByTestId('signature-pad');
        await expect(sigPad).toBeVisible();

        const box = await sigPad.boundingBox();
        if (!box) throw new Error('Missing signature pad bounds');

        await page.mouse.move(box.x + 48, box.y + 48);
        await page.mouse.down();
        await page.mouse.up();

        await expect(page.getByTestId('btn-save-preset')).toBeDisabled();

        const blankAlphaPixels = await sigPad.evaluate((canvas) => {
            const ctx = (canvas as HTMLCanvasElement).getContext('2d');
            if (!ctx) return -1;
            const {data} = ctx.getImageData(0, 0, canvas.width, canvas.height);
            let inkPixels = 0;
            for (let i = 3; i < data.length; i += 4) {
                if (data[i] > 8) inkPixels++;
            }
            return inkPixels;
        });
        expect(blankAlphaPixels).toBe(0);

        await page.mouse.move(box.x + 48, box.y + 48);
        await page.mouse.down();
        await page.mouse.move(box.x + 132, box.y + 92);
        await page.mouse.up();

        await expect(page.getByTestId('btn-save-preset')).toBeVisible();
        await expect(page.getByTestId('btn-save-preset')).toBeEnabled();
        const drawnAlphaPixels = await sigPad.evaluate((canvas) => {
            const ctx = (canvas as HTMLCanvasElement).getContext('2d');
            if (!ctx) return -1;
            const {data} = ctx.getImageData(0, 0, canvas.width, canvas.height);
            let inkPixels = 0;
            for (let i = 3; i < data.length; i += 4) {
                if (data[i] > 8) inkPixels++;
            }
            return inkPixels;
        });
        expect(drawnAlphaPixels).toBeGreaterThan(0);
    });

    test('6.1.2 Drawn signature width scales down for compact strokes', async ({page}) => {
        await page.goto('/');
        await page.getByTestId('btn-sample').click();
        await tid(page, 'btn-add-sig').click();
        const sigPad = page.getByTestId('signature-pad');
        await expect(sigPad).toBeVisible();

        const box = await sigPad.boundingBox();
        if (!box) throw new Error('Missing signature pad bounds');

        await page.mouse.move(box.x + 44, box.y + 72);
        await page.mouse.down();
        await page.mouse.move(box.x + 78, box.y + 80);
        await page.mouse.up();
        await page.getByTestId('btn-save-sig').click();

        await expect.poll(async () => {
            return page.locator('pdf-workspace').evaluate((el) => {
                const ws = el as any;
                return ws.annotations[0]?.widthPct ?? null;
            });
        }).not.toBeNull();
        const widthPct = await page.locator('pdf-workspace').evaluate((el) => {
            const ws = el as any;
            return ws.annotations[0]?.widthPct ?? null;
        });
        expect(widthPct).toBeLessThan(0.25);
    });

    test('6.1.3 Drawn initials width scales down for compact strokes', async ({page}) => {
        await page.goto('/');
        await page.getByTestId('btn-sample').click();
        if (await tid(page, 'btn-add-initials').count() === 0) {
            await tid(page, 'btn-toggle-advanced').click();
        }
        await tid(page, 'btn-add-initials').click();
        const sigPad = page.getByTestId('signature-pad');
        await expect(sigPad).toBeVisible();

        const box = await sigPad.boundingBox();
        if (!box) throw new Error('Missing initials pad bounds');

        await page.mouse.move(box.x + 44, box.y + 68);
        await page.mouse.down();
        await page.mouse.move(box.x + 70, box.y + 72);
        await page.mouse.up();
        await page.getByTestId('btn-save-sig').click();

        await expect.poll(async () => {
            return page.locator('pdf-workspace').evaluate((el) => {
                const ws = el as any;
                return ws.annotations[0]?.widthPct ?? null;
            });
        }).not.toBeNull();
        const widthPct = await page.locator('pdf-workspace').evaluate((el) => {
            const ws = el as any;
            return ws.annotations[0]?.widthPct ?? null;
        });
        expect(widthPct).toBeLessThan(0.15);
    });

    test('6.1.4 Reopened initials preview keeps compact scale', async ({page}) => {
        await page.goto('/');
        await page.getByTestId('btn-sample').click();
        if (await tid(page, 'btn-add-initials').count() === 0) {
            await tid(page, 'btn-toggle-advanced').click();
        }
        await tid(page, 'btn-add-initials').click();
        const sigPad = page.getByTestId('signature-pad');
        await expect(sigPad).toBeVisible();

        const box = await sigPad.boundingBox();
        if (!box) throw new Error('Missing initials pad bounds');

        await page.mouse.move(box.x + 44, box.y + 68);
        await page.mouse.down();
        await page.mouse.move(box.x + 70, box.y + 72);
        await page.mouse.up();
        await page.getByTestId('btn-save-sig').click();

        await tid(page, 'btn-add-initials').click();
        const reopenedPad = page.getByTestId('signature-pad');
        await expect(reopenedPad).toBeVisible();

        const previewRatio = await reopenedPad.evaluate((canvas) => {
            const ctx = (canvas as HTMLCanvasElement).getContext('2d');
            if (!ctx) return 1;
            const {data} = ctx.getImageData(0, 0, canvas.width, canvas.height);
            let minX = canvas.width;
            let maxX = -1;
            for (let y = 0; y < canvas.height; y++) {
                for (let x = 0; x < canvas.width; x++) {
                    const alpha = data[(y * canvas.width + x) * 4 + 3];
                    if (alpha > 8) {
                        if (x < minX) minX = x;
                        if (x > maxX) maxX = x;
                    }
                }
            }
            if (maxX < minX) return 0;
            return (maxX - minX + 1) / canvas.width;
        });

        expect(previewRatio).toBeLessThan(0.5);
    });

    test('6.1.5 Reused signature keeps compact placement after reopening modal', async ({page}) => {
        await page.goto('/');
        await page.getByTestId('btn-sample').click();
        await tid(page, 'btn-add-sig').click();
        const sigPad = page.getByTestId('signature-pad');
        await expect(sigPad).toBeVisible();

        const box = await sigPad.boundingBox();
        if (!box) throw new Error('Missing signature pad bounds');

        await page.mouse.move(box.x + 44, box.y + 72);
        await page.mouse.down();
        await page.mouse.move(box.x + 78, box.y + 80);
        await page.mouse.up();
        await page.getByTestId('btn-save-sig').click();

        await expect.poll(async () => {
            return page.locator('pdf-workspace').evaluate((el) => {
                const ws = el as any;
                return ws.annotations.length;
            });
        }).toBe(1);

        await tid(page, 'btn-add-sig').click();
        await expect(page.getByTestId('signature-pad')).toBeVisible();
        await page.getByTestId('btn-save-sig').click();

        await expect.poll(async () => {
            return page.locator('pdf-workspace').evaluate((el) => {
                const ws = el as any;
                return ws.annotations.length;
            });
        }).toBe(2);

        const widthPct = await page.locator('pdf-workspace').evaluate((el) => {
            const ws = el as any;
            return ws.annotations[1]?.widthPct ?? null;
        });
        expect(widthPct).not.toBeNull();
        expect(widthPct).toBeLessThan(0.25);
    });

    test('6.2 Stamp presets persist across reload via IndexedDB @rtl', async ({page}) => {
        await page.goto('/');
        await page.getByTestId('btn-sample').click();
        await expect(page.locator('pdf-workspace')).toBeVisible();

        // The stamp is a basic tool: no "More tools" needed.
        await expect(tid(page, 'btn-add-stamp')).toBeVisible();
        await expect(tid(page, 'btn-add-initials')).toHaveCount(0);

        await tid(page, 'btn-add-stamp').click();
        await expect(page.getByTestId('stamp-library-modal')).toBeVisible();
        await page.getByTestId('btn-close-stamp-library').click();
        await expect(page.getByTestId('stamp-library-modal')).not.toBeVisible();

        await tid(page, 'btn-add-stamp').click();
        await expect(page.getByTestId('stamp-library-modal')).toBeVisible();

        const chooser = page.waitForEvent('filechooser');
        await page.getByTestId('btn-stamp-upload').click();
        (await chooser).setFiles({
            name: 'tiny-stamp.png',
            mimeType: 'image/png',
            buffer: TINY_PNG,
        });

        await expect(page.getByTestId('stamp-library-modal')).not.toBeVisible();
        await expect(page.locator('[data-testid^="annotation-"]')).toHaveCount(1);

        await tid(page, 'btn-add-stamp').click();
        await expect(page.locator('[data-testid^="stamp-preset-"]')).toHaveCount(1);
        await page.getByTestId('btn-close-stamp-library').click();

        await page.reload();
        await page.getByTestId('btn-sample').click();
        await expect(page.locator('pdf-workspace')).toBeVisible();
        await tid(page, 'btn-add-stamp').click();
        await expect(page.locator('[data-testid^="stamp-preset-"]')).toHaveCount(1);
    });

    test('6.3 Thumbnails lazy-load with blob URLs and deep pages render on demand', async ({page}, testInfo) => {
        const bigPdf = await PDFDocument.create();
        for (let i = 0; i < 120; i++) {
            bigPdf.addPage([595, 842]);
        }
        const bigPdfBytes = Buffer.from(await bigPdf.save());

        await page.goto('/');
        const chooser = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        (await chooser).setFiles({
            name: 'big-120-pages.pdf',
            mimeType: 'application/pdf',
            buffer: bigPdfBytes,
        });

        const ws = page.locator('pdf-workspace');
        await expect(ws).toBeVisible();
        const toggleBtn = page.getByTestId('btn-toggle-thumbs');
        const isActive = await toggleBtn.evaluate((el) => el.classList.contains('active'));
        if (!isActive) await toggleBtn.click();
        await expect(page.locator('.thumb-panel')).toBeVisible();

        await expect.poll(async () => {
            const src = await page.getByTestId('thumb-page-1').locator('img').first().getAttribute('src');
            return src || '';
        }).toMatch(/^blob:/);

        await expect(page.getByTestId('thumb-page-120').locator('img')).toHaveCount(0);

        await ws.evaluate((el) => {
            const panel = (el.shadowRoot?.querySelector('.thumb-panel') as HTMLElement | null);
            if (panel) panel.scrollTop = panel.scrollHeight;
        });

        await expect.poll(async () => page.getByTestId('thumb-page-120').locator('img').count()).toBe(1);
        await expect.poll(async () => {
            const src = await page.getByTestId('thumb-page-120').locator('img').getAttribute('src');
            return src || '';
        }).toMatch(/^blob:/);
    });

    test('6.4 Stamp upload size cap rejects oversized files gracefully', async ({page}) => {
        const openStampLibrary = async () => {
            await page.locator('pdf-workspace').evaluate((el) => {
                const ws = el as any;
                ws.uiMode = 'advanced';
                ws.showStampLibraryModal = true;
                ws.requestUpdate();
            });
        };

        await page.goto('/');
        await page.getByTestId('btn-sample').click();
        await expect(page.locator('pdf-workspace')).toBeVisible();
        await openStampLibrary();
        await expect(page.getByTestId('stamp-library-modal')).toBeVisible();

        const chooser = page.waitForEvent('filechooser');
        await page.getByTestId('btn-stamp-upload').click();
        (await chooser).setFiles({
            name: 'too-big-stamp.png',
            mimeType: 'image/png',
            buffer: Buffer.alloc(6 * 1024 * 1024, 1),
        });

        await expect(page.locator('.toast')).toContainText(/too large|max/i);
        await expect(page.locator('[data-testid^="annotation-"]')).toHaveCount(0);
    });

    test('6.5 Thumbnail blob URLs are revoked on workspace reset', async ({page}) => {
        await page.goto('/');
        await page.evaluate(() => {
            const original = URL.revokeObjectURL.bind(URL);
            (window as any).__revokeCalls = [];
            (window as any).__originalRevoke = original;
            URL.revokeObjectURL = ((url: string) => {
                (window as any).__revokeCalls.push(url);
                original(url);
            }) as typeof URL.revokeObjectURL;
        });

        await page.getByTestId('btn-sample').click();
        const ws = page.locator('pdf-workspace');
        await expect(ws).toBeVisible();

        const toggleBtn = page.getByTestId('btn-toggle-thumbs');
        const isActive = await toggleBtn.evaluate((el) => el.classList.contains('active'));
        if (!isActive) await toggleBtn.click();

        await expect.poll(async () => {
            const src = await page.getByTestId('thumb-page-1').locator('img').first().getAttribute('src');
            return src || '';
        }).toMatch(/^blob:/);

        await ws.evaluate((el) => {
            (el as any).reset();
        });

        await expect.poll(async () => {
            return page.evaluate(() => (window as any).__revokeCalls.length || 0);
        }).toBeGreaterThan(0);

        await page.evaluate(() => {
            const original = (window as any).__originalRevoke as typeof URL.revokeObjectURL | undefined;
            if (original) URL.revokeObjectURL = original;
        });
    });

    test('6.6 Thumbnail rapid-scroll prioritizes final viewport pages', async ({page}, testInfo) => {
        const bigPdf = await PDFDocument.create();
        for (let i = 0; i < 220; i++) {
            bigPdf.addPage([595, 842]);
        }
        const bigPdfBytes = Buffer.from(await bigPdf.save());

        await page.goto('/');
        const chooser = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        (await chooser).setFiles({
            name: 'rapid-scroll-220-pages.pdf',
            mimeType: 'application/pdf',
            buffer: bigPdfBytes,
        });

        const ws = page.locator('pdf-workspace');
        await expect(ws).toBeVisible();
        const toggleBtn = page.getByTestId('btn-toggle-thumbs');
        const isActive = await toggleBtn.evaluate((el) => el.classList.contains('active'));
        if (!isActive) await toggleBtn.click();
        await expect(page.locator('.thumb-panel')).toBeVisible();

        await ws.evaluate((el) => {
            const panel = (el.shadowRoot?.querySelector('.thumb-panel') as HTMLElement | null);
            if (!panel) return;
            panel.scrollTop = 0;
            panel.scrollTop = panel.scrollHeight * 0.35;
            panel.scrollTop = panel.scrollHeight * 0.7;
            panel.scrollTop = panel.scrollHeight;
        });

        await expect.poll(async () => page.getByTestId('thumb-page-220').locator('img').count()).toBe(1);
        await expect.poll(async () => {
            const src = await page.getByTestId('thumb-page-220').locator('img').getAttribute('src');
            return src || '';
        }).toMatch(/^blob:/);
    });

    test('6.8 The thumbnail list stays where it was scrolled (T1)', async ({page}) => {
        const doc = await PDFDocument.create();
        for (let i = 0; i < 120; i++) doc.addPage([595, 842]);
        await page.goto('/');
        const chooser = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        (await chooser).setFiles({name: 'list-120.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save())});
        const ws = page.locator('pdf-workspace');
        await expect(ws).toBeVisible();
        const toggle = page.getByTestId('btn-toggle-thumbs');
        if (!(await toggle.evaluate((el) => el.classList.contains('active')))) await toggle.click();
        await expect(page.getByTestId('thumb-page-1')).toBeVisible();

        await ws.evaluate((el) => {
            const panel = el.shadowRoot!.querySelector('.thumb-panel') as HTMLElement;
            panel.scrollTop = panel.scrollHeight;
        });
        await page.waitForTimeout(2000); // the old list drifted back towards page 1 here
        const state = await ws.evaluate((el) => {
            const panel = el.shadowRoot!.querySelector('.thumb-panel') as HTMLElement;
            return {fromBottom: panel.scrollHeight - panel.clientHeight - panel.scrollTop};
        });
        expect(state.fromBottom).toBeLessThan(200);
        await expect(page.getByTestId('thumb-page-120')).toBeVisible();
    });

    test('6.7 Thumbnail blob cache stays under cap after deep scrolling', async ({page}) => {
        const bigPdf = await PDFDocument.create();
        for (let i = 0; i < 300; i++) {
            bigPdf.addPage([595, 842]);
        }
        const bigPdfBytes = Buffer.from(await bigPdf.save());

        await page.goto('/');
        const chooser = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        (await chooser).setFiles({
            name: 'cache-cap-300-pages.pdf',
            mimeType: 'application/pdf',
            buffer: bigPdfBytes,
        });

        const ws = page.locator('pdf-workspace');
        await expect(ws).toBeVisible();
        const toggleBtn = page.getByTestId('btn-toggle-thumbs');
        const isActive = await toggleBtn.evaluate((el) => el.classList.contains('active'));
        if (!isActive) await toggleBtn.click();
        await expect(page.locator('.thumb-panel')).toBeVisible();

        await ws.evaluate(async (el) => {
            const root = el.shadowRoot;
            const panel = root?.querySelector('.thumb-panel') as HTMLElement | null;
            if (!panel) return;
            const stops = [0.15, 0.4, 0.65, 1];
            for (const stop of stops) {
                panel.scrollTop = panel.scrollHeight * stop;
                await new Promise((resolve) => setTimeout(resolve, 180));
            }
        });

        const loadedCount = await ws.evaluate((el) => {
            const comp = el as any;
            return (comp.thumbnailURLs as Array<string | null>).filter((u) => !!u).length;
        });
        expect(loadedCount).toBeLessThanOrEqual(48);
    });

    test('7. Workflow: Verification Logic', async ({page}) => {
        if (!aliceSignedBuffer) return test.skip();

        await page.goto('/');
        await page.getByTestId('btn-verify-mode').click();

        const fileChooserPromise = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        const fileChooser = await fileChooserPromise;
        await fileChooser.setFiles({
            name: 'alice_signed.pdf',
            mimeType: 'application/pdf',
            buffer: aliceSignedBuffer,
        });

        // Verification success
        await openVerifyDetails(page);
        await expect(page.getByTestId('verify-success-title')).toBeVisible();
        await expect(page.getByTestId('input-verify-hash')).toBeVisible(); // the fingerprint check

        // Hash check (fail)
        await page.getByTestId('input-verify-hash').fill('wrong_hash');
        await page.getByTestId('btn-check-hash').click();
        await expect(page.getByTestId('verify-answer')).toHaveAttribute('data-answer', 'changed');
        await expect(page.getByTestId('hash-normalized')).toBeVisible();

        await page.getByTestId('btn-close-verify').click();
    });

    test('8. Accessibility: Keyboard Shortcuts', async ({page}) => {
        await page.goto('/');
        await page.getByTestId('btn-sample').click();
        await tid(page, 'btn-toggle-advanced').click();

        // Add annotation
        await tid(page, 'btn-add-text').click();
        const ann = page.locator('[data-testid^="annotation-"]').first();
        await ann.click();

        // Delete via keyboard
        await page.keyboard.press('Delete');
        await expect(page.locator('[data-testid^="annotation-"]')).toHaveCount(0);

        // Undo via keyboard (Ctrl+Z)
        await page.keyboard.press('Control+z');
        await expect(page.locator('[data-testid^="annotation-"]')).toHaveCount(1);
    });

    test('9. Workflow: Batch Operations (Desktop marquee + Delete)', async ({page}) => {
        await page.goto('/');
        
        const fileChooserPromise = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        const fileChooser = await fileChooserPromise;
        
        const pdfBuffer = await generateTestPDF();
        await fileChooser.setFiles({
            name: 'batch_test.pdf',
            mimeType: 'application/pdf',
            buffer: Buffer.from(pdfBuffer)
        });
        
        await expect(page.locator('pdf-workspace')).toBeVisible();

        const ws = page.locator('pdf-workspace');

        // Add 3 dates
        for (let i = 0; i < 3; i++) {
            await tid(page, 'btn-add-date').click();
            await page.waitForTimeout(100);
        }

        await expect(ws.locator('[data-testid^="annotation-"]')).toHaveCount(3);

        await ws.evaluate((el) => {
            const comp = el as any;
            comp.annotations = comp.annotations.map((a: any, i: number) => ({
                ...a,
                xPct: 0.1 + (i * 0.22),
                yPct: 0.12 + (i * 0.08),
            }));
            // Start with nothing selected: the last date's style bar would sit over the area.
            comp.selectedIds = [];
            comp.requestUpdate();
        });

        const pageContainer = ws.getByTestId('page-container');
        const box = await pageContainer.boundingBox();
        if (!box) throw new Error('Missing page container');

        const startX = box.x + box.width * 0.04;
        const startY = box.y + box.height * 0.04;
        const endX = box.x + box.width * 0.38;
        const endY = box.y + box.height * 0.29;
        await page.mouse.move(startX, startY);
        await page.mouse.down();
        await page.mouse.move(endX, endY);
        await page.mouse.up();

        const selected = ws.locator('.draggable.selected');
        await expect(selected).toHaveCount(2);

        await page.keyboard.press('Delete');
        await expect(ws.locator('[data-testid^="annotation-"]')).toHaveCount(1);
    });

    test('9.3 Annotation does not teleport to the cursor on first drag move', async ({page}) => {
        await page.goto('/');
        const fileChooserPromise = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        const fileChooser = await fileChooserPromise;
        const pdfBuffer = await generateTestPDF();
        await fileChooser.setFiles({
            name: 'drag_test.pdf',
            mimeType: 'application/pdf',
            buffer: Buffer.from(pdfBuffer)
        });
        await expect(page.locator('pdf-workspace')).toBeVisible();

        const ws = page.locator('pdf-workspace');
        await tid(page, 'btn-add-date').click();
        await expect(ws.locator('[data-testid^="annotation-"]')).toHaveCount(1);

        // Pin the annotation to a known spot away from the center guideline.
        await ws.evaluate((el) => {
            const comp = el as any;
            comp.annotations = comp.annotations.map((a: any) => ({...a, xPct: 0.35, yPct: 0.35}));
            comp.requestUpdate();
        });
        await page.waitForTimeout(50);

        const ann = ws.locator('[data-testid^="annotation-"]').first();
        const before = await ann.boundingBox();
        if (!before) throw new Error('Missing annotation box');
        const cx = before.x + before.width / 2;
        const cy = before.y + before.height / 2;

        // Grab at the centre and nudge a small delta.
        const dx = 25;
        const dy = 15;
        await page.mouse.move(cx, cy);
        await page.mouse.down();
        await page.mouse.move(cx + dx, cy + dy, {steps: 4});
        await page.mouse.up();
        await page.waitForTimeout(50);

        const after = await ann.boundingBox();
        if (!after) throw new Error('Missing annotation box after drag');
        const movedX = (after.x + after.width / 2) - cx;

        // With the fix the centre follows the pointer delta (~dx). The teleport bug
        // snapped the top-left corner under the cursor (grabbed at centre), adding a
        // one-time jump of ~half the annotation width on the first move, i.e.
        // movedX ≈ dx + width/2. Assert it followed the pointer and did NOT jump.
        expect(movedX).toBeGreaterThan(dx * 0.6);
        expect(movedX).toBeLessThan(dx + before.width / 4);
    });

    test('9.4 Add Identity prompt closes on Cancel without adding an annotation', async ({page}) => {
        await page.goto('/');
        const fileChooserPromise = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        const fileChooser = await fileChooserPromise;
        const pdfBuffer = await generateTestPDF();
        await fileChooser.setFiles({
            name: 'prompt_test.pdf',
            mimeType: 'application/pdf',
            buffer: Buffer.from(pdfBuffer)
        });
        await expect(page.locator('pdf-workspace')).toBeVisible();

        const ws = page.locator('pdf-workspace');
        await ws.evaluate((el) => (el as any).addIdentity());

        await expect(page.getByTestId('custom-prompt')).toBeVisible();
        await page.getByTestId('btn-cancel-prompt').click();
        // Regression: nested-state mutation previously left the modal stuck open.
        await expect(page.getByTestId('custom-prompt')).not.toBeVisible();
        await expect(ws.locator('[data-testid^="annotation-"]')).toHaveCount(0);
    });

    test('9.5 No hardware signing: no toggle and no question before saving, even with a fingerprint reader', async ({page}) => {
        // Hardware signing (WebAuthn) was removed: it never worked in the Android app and
        // was not checked when a file was opened. A device that has a fingerprint reader
        // must not bring the toggle or the "Secure your signature?" question back.
        await page.addInitScript(() => {
            const pkc = (window as any).PublicKeyCredential;
            if (pkc) pkc.isUserVerifyingPlatformAuthenticatorAvailable = async () => true;
        });

        await page.goto('/');
        await page.getByTestId('btn-sample').click();
        await expect(page.getByTestId('btn-exit')).toBeVisible();
        await tid(page, 'btn-toggle-advanced').click();
        await expect(tid(page, 'btn-add-initials')).toBeVisible();
        expect(await page.locator('[data-testid$="btn-hw-pref"]').count()).toBe(0);

        await tid(page, 'btn-add-date').click();
        const download = page.waitForEvent('download');
        await tid(page, 'btn-save').click();
        await download;
        await expect(page.getByTestId('proof-modal')).toBeVisible();
        expect(await page.getByTestId('hardware-prompt-modal').count()).toBe(0);
    });

    test('9.6 Preset save surfaces an inline error when storage is unavailable', async ({page}) => {
        // Simulate private-mode / quota-blocked IndexedDB: every open() rejects.
        await page.addInitScript(() => {
            const failingOpen = () => {
                const req: any = {onsuccess: null, onerror: null, onupgradeneeded: null};
                Promise.resolve().then(() => {
                    Object.defineProperty(req, 'error', {
                        value: new DOMException('blocked', 'InvalidStateError'),
                        configurable: true,
                    });
                    if (typeof req.onerror === 'function') req.onerror(new Event('error'));
                });
                return req;
            };
            try {
                (window.indexedDB as any).open = failingOpen;
            } catch {
                // ignore
            }
        });

        await page.goto('/');
        await page.getByTestId('btn-sample').click();
        await tid(page, 'btn-add-sig').click();
        const sigPad = page.getByTestId('signature-pad');
        await expect(sigPad).toBeVisible();

        const box = await sigPad.boundingBox();
        if (!box) throw new Error('Missing signature pad bounds');
        await page.mouse.move(box.x + 18, box.y + 18);
        await page.mouse.down();
        await page.mouse.move(box.x + 90, box.y + 90);
        await page.mouse.up();

        await page.getByTestId('btn-save-preset').click();
        await page.getByTestId('input-preset-name').fill('Storage Fail Preset');
        await page.getByTestId('btn-confirm-preset').click();

        // The write rejects: the user must see an error instead of a silently dropped
        // preset. Previously the success haptic fired and the preset vanished on reload.
        await expect(page.getByTestId('preset-save-error')).toBeVisible();
        await expect(page.locator('.preset-item[title="Storage Fail Preset"]')).toHaveCount(0);
    });

    const countInk = (canvas: HTMLCanvasElement) => {
        const ctx = canvas.getContext('2d');
        if (!ctx) return -1;
        const {data} = ctx.getImageData(0, 0, canvas.width, canvas.height);
        let n = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i] > 8) n++;
        return n;
    };

    test('9.7 Changing ink colour preserves the in-progress drawing', async ({page}) => {
        await page.goto('/');
        await page.getByTestId('btn-sample').click();
        await tid(page, 'btn-add-sig').click();
        const sigPad = page.getByTestId('signature-pad');
        await expect(sigPad).toBeVisible();

        const box = await sigPad.boundingBox();
        if (!box) throw new Error('Missing signature pad bounds');
        await page.mouse.move(box.x + 20, box.y + 20);
        await page.mouse.down();
        await page.mouse.move(box.x + 120, box.y + 90, {steps: 5});
        await page.mouse.up();

        const inkBefore = await sigPad.evaluate(countInk);
        expect(inkBefore).toBeGreaterThan(0);

        await page.getByTestId('color-#1d3b8f').click();

        // Regression: selecting a colour used to clearRect the whole canvas.
        const inkAfter = await sigPad.evaluate(countInk);
        expect(inkAfter).toBeGreaterThanOrEqual(inkBefore * 0.9);
    });

    test('9.8 Done is disabled on an empty pad and enabled after drawing', async ({page}) => {
        await page.goto('/');
        await page.getByTestId('btn-sample').click();
        await tid(page, 'btn-add-sig').click();
        const sigPad = page.getByTestId('signature-pad');
        await expect(sigPad).toBeVisible();

        await expect(page.getByTestId('btn-save-sig')).toBeDisabled();

        const box = await sigPad.boundingBox();
        if (!box) throw new Error('Missing signature pad bounds');
        await page.mouse.move(box.x + 20, box.y + 20);
        await page.mouse.down();
        await page.mouse.move(box.x + 120, box.y + 90, {steps: 5});
        await page.mouse.up();

        await expect(page.getByTestId('btn-save-sig')).toBeEnabled();
    });

    test('9.9 Preset delete requires a confirmation tap', async ({page}) => {
        await page.goto('/');
        await page.getByTestId('btn-sample').click();
        await tid(page, 'btn-add-sig').click();
        const sigPad = page.getByTestId('signature-pad');
        await expect(sigPad).toBeVisible();

        const box = await sigPad.boundingBox();
        if (!box) throw new Error('Missing signature pad bounds');
        await page.mouse.move(box.x + 18, box.y + 18);
        await page.mouse.down();
        await page.mouse.move(box.x + 90, box.y + 90);
        await page.mouse.up();

        await page.getByTestId('btn-save-preset').click();
        await page.getByTestId('input-preset-name').fill('DelTest');
        await page.getByTestId('btn-confirm-preset').click();

        const item = page.locator('.preset-item[title="DelTest"]');
        await expect(item).toHaveCount(1);

        const del = page.locator('.preset-item[title="DelTest"] .preset-delete');
        await del.click();
        // First tap only arms — the preset is NOT deleted yet.
        await expect(item).toHaveCount(1);
        await del.click();
        // Second tap confirms.
        await expect(item).toHaveCount(0);
    });

    test('9.10 Arrow-key nudge does not move chain-locked annotations', async ({page}) => {
        await page.goto('/');
        const fileChooserPromise = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        const fileChooser = await fileChooserPromise;
        const pdfBuffer = await generateTestPDF();
        await fileChooser.setFiles({
            name: 'nudge_test.pdf',
            mimeType: 'application/pdf',
            buffer: Buffer.from(pdfBuffer)
        });
        await expect(page.locator('pdf-workspace')).toBeVisible();

        const ws = page.locator('pdf-workspace');
        await tid(page, 'btn-add-date').click();
        await tid(page, 'btn-add-date').click();
        await expect(ws.locator('[data-testid^="annotation-"]')).toHaveCount(2);

        const before = await ws.evaluate((el) => {
            const c = el as any;
            c.annotations = c.annotations.map((a: any, i: number) => ({
                ...a, xPct: 0.3 + i * 0.1, yPct: 0.3, lockedByChain: i === 0,
            }));
            c.selectedIds = c.annotations.map((a: any) => a.id);
            c.requestUpdate();
            return c.annotations.map((a: any) => a.xPct);
        });

        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('ArrowRight');

        const after = await ws.evaluate((el) => (el as any).annotations.map((a: any) => a.xPct));
        // Locked annotation (index 0) must stay put; unlocked (index 1) moves right.
        expect(Math.abs(after[0] - before[0])).toBeLessThan(1e-6);
        expect(after[1]).toBeGreaterThan(before[1]);
    });

    test('9.11 Keyboard shortcuts are suppressed while a modal is open', async ({page}) => {
        await page.goto('/');
        const fileChooserPromise = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        const fileChooser = await fileChooserPromise;
        const pdfBuffer = await generateTestPDF();
        await fileChooser.setFiles({
            name: 'modal_shortcut_test.pdf',
            mimeType: 'application/pdf',
            buffer: Buffer.from(pdfBuffer)
        });
        await expect(page.locator('pdf-workspace')).toBeVisible();

        const ws = page.locator('pdf-workspace');
        await tid(page, 'btn-add-date').click();
        await expect(ws.locator('[data-testid^="annotation-"]')).toHaveCount(1);

        // Open a secondary modal, then fire undo — it must not reach the workspace.
        await ws.evaluate((el) => {
            (el as any).showStampLibraryModal = true;
            (el as any).requestUpdate();
        });
        await expect(ws.getByTestId('stamp-library-modal')).toBeVisible();

        await page.keyboard.press('ControlOrMeta+z');
        // Undo was suppressed, so the annotation is still there.
        await expect(ws.locator('[data-testid^="annotation-"]')).toHaveCount(1);
    });

    test('9.12 Failed/offline timestamp surfaces a device-clock note in the saved sheet details', async ({page}) => {
        await page.goto('/');
        const fileChooserPromise = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        const fileChooser = await fileChooserPromise;
        const pdfBuffer = await generateTestPDF();
        await fileChooser.setFiles({
            name: 'tsa_test.pdf',
            mimeType: 'application/pdf',
            buffer: Buffer.from(pdfBuffer)
        });
        await expect(page.locator('pdf-workspace')).toBeVisible();

        const ws = page.locator('pdf-workspace');
        await tid(page, 'btn-add-date').click();

        const downloadPromise = page.waitForEvent('download');
        await tid(page, 'btn-save').click();
        await downloadPromise;

        await expect(ws.getByTestId('proof-modal')).toBeVisible();
        // No TSA relay is reachable in the test environment, so the timestamp is
        // unverified — the user must be told rather than left to assume it's proven.
        await ws.getByTestId('btn-saved-details').click();
        await expect(ws.getByTestId('tsa-unverified-warning')).toBeVisible();
    });

    test('9.13 A re-entrant save is ignored while one is already in flight @rtl', async ({page}) => {
        await page.goto('/');
        const fileChooserPromise = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        const fileChooser = await fileChooserPromise;
        const pdfBuffer = await generateTestPDF();
        await fileChooser.setFiles({
            name: 'double_save_test.pdf',
            mimeType: 'application/pdf',
            buffer: Buffer.from(pdfBuffer)
        });
        await expect(page.locator('pdf-workspace')).toBeVisible();

        const ws = page.locator('pdf-workspace');
        await tid(page, 'btn-add-date').click();

        // Simulate a save already in progress, then fire another save() — the guard
        // must make it a no-op (previously it re-entered and orphaned the first save).
        await ws.evaluate((el) => { (el as any).isSaving = true; });
        // Awaited: without the guard this would finish a whole save and open the sheet.
        await ws.evaluate((el) => (el as any).saveDocument());

        await expect(ws.getByTestId('proof-modal')).toHaveCount(0);
    });

    test('9.14 Rapid page navigation settles on the last requested page @rtl', async ({page}) => {
        const bigPdf = await PDFDocument.create();
        for (let i = 0; i < 10; i++) bigPdf.addPage([595, 842]);
        const bytes = Buffer.from(await bigPdf.save());

        await page.goto('/');
        const chooser = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        (await chooser).setFiles({
            name: 'nav10.pdf',
            mimeType: 'application/pdf',
            buffer: bytes,
        });
        const ws = page.locator('pdf-workspace');
        await expect(ws).toBeVisible();
        // Wait until all pages are known, otherwise gotoPage() clamps against a
        // not-yet-populated totalPages and the jumps are rejected.
        await expect.poll(async () => ws.evaluate((el) => (el as any).totalPages)).toBe(10);

        // Fire several jumps faster than a render can complete.
        await ws.evaluate((el) => {
            const c = el as any;
            c.gotoPage(2); c.gotoPage(5); c.gotoPage(8); c.gotoPage(4);
        });

        // The abort-and-supersede logic must land on page 4 and clear the render flag.
        await expect.poll(async () => ws.evaluate((el) => (el as any).currentPage)).toBe(4);
        await expect.poll(async () => ws.evaluate((el) => (el as any).isRendering)).toBe(false);
    });

    test('9.15 Privacy disclosure is keyboard-operable with a 44px target', async ({page}) => {
        await page.goto('/');
        const privacy = page.getByTestId('link-privacy');
        // Must be a real <button> — it was a bare <a @click> unreachable by keyboard.
        expect(await privacy.evaluate((el) => el.tagName)).toBe('BUTTON');

        const box = await privacy.boundingBox();
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);

        await privacy.focus();
        await expect(privacy).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(page.getByTestId('privacy-modal')).toBeVisible();
    });

    test('9.16 Toast messages live in an aria-live status region', async ({page}) => {
        await page.goto('/');
        const toast = page.locator('.toast-passive');
        await expect(toast).toHaveAttribute('role', 'status');
        await expect(toast).toHaveAttribute('aria-live', 'polite');
    });

    test('9.17 Save-preset control stays mounted (disabled) at the preset limit', async ({page}) => {
        await page.goto('/');
        await page.getByTestId('btn-sample').click();
        await tid(page, 'btn-add-sig').click();
        await expect(page.getByTestId('signature-pad')).toBeVisible();

        // Fill to the max so the row would previously have unmounted (layout shift).
        await page.locator('signature-modal').evaluate((el) => {
            const c = el as any;
            c.presets = Array.from({length: 5}, (_, i) => ({
                id: String(i), name: 'P' + i,
                dataURL: 'data:image/png;base64,iVBORw0KGgo=',
            }));
            c.requestUpdate();
        });

        await expect(page.getByTestId('btn-save-preset')).toBeVisible();
        await expect(page.getByTestId('btn-save-preset')).toBeDisabled();
    });

    test('9.18 Signature modal closes on Escape via the native dialog', async ({page}) => {
        await page.goto('/');
        await page.getByTestId('btn-sample').click();
        await tid(page, 'btn-add-sig').click();
        await expect(page.getByTestId('signature-pad')).toBeVisible();

        // The custom focus/Escape trap was removed — the native <dialog> must still close it.
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('signature-pad')).toHaveCount(0);
    });

    test('9.19 ArrowDown keeps an annotation on the page @rtl', async ({page}) => {
        await page.goto('/');
        const fileChooserPromise = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        const fileChooser = await fileChooserPromise;
        const pdfBuffer = await generateTestPDF();
        await fileChooser.setFiles({
            name: 'arrow_test.pdf',
            mimeType: 'application/pdf',
            buffer: Buffer.from(pdfBuffer)
        });
        await expect(page.locator('pdf-workspace')).toBeVisible();

        const ws = page.locator('pdf-workspace');
        await tid(page, 'btn-add-date').click();
        await ws.evaluate((el) => {
            const c = el as any;
            c.annotations = c.annotations.map((a: any) => ({...a, yPct: 0.9, widthPct: 0.3, aspectRatio: 0.4}));
            c.selectedIds = [c.annotations[0].id];
            c.requestUpdate();
        });

        for (let i = 0; i < 25; i++) await page.keyboard.press('ArrowDown');

        const result = await ws.evaluate((el) => {
            const a = (el as any).annotations[0];
            return {yPct: a.yPct, heightPct: (a.widthPct || 0) * (a.aspectRatio || 1)};
        });
        // Bottom edge stays within the page (was Math.min(1, …), which let it slide off).
        expect(result.yPct + result.heightPct).toBeLessThanOrEqual(1.0001);
    });

    test('9.1 Workflow: Mobile long-press enables multi-select tap-add', async ({page}) => {
        await page.goto('/');
        const fileChooserPromise = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        const fileChooser = await fileChooserPromise;
        const pdfBuffer = await generateTestPDF();
        await fileChooser.setFiles({
            name: 'touch_batch_test.pdf',
            mimeType: 'application/pdf',
            buffer: Buffer.from(pdfBuffer),
        });

        const ws = page.locator('pdf-workspace');
        await expect(ws).toBeVisible();
        await tid(page, 'btn-add-date').click();
        await tid(page, 'btn-add-date').click();
        await expect(ws.locator('[data-testid^="annotation-"]')).toHaveCount(2);

        await ws.evaluate((el) => {
            const comp = el as any;
            comp.annotations = comp.annotations.map((a: any, i: number) => ({
                ...a,
                xPct: 0.14 + (i * 0.3),
                yPct: 0.18 + (i * 0.16),
            }));
            comp.requestUpdate();
        });

        const anns = ws.locator('[data-testid^="annotation-"]');
        const ann1 = anns.nth(0);
        const ann2 = anns.nth(1);

        await ann1.evaluate((node) => {
            const rect = (node as HTMLElement).getBoundingClientRect();
            const event = new Event('touchstart', {bubbles: true, cancelable: true});
            Object.defineProperty(event, 'touches', {
                value: [{clientX: rect.left + 5, clientY: rect.top + 5}],
            });
            node.dispatchEvent(event);
        });
        await page.waitForTimeout(620);
        await page.evaluate(() => {
            const endEvent = new Event('touchend', {bubbles: true, cancelable: true});
            Object.defineProperty(endEvent, 'changedTouches', {value: []});
            window.dispatchEvent(endEvent);
        });

        await ann2.evaluate((node) => {
            const rect = (node as HTMLElement).getBoundingClientRect();
            const event = new Event('touchstart', {bubbles: true, cancelable: true});
            Object.defineProperty(event, 'touches', {
                value: [{clientX: rect.left + 5, clientY: rect.top + 5}],
            });
            node.dispatchEvent(event);
        });
        await page.evaluate(() => {
            const endEvent = new Event('touchend', {bubbles: true, cancelable: true});
            Object.defineProperty(endEvent, 'changedTouches', {value: []});
            window.dispatchEvent(endEvent);
        });

        await expect(ws.locator('.draggable.selected')).toHaveCount(2);
    });

    test('9.2 Workflow: snap guideline movement does not vibrate', async ({page}) => {
        await page.goto('/');
        const fileChooserPromise = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        const fileChooser = await fileChooserPromise;
        const pdfBuffer = await generateTestPDF();
        await fileChooser.setFiles({
            name: 'snap_haptic_test.pdf',
            mimeType: 'application/pdf',
            buffer: Buffer.from(pdfBuffer),
        });

        const ws = page.locator('pdf-workspace');
        await tid(page, 'btn-add-date').click();
        await tid(page, 'btn-add-date').click();
        await expect(ws.locator('[data-testid^="annotation-"]')).toHaveCount(2);

        await page.evaluate(() => {
            (window as any).__vibrateCalls = 0;
            const original = navigator.vibrate?.bind(navigator);
            (window as any).__originalVibrate = original;
            (navigator as any).vibrate = () => {
                (window as any).__vibrateCalls += 1;
                return true;
            };
        });

        const anns = ws.locator('[data-testid^="annotation-"]');
        const first = anns.nth(0);
        const second = anns.nth(1);
        const firstBox = await first.boundingBox();
        const secondBox = await second.boundingBox();
        if (!firstBox || !secondBox) throw new Error('Missing annotation bounds');

        // Drag first near second to trigger snapping guides repeatedly while moving.
        const startX = firstBox.x + firstBox.width / 2;
        const startY = firstBox.y + firstBox.height / 2;
        const endX = secondBox.x + secondBox.width / 2;
        const endY = secondBox.y + secondBox.height / 2;

        await page.mouse.move(startX, startY);
        await page.mouse.down();
        for (let i = 0; i < 8; i++) {
            const t = (i + 1) / 8;
            await page.mouse.move(startX + (endX - startX) * t, startY + (endY - startY) * t);
        }
        await page.mouse.up();

        const calls = await page.evaluate(() => (window as any).__vibrateCalls || 0);
        expect(calls).toBe(0);

        await page.evaluate(() => {
            const original = (window as any).__originalVibrate;
            if (original) {
                (navigator as any).vibrate = original;
            }
            delete (window as any).__originalVibrate;
            delete (window as any).__vibrateCalls;
        });
    });

    test('10. REQ-19 TC-01: Sequential chain happy path @rtl', async ({page}) => {
        const sourcePdf = await generateTestPDF();
        await page.goto('/');

        const chooserA = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        (await chooserA).setFiles({name: 'tc01.pdf', mimeType: 'application/pdf', buffer: sourcePdf});

        await tid(page, 'btn-add-date').click();
        const dlA = page.waitForEvent('download');
        await tid(page, 'btn-save').click();
        const dA = await dlA;
        await page.getByTestId('btn-saved-details').click();
        const codeA = (await page.getByTestId('saved-handover-code').innerText()).trim();
        const streamA = await dA.createReadStream();
        const chunksA = [];
        for await (const chunk of streamA) chunksA.push(chunk);
        signerABuffer = Buffer.concat(chunksA);
        await page.getByTestId('btn-saved-done').click();

        await page.goto('/');
        const chooserB = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        (await chooserB).setFiles({name: 'tc01_a.pdf', mimeType: 'application/pdf', buffer: signerABuffer});

        await page.getByTestId('btn-handover-check').click();
        await expect(page.getByTestId('handover-modal')).toBeVisible();
        await page.getByTestId('input-handover-hash').fill(codeA);
        await page.getByTestId('btn-verify-handover').click();
        await expect(page.getByTestId('handover-modal')).not.toBeVisible();

        await tid(page, 'btn-add-date').click();
        const dlB = page.waitForEvent('download');
        await tid(page, 'btn-save').click();
        const dB = await dlB;
        const streamB = await dB.createReadStream();
        const chunksB = [];
        for await (const chunk of streamB) chunksB.push(chunk);
        signerBBuffer = Buffer.concat(chunksB);
        await page.getByTestId('btn-saved-done').click();

        await page.goto('/');
        await page.getByTestId('btn-verify-mode').click();
        const chooserV = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        (await chooserV).setFiles({name: 'tc01_b.pdf', mimeType: 'application/pdf', buffer: signerBBuffer});
        await openVerifyDetails(page);
        await expect(page.getByTestId('chain-success')).toBeVisible();
    });

    test('11. REQ-19 TC-02 + TC-03: Skip handover and lock prior visuals', async ({page}) => {
        test.skip(!signerABuffer);
        await page.goto('/');

        const chooser = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        (await chooser).setFiles({name: 'tc02_a.pdf', mimeType: 'application/pdf', buffer: signerABuffer!});

        await expect(page.getByTestId('handover-banner')).toBeVisible(); // no blocking question
        expect(await page.getByTestId('handover-modal').count()).toBe(0);
        await expect(page.locator('[data-testid^=\"annotation-\"]')).toHaveCount(0);

        await tid(page, 'btn-add-date').click();
        const dl = page.waitForEvent('download');
        await tid(page, 'btn-save').click();
        const d = await dl;
        const stream = await d.createReadStream();
        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        const signerBSkipped = Buffer.concat(chunks);
        await page.getByTestId('btn-saved-done').click();

        const signatures = await readPdfSignatures(signerBSkipped);
        expect(signatures.length).toBe(2);
        expect(signatures[1].previousHashManuallyVerified).toBeFalsy();

        await page.goto('/');
        await page.getByTestId('btn-verify-mode').click();
        const chooserV = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        (await chooserV).setFiles({name: 'tc02_b.pdf', mimeType: 'application/pdf', buffer: signerBSkipped});
        await openVerifyDetails(page);
        await expect(page.getByTestId('chain-success')).toBeVisible();
    });

    test('12. REQ-19 TC-04: Audit page stacking produces exactly one final audit page', async ({page}) => {
        const sourcePdf = await generateTestPDF();
        await page.goto('/');

        const chooseA = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        (await chooseA).setFiles({name: 'tc04.pdf', mimeType: 'application/pdf', buffer: sourcePdf});
        await tid(page, 'btn-add-date').click();
        const dlA = page.waitForEvent('download');
        await tid(page, 'btn-save').click();
        const dA = await dlA;
        await page.getByTestId('btn-saved-details').click();
        const codeA = (await page.getByTestId('saved-handover-code').innerText()).trim();
        const streamA = await dA.createReadStream();
        const chunksA = [];
        for await (const chunk of streamA!) chunksA.push(chunk);
        const bufA = Buffer.concat(chunksA);
        await page.getByTestId('btn-saved-done').click();

        await page.goto('/');
        const chooseB = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        (await chooseB).setFiles({name: 'tc04_a.pdf', mimeType: 'application/pdf', buffer: bufA});
        await page.getByTestId('btn-handover-check').click();
        await page.getByTestId('input-handover-hash').fill(codeA);
        await page.getByTestId('btn-verify-handover').click();
        await expect(page.getByTestId('handover-modal')).not.toBeVisible();
        await tid(page, 'btn-toggle-audit').click(); // Signer B audit OFF
        await tid(page, 'btn-add-date').click();
        const dlB = page.waitForEvent('download');
        await tid(page, 'btn-save').click();
        const dB = await dlB;
        await page.getByTestId('btn-saved-details').click();
        const codeB = (await page.getByTestId('saved-handover-code').innerText()).trim();
        const streamB = await dB.createReadStream();
        const chunksB = [];
        for await (const chunk of streamB!) chunksB.push(chunk);
        const bufB = Buffer.concat(chunksB);
        await page.getByTestId('btn-saved-done').click();

        await page.goto('/');
        const chooseC = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        (await chooseC).setFiles({name: 'tc04_b.pdf', mimeType: 'application/pdf', buffer: bufB});
        await page.getByTestId('btn-handover-check').click();
        await page.getByTestId('input-handover-hash').fill(codeB);
        await page.getByTestId('btn-verify-handover').click();
        await expect(page.getByTestId('handover-modal')).not.toBeVisible();
        await tid(page, 'btn-add-date').click();
        const dlC = page.waitForEvent('download');
        await tid(page, 'btn-save').click();
        const dC = await dlC;
        const streamC = await dC.createReadStream();
        const chunksC = [];
        for await (const chunk of streamC!) chunksC.push(chunk);
        signerCSingleAuditBuffer = Buffer.concat(chunksC);
        await page.getByTestId('btn-saved-done').click();

        const pdf = await PDFDocument.load(signerCSingleAuditBuffer, {updateMetadata: false});
        expect(pdf.getPageCount()).toBe(2);
        const signatures = await readPdfSignatures(signerCSingleAuditBuffer);
        expect(signatures.length).toBe(3);
    });

    test('13. REQ-19 TC-05: Tamper breaks chain at latest signer', async ({page}) => {
        test.skip(!signerCSingleAuditBuffer);
        const parsed = await PDFDocument.load(signerCSingleAuditBuffer!, {updateMetadata: false});
        parsed.setTitle('tampered');
        const tampered = Buffer.from(await parsed.save());

        await page.goto('/');
        await page.getByTestId('btn-verify-mode').click();
        const chooser = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        (await chooser).setFiles({name: 'tampered.pdf', mimeType: 'application/pdf', buffer: tampered});
        await expect(page.getByTestId('chain-fail')).toBeVisible();
        await expect(page.getByTestId('chain-fail')).toContainText('3');
    });

    test('14. REQ-19: Preserve externally appended pages when refreshing audit page', async ({page}) => {
        test.skip(!signerCSingleAuditBuffer);
        test.setTimeout(90_000);
        const consoleErrors: string[] = [];
        page.on('console', (msg) => {
            if (msg.type() === 'error' || msg.type() === 'warning') {
                consoleErrors.push(`${msg.type()}: ${msg.text()}`);
            }
        });

        const external = await PDFDocument.load(signerCSingleAuditBuffer!, {updateMetadata: false});
        for (let i = 0; i < 5; i++) {
            external.addPage([595.28, 841.89]);
        }
        const externallyAppended = Buffer.from(await external.save());

        await page.goto('/');
        const chooser = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        (await chooser).setFiles({name: 'external-appended.pdf', mimeType: 'application/pdf', buffer: externallyAppended});

        await expect(page.getByTestId('handover-banner')).toBeVisible(); // no blocking question
        expect(await page.getByTestId('handover-modal').count()).toBe(0);
        await tid(page, 'btn-add-date').click();

        await page.locator('pdf-workspace').evaluate(async (el) => {
            const ws = el as any;
            await ws.saveDocument({silentWeb: true, showToast: false, suppressProofModal: true});
        });
        const saved = await page.locator('pdf-workspace').evaluate((el) => {
            const ws = el as any;
            const bytes = ws.lastSavedBytes as Uint8Array | null;
            if (!bytes) {
                return null;
            }
            return Array.from(bytes);
        });
        if (!saved) {
            throw new Error(`lastSavedBytes unavailable after save. Console:\n${consoleErrors.join('\n')}`);
        }
        const savedBuffer = Buffer.from(saved);

        const pdf = await PDFDocument.load(savedBuffer, {updateMetadata: false});
        expect(pdf.getPageCount()).toBe(8);
    });

    test('15. REQ-19: Tamper between signers must fail chain even if next signer skips handover', async ({page}) => {
        test.skip(!signerABuffer);

        const tamperedA = await PDFDocument.load(signerABuffer!, {updateMetadata: false});
        tamperedA.setTitle('tampered-between-signers');
        const tamperedABuffer = Buffer.from(await tamperedA.save());

        await page.goto('/');
        const chooserB = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        (await chooserB).setFiles({name: 'tampered-a.pdf', mimeType: 'application/pdf', buffer: tamperedABuffer});
        await expect(page.getByTestId('handover-banner')).toBeVisible(); // no blocking question
        expect(await page.getByTestId('handover-modal').count()).toBe(0);
        await tid(page, 'btn-add-date').click();

        const dl = page.waitForEvent('download');
        await tid(page, 'btn-save').click();
        const d = await dl;
        const stream = await d.createReadStream();
        const chunks = [];
        for await (const chunk of stream!) chunks.push(chunk);
        const tamperedSignedByB = Buffer.concat(chunks);
        await page.getByTestId('btn-saved-done').click();

        await page.goto('/');
        await page.getByTestId('btn-verify-mode').click();
        const chooserV = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        (await chooserV).setFiles({name: 'tampered-signed-b.pdf', mimeType: 'application/pdf', buffer: tamperedSignedByB});
        await expect(page.getByTestId('chain-fail')).toBeVisible();
        await expect(page.getByTestId('chain-fail')).toContainText('2');
    });
});

// ---------------------------------------------------------------------------
// 10. Finish button and Saved sheet
// ---------------------------------------------------------------------------
test.describe('10. Finish and Saved sheet', () => {
    async function openSample(page: import('@playwright/test').Page) {
        await page.goto('/');
        await page.getByTestId('btn-sample').click();
        await expect(page.getByTestId('btn-exit')).toBeVisible();
    }

    for (const lang of ['en', 'ar'] as const) {
        test(`10.1 On a 360px phone (${lang}) Finish is fully on screen even with all tools shown`, async ({page}) => {
            await page.setViewportSize({width: 360, height: 740});
            // Phones have no language picker in the editor: open the app in that language.
            await page.goto(`/?lang=${lang}`);
            await page.getByTestId('btn-sample').click();
            await expect(page.getByTestId('btn-exit')).toBeVisible();
            await page.getByTestId('m-btn-toggle-advanced').click();
            await page.getByTestId('m-btn-add-date').click();

            const finish = page.getByTestId('m-btn-finish');
            await expect(finish).toBeVisible();
            await expect(finish).toBeEnabled();
            const box = await finish.boundingBox();
            expect(box).not.toBeNull();
            expect(box!.x).toBeGreaterThanOrEqual(0);
            expect(box!.x + box!.width).toBeLessThanOrEqual(360);
            expect(box!.y + box!.height).toBeLessThanOrEqual(740);
            // It sits in the top bar: at the bottom it squeezed the tools on a small phone.
            expect(box!.y).toBeLessThan(64);
            expect(box!.height).toBeGreaterThanOrEqual(44);
            // The top-row copy is hidden on phones so there is only one Finish.
            await expect(page.getByTestId('btn-save')).toBeHidden();

            const download = page.waitForEvent('download');
            await finish.click();
            await download;
            await expect(page.getByTestId('proof-modal')).toBeVisible();
        });
    }

    test('10.2 Saved sheet offers Share first and keeps the hash in closed details', async ({page}) => {
        await page.addInitScript(() => {
            const navAny = navigator as any;
            (window as any).__owqShared = 0;
            const share = async () => { (window as any).__owqShared += 1; };
            Object.defineProperty(navAny, 'share', {value: share, configurable: true});
            Object.defineProperty(navAny, 'canShare', {value: () => true, configurable: true});
        });
        await openSample(page);
        await tid(page, 'btn-add-date').click();
        const download = page.waitForEvent('download');
        await tid(page, 'btn-save').click();
        await download;

        await expect(page.getByTestId('proof-modal')).toBeVisible();
        await expect(page.getByTestId('btn-share-saved')).toBeVisible();
        await expect(page.getByTestId('saved-where')).toContainText('Downloaded');
        await expect(page.getByTestId('saved-doc-hash')).toBeHidden();

        await page.getByTestId('btn-saved-details').click();
        await expect(page.getByTestId('saved-doc-hash')).toBeVisible();
        // Shown in blocks for reading, but the text is still one unbroken hash.
        const hash = (await page.getByTestId('saved-doc-hash').innerText()).trim();
        expect(hash).toMatch(/^[0-9a-f]{64}$/);

        await page.getByTestId('btn-share-saved').click();
        await expect.poll(() => page.evaluate(() => (window as any).__owqShared)).toBe(1);
        await expect(page.getByTestId('proof-modal')).toBeHidden();
    });

    test('10.3 Without Web Share the sheet shows no Share button', async ({page}) => {
        await page.addInitScript(() => {
            const navAny = navigator as any;
            const proto = Object.getPrototypeOf(navAny);
            try { delete proto.share; delete proto.canShare; } catch { /* ignore */ }
            Object.defineProperty(navAny, 'share', {value: undefined, configurable: true});
            Object.defineProperty(navAny, 'canShare', {value: undefined, configurable: true});
        });
        await openSample(page);
        await tid(page, 'btn-add-date').click();
        const download = page.waitForEvent('download');
        await tid(page, 'btn-save').click();
        await download;
        await expect(page.getByTestId('proof-modal')).toBeVisible();
        await expect(page.getByTestId('saved-where')).toContainText('Downloaded');
        await expect(page.getByTestId('btn-share-saved')).toHaveCount(0);
    });

    test('10.6 With a phone gesture bar, the tools sit just above it, not double spaced @phone', async ({page}) => {
        // Emulate Android's gesture bar (48 px), as the real app reports it through env(safe-area-inset-*).
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Emulation.setSafeAreaInsetsOverride', {insets: {top: 44, bottom: 48, left: 0, right: 0}});
        await page.goto('/');
        await page.getByTestId('btn-sample').click();
        const tool = page.getByTestId('m-btn-add-sig');
        await expect(tool).toBeVisible();
        const box = (await tool.boundingBox())!;
        const gap = page.viewportSize()!.height - (box.y + box.height);
        // The gesture bar takes 48 px; the toolbar adds only a little padding under the button.
        expect(gap).toBeGreaterThanOrEqual(48);
        expect(gap).toBeLessThanOrEqual(48 + 20);
    });

    test('10.7 On a phone, a toast does not cover the bottom toolbar @phone', async ({page}) => {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Emulation.setSafeAreaInsetsOverride', {insets: {top: 44, bottom: 48, left: 0, right: 0}});
        const doc = await PDFDocument.create();
        for (let i = 0; i < 3; i++) doc.addPage([595, 842]);
        await page.goto('/');
        const chooser = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        (await chooser).setFiles({name: 'three.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save())});
        await expect(page.getByTestId('btn-exit')).toBeVisible();

        // "Apply to all pages" shows a toast ("Applied to 2 page(s)").
        await tid(page, 'btn-add-date').click();
        await page.locator('[data-testid^="annotation-"]').first().click();
        await applyToAllPages(page);
        const toast = page.locator('.toast.show');
        await expect(toast).toBeVisible();
        await page.waitForTimeout(400); // let the slide-in finish

        const toastBox = (await toast.boundingBox())!;
        const barTop = await page.locator('pdf-workspace').evaluate(
            (el) => (el as HTMLElement).shadowRoot!.querySelector('.toolbar-bottom')!.getBoundingClientRect().top);
        expect(toastBox.y + toastBox.height).toBeLessThanOrEqual(barTop);
    });

    test('10.8 Done on the Saved sheet goes home; Escape keeps the document open (N4)', async ({page}) => {
        await openSample(page);
        await tid(page, 'btn-add-date').click();
        let download = page.waitForEvent('download');
        await tid(page, 'btn-save').click();
        await download;
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('proof-modal')).toBeHidden();
        await expect(page.getByTestId('btn-exit')).toBeVisible(); // still editing

        await tid(page, 'btn-save').click(); // nothing changed: the sheet reopens
        await expect(page.getByTestId('proof-modal')).toBeVisible();
        await page.getByTestId('btn-saved-done').click();
        await expect(page.getByTestId('btn-select-file')).toBeVisible(); // home
        await expect(page.getByTestId('exit-confirm-modal')).toBeHidden(); // saved: no "unsaved changes" question
    });

    test('10.5 Finish with no new changes reopens the sheet without saving again @rtl', async ({page}) => {
        await openSample(page);
        await tid(page, 'btn-add-date').click();
        let downloads = 0;
        page.on('download', () => { downloads += 1; });
        const first = page.waitForEvent('download');
        await tid(page, 'btn-save').click();
        await first;
        await page.getByTestId('btn-saved-details').click();
        await page.keyboard.press('Escape'); // close the sheet, keep editing
        await expect(page.getByTestId('proof-modal')).toBeHidden();

        await tid(page, 'btn-save').click();
        await expect(page.getByTestId('proof-modal')).toBeVisible();
        // Details start closed again each time the sheet opens.
        await expect(page.getByTestId('saved-doc-hash')).toBeHidden();
        await page.waitForTimeout(500);
        expect(downloads).toBe(1);

        // A real change saves again.
        await page.keyboard.press('Escape'); // close the sheet, keep editing
        await tid(page, 'btn-add-date').click();
        const second = page.waitForEvent('download');
        await tid(page, 'btn-save').click();
        await second;
        expect(downloads).toBe(2);
    });
});

// ---------------------------------------------------------------------------
// 11. Scanned PDFs (fax-style CCITT images, as phone scan apps produce)
// ---------------------------------------------------------------------------
test.describe('11. Scanned PDFs', () => {
    test('11.1 A CCITT-compressed scan renders visible content @rtl', async ({page}) => {
        // pdf.js 6 decodes CCITT and JBIG2 images with files from public/wasm/.
        // Without them the page renders blank, with no error.
        await page.goto('/');
        const chooser = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        (await chooser).setFiles(path.join(process.cwd(), 'tests/fixtures/scan-ccitt.pdf'));
        const ws = page.locator('pdf-workspace');
        await expect(ws.getByTestId('btn-exit')).toBeVisible();

        await expect.poll(async () => ws.evaluate((el) => {
            const canvas = (el as HTMLElement).shadowRoot?.querySelector('#pdf-canvas') as HTMLCanvasElement | null;
            if (!canvas || !canvas.width) return 0;
            const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
            let dark = 0;
            for (let i = 0; i < data.length; i += 4) if (data[i] < 100 && data[i + 3] > 0) dark++;
            return dark;
        }), {timeout: 15000}).toBeGreaterThan(1000);
    });

    test('11.2 A JPEG 2000 image (common in scans and archives) renders visible content', async ({page}) => {
        // pdf.js decodes JPEG 2000 with openjpeg files from public/wasm/, like JBIG2 above.
        await page.goto('/');
        const chooser = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        (await chooser).setFiles(path.join(process.cwd(), 'tests/fixtures/jpx-scan.pdf'));
        const ws = page.locator('pdf-workspace');
        await expect(ws.getByTestId('btn-exit')).toBeVisible();

        // The picture is a red block: count clearly red pixels.
        await expect.poll(async () => ws.evaluate((el) => {
            const canvas = (el as HTMLElement).shadowRoot?.querySelector('#pdf-canvas') as HTMLCanvasElement | null;
            if (!canvas || !canvas.width) return 0;
            const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
            let red = 0;
            for (let i = 0; i < data.length; i += 4) if (data[i] > 150 && data[i + 1] < 90 && data[i + 2] < 90) red++;
            return red;
        }), {timeout: 15000}).toBeGreaterThan(1000);
    });
});

// ---------------------------------------------------------------------------
// 14. Share App (home screen)
// ---------------------------------------------------------------------------
test.describe('14. Share App', () => {
    test.use({permissions: ['clipboard-read', 'clipboard-write']});
    const LINK = 'https://sign.open-waqf.org/?lang=en';

    test('14.1 With a share sheet, Share App opens it and shows no toast (P1)', async ({page}) => {
        await page.addInitScript(() => {
            (window as any).__shared = [];
            Object.defineProperty(navigator, 'share', {configurable: true, value: async (d: any) => { (window as any).__shared.push(d); }});
        });
        await page.goto('/');
        await page.getByTestId('btn-share-app').click();
        await expect.poll(() => page.evaluate(() => (window as any).__shared.length)).toBe(1);
        expect(await page.evaluate(() => (window as any).__shared[0].url)).toBe(LINK);
        await page.waitForTimeout(400);
        // Count once, no retrying: a toast disappears by itself after ~3 s.
        expect(await page.locator('.toast.show').count()).toBe(0);
    });

    test('14.2 Without a share sheet, Share App copies the link and says so', async ({page}) => {
        await page.addInitScript(() => {
            Object.defineProperty(navigator, 'share', {configurable: true, value: undefined});
        });
        await page.goto('/');
        await page.getByTestId('btn-share-app').click();
        await expect(page.locator('.toast.show')).toContainText('Link copied');
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(LINK);
    });

    test('14.3 Closing the share sheet does nothing else', async ({page}) => {
        await page.addInitScript(() => {
            Object.defineProperty(navigator, 'share', {configurable: true, value: async () => {
                throw new DOMException('Share canceled', 'AbortError');
            }});
        });
        await page.goto('/');
        await page.getByTestId('btn-share-app').click();
        await page.waitForTimeout(400);
        // Count once, no retrying: a toast disappears by itself after ~3 s.
        expect(await page.locator('.toast.show').count()).toBe(0);
    });
});

// ---------------------------------------------------------------------------
// 15. Phone editor layout (O3, R1)
// ---------------------------------------------------------------------------
test.describe('15. Phone editor layout @phone', () => {
    async function openPdf(page: import('@playwright/test').Page, pages: number) {
        const doc = await PDFDocument.create();
        for (let i = 0; i < pages; i++) doc.addPage([595, 842]);
        await page.goto('/');
        const chooser = page.waitForEvent('filechooser');
        await page.getByTestId('btn-select-file').click();
        (await chooser).setFiles({name: `pages-${pages}.pdf`, mimeType: 'application/pdf', buffer: Buffer.from(await doc.save())});
        await expect(page.getByTestId('btn-exit')).toBeVisible();
    }

    const canvasBox = (page: import('@playwright/test').Page) => page.locator('pdf-workspace').evaluate((el) => {
        const c = (el as HTMLElement).shadowRoot!.querySelector('#pdf-canvas') as HTMLCanvasElement;
        const r = c.getBoundingClientRect();
        return {left: r.left, right: r.right, cssWidth: r.width, pixelWidth: c.width};
    });

    test('15.1 The page fits the screen width when a PDF opens @rtl', async ({page}) => {
        await openPdf(page, 1);
        const width = page.viewportSize()!.width;
        // A blank canvas is 300 px wide: wait for the drawn page.
        await expect.poll(async () => (await canvasBox(page)).cssWidth).toBeGreaterThan(width * 0.85);
        const box = await canvasBox(page);
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.right).toBeLessThanOrEqual(width);
        expect(box.cssWidth).toBeGreaterThan(width * 0.85); // fills the width, not a tiny page
    });

    test('15.2 The thumbnail sidebar starts closed on a phone; a choice is remembered', async ({page}) => {
        await openPdf(page, 3);
        await expect(page.locator('.thumb-panel')).toHaveCount(0);
        await page.getByTestId('btn-toggle-thumbs').click();
        await expect(page.locator('.thumb-panel')).toBeVisible();
        await page.getByTestId('btn-exit').click();
        await page.getByTestId('btn-sample').click();
        await expect(page.locator('.thumb-panel')).toBeVisible();
    });

    test('15.3 The page bar shows "1 of N" only for several pages, and fits the screen @rtl', async ({page}) => {
        await openPdf(page, 1);
        await expect(page.getByTestId('page-indicator')).toHaveCount(0);
        await openPdf(page, 3);
        await expect(page.getByTestId('page-indicator')).toBeVisible();
        const bar = await page.locator('pdf-workspace').evaluate((el) => {
            const r = (el as HTMLElement).shadowRoot!.querySelector('.workspace-top-controls')!.getBoundingClientRect();
            return {left: r.left, right: r.right};
        });
        expect(bar.left).toBeGreaterThanOrEqual(0);
        expect(bar.right).toBeLessThanOrEqual(page.viewportSize()!.width);
    });

    test('15.4 The style toolbar stays on screen and "Apply to all pages" can be tapped @rtl', async ({page}) => {
        await openPdf(page, 3);
        await tid(page, 'btn-add-date').click();
        await page.locator('[data-testid^="annotation-"]').first().click();
        const popup = page.getByTestId('style-popup');
        await expect(popup).toBeVisible();
        const box = (await popup.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
        await applyToAllPages(page, {timeout: 3000});
        await expect(page.locator('[data-testid^="annotation-"]')).toHaveCount(1); // this page; others got copies
    });

    test('15.6 The option toggles show their name and state, and the top row fits (N3) @rtl', async ({page}) => {
        await openPdf(page, 1);
        await tid(page, 'btn-toggle-advanced').click();
        for (const id of ['btn-toggle-footer', 'btn-toggle-audit']) {
            const toggle = tid(page, id);
            await expect(toggle.locator('.toggle-label')).toBeVisible();
            expect((await toggle.locator('.toggle-label').innerText()).trim().length).toBeGreaterThan(2);
            await expect(toggle).toHaveAttribute('aria-pressed', /true|false/);
        }
        const footer = tid(page, 'btn-toggle-footer');
        const before = await footer.getAttribute('aria-pressed');
        await footer.click();
        await expect(footer).not.toHaveAttribute('aria-pressed', before!);
        const fits = await page.locator('pdf-workspace').evaluate((el) => {
            const row = (el as HTMLElement).shadowRoot!.querySelector('.toolbar-row.secondary-tools') as HTMLElement;
            return row.scrollWidth <= row.clientWidth + 1;
        });
        expect(fits).toBe(true);
    });

    test('15.7 All tools fit a small phone in every language, with Finish apart from them', async ({browser}) => {
        for (const [locale, width] of [['en', 320], ['fr', 320], ['es', 320], ['it', 360], ['ar', 360]] as const) {
            const ctx = await browser.newContext({...devices['Pixel 5'], viewport: {width, height: 740}, locale});
            const page = await ctx.newPage();
            await page.goto('/');
            await page.getByTestId('btn-sample').click();
            await expect(page.getByTestId('btn-exit')).toBeVisible();
            await expect(page.getByTestId('m-btn-add-stamp'), `${locale}: stamp is a basic tool`).toBeVisible();
            await page.getByTestId('m-btn-toggle-advanced').click();
            const bar = await page.locator('pdf-workspace').evaluate((el) => {
                const root = (el as HTMLElement).shadowRoot!;
                const tools = root.querySelector('.bottom-tools') as HTMLElement;
                const finish = root.querySelector('[data-testid="m-btn-finish"]')!.getBoundingClientRect();
                const boxes = [...tools.querySelectorAll('button')].map((b) => ({
                    name: b.textContent!.trim(), r: b.getBoundingClientRect(), cut: b.scrollWidth > b.clientWidth + 1,
                }));
                return {
                    scrolls: tools.scrollWidth > tools.clientWidth + 1,
                    under: boxes.filter(({r}) => r.top < finish.bottom).map((b) => b.name),
                    small: boxes.filter(({r}) => r.width < 44 || r.height < 44).map((b) => b.name),
                    off: boxes.filter(({r}) => r.left < 0 || r.right > innerWidth || r.bottom > innerHeight).map((b) => b.name),
                    cut: boxes.filter((b) => b.cut).map((b) => b.name),
                };
            });
            expect(bar, locale).toEqual({scrolls: false, under: [], small: [], off: [], cut: []});
            await ctx.close();
        }
    });

    test('15.5 The page is drawn sharp for the phone\'s pixel density', async ({page}) => {
        await openPdf(page, 1);
        const expected = Math.min(await page.evaluate(() => devicePixelRatio), 2);
        await expect.poll(async () => {
            const box = await canvasBox(page);
            return box.cssWidth > 300 ? box.pixelWidth / box.cssWidth : 0;
        }).toBeGreaterThan(expected - 0.05);
    });
});
