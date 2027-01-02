// editor-details.spec.ts: turning the phone, deleting stamps, the code window, the keyboard and
// small items in the editor.
import {expect, test, type Page} from '@playwright/test';
import {runHandoverCheck} from '../src/features/workspace/handover-workflow';
import {tid} from './support/ui';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const workspace = (page: Page) => page.locator('pdf-workspace');
const items = (page: Page) => page.locator('pdf-workspace .draggable');

async function openSample(page: Page) {
    await page.goto('/');
    await page.getByTestId('btn-sample').click();
    await expect(page.getByTestId('btn-exit')).toBeVisible();
    await page.waitForTimeout(400);
}

/** How wide the ink on the pad is, as a share of the pad. */
const inkWidth = (page: Page) => page.getByTestId('signature-pad').evaluate((el) => {
    const pad = el as HTMLCanvasElement;
    const {data, width} = pad.getContext('2d')!.getImageData(0, 0, pad.width, pad.height);
    let min = width, max = 0;
    for (let i = 3; i < data.length; i += 4) {
        if (data[i] < 60) continue;
        const x = ((i - 3) / 4) % width;
        min = Math.min(min, x);
        max = Math.max(max, x);
    }
    return (max - min) / width;
});

test('37.1 Turning the phone back and forth does not shrink a drawn signature @phone', async ({page}) => {
    await page.setViewportSize({width: 360, height: 740});
    await openSample(page);
    await page.getByTestId('m-btn-add-sig').click();
    const pad = (await page.getByTestId('signature-pad').boundingBox())!;
    await page.mouse.move(pad.x + 30, pad.y + pad.height * 0.6);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(pad.x + 30 + i * 25, pad.y + pad.height * (i % 2 ? 0.3 : 0.6), {steps: 3});
    await page.mouse.up();
    const before = await inkWidth(page);
    expect(before).toBeGreaterThan(0.3);
    for (let i = 0; i < 2; i++) {
        await page.setViewportSize({width: 740, height: 340});
        await page.waitForTimeout(400);
        await page.setViewportSize({width: 360, height: 740});
        await page.waitForTimeout(400);
    }
    expect(await inkWidth(page) / before).toBeCloseTo(1, 1);
});

test('37.2 A small tablet turned upright fits the page to the screen', async ({page}) => {
    await page.setViewportSize({width: 1133, height: 744});
    await openSample(page);
    await page.setViewportSize({width: 744, height: 1133});
    await page.waitForTimeout(700);
    const box = (await page.getByTestId('page-container').boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(744);
});

test('37.3 The right code on a broken signer history is not called a wrong code', async ({page}) => {
    const result = await runHandoverCheck({
        handoverInput: '123456',
        loadedBytes: new Uint8Array([1]),
        signaturesChain: [{} as any],
        detectedRefId: 'ABC',
        deps: {
            getFileHash: async () => 'a'.repeat(64),
            getSixDigitCode: () => '123456',
            verifySignatureChain: async () => ({valid: false}),
        },
    });
    expect(result.validationMessageKey).toBe('handoverChainFailMsg');

    await openSample(page);
    await workspace(page).evaluate((el: any) => {
        el.detectedRefId = 'ABC';
        el.showHandoverModal = true;
        el.handoverHashInput = '000000';
    });
    await page.getByTestId('btn-verify-handover').click();
    await expect(page.getByTestId('handover-fail')).toContainText('The code does not match');
    // The check itself breaks: the code is not to blame.
    await workspace(page).evaluate((el: any) => { el.signaturesChain = null; el.loadedBytes = {}; });
    await page.getByTestId('btn-verify-handover').click();
    await expect(page.getByTestId('handover-fail')).toContainText('Could not check the code');
});

test.describe('37.4 Two saved stamps', () => {
    test.beforeEach(async ({page}) => {
        await openSample(page);
        await tid(page, 'btn-add-stamp').click();
        await workspace(page).evaluate((el: any, png) => {
            el.stampPresets = [{id: 'a', name: 'A', dataURL: png}, {id: 'b', name: 'B', dataURL: png}];
        }, PNG);
        await page.getByTestId('btn-delete-stamp-preset-a').click();
        await expect(page.getByTestId('stamp-preset-a')).toContainText('Tap again to delete');
    });

    test('a tap on the other stamp cancels the question, and the next tap adds it', async ({page}) => {
        await page.getByTestId('stamp-preset-b').click();
        await expect(page.getByTestId('stamp-preset-a')).not.toContainText('Tap again', {timeout: 1000});
        await expect(items(page)).toHaveCount(0);
        await page.getByTestId('stamp-preset-b').click();
        await expect(items(page)).toHaveCount(1);
    });

    test('a tap on the empty part of the window cancels the question', async ({page}) => {
        await page.locator('#stamp-library-title').click();
        await expect(page.getByTestId('stamp-preset-a')).not.toContainText('Tap again', {timeout: 1000});
    });

    test('Enter on the asking stamp never adds it to the page', async ({page}) => {
        await page.getByTestId('stamp-preset-a').press('Enter');
        await page.waitForTimeout(300);
        await expect(items(page)).toHaveCount(0);
    });
});

test('37.5 Tab moves through the list of items and out of it @desktop', async ({page}) => {
    await openSample(page);
    await page.getByTestId('btn-add-date').click();
    await page.getByTestId('btn-add-date').click();
    const rows = page.getByTestId('item-row');
    if (!(await rows.count())) await page.getByTestId('btn-toggle-annotations').click();
    await rows.first().focus();
    await page.keyboard.press('Tab');
    await expect(rows.nth(1)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(rows.nth(1)).not.toBeFocused();
});

test('37.6 The smallest item can still be moved, not only resized @phone', async ({page}) => {
    await page.setViewportSize({width: 360, height: 740});
    await openSample(page);
    await workspace(page).evaluate((el: any, png) => {
        el.annotations = [{id: 'one', type: 'initials', page: 0, xPct: 0.5, yPct: 0.4, widthPct: 0.05, aspectRatio: 1, data: png}];
        el.selectedIds = ['one'];
    }, PNG);
    await page.waitForTimeout(200);
    const box = (await items(page).boundingBox())!;
    const hit = await workspace(page).evaluate((el, p) =>
        el.shadowRoot!.elementFromPoint(p.x, p.y)?.className ?? '', {x: box.x + 5, y: box.y + 5});
    expect(hit).toContain('draggable');
});

test('37.7 A screen reader hears the date itself, not "Text"', async ({page}) => {
    await openSample(page);
    await tid(page, 'btn-add-date').click();
    await expect(items(page)).toHaveAttribute('aria-label', /\d{2}\/\d{2}\/\d{4}/);
});
