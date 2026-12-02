// pen-ink.spec.ts: drawn signatures look like real pen ink (Dec 2026).
import {expect, test, type Page} from '@playwright/test';
import {savedInkColor, strokeWidths, type PenPoint} from '../src/domain/pen-stroke';

import {tid} from './support/ui';

const line = (n: number, msPerPoint: number, step = 10): PenPoint[] =>
    Array.from({length: n}, (_, i) => ({x: i * step, y: 0, t: i * msPerPoint}));
const middle = (w: number[]) => w[Math.floor(w.length / 2)];

test('29.1 Width rules: fast is thinner than slow, ends narrow, a stylus uses pressure', () => {
    const slow = strokeWidths(line(20, 40), 10);  // 0.25 px/ms
    const fast = strokeWidths(line(20, 3), 10);   // 3.3 px/ms
    expect(middle(fast)).toBeLessThan(middle(slow) * 0.7);
    expect(slow[0]).toBeLessThan(middle(slow) * 0.6);
    expect(slow[slow.length - 1]).toBeLessThan(middle(slow) * 0.6);
    // While the pen is still down the end is not narrowed yet.
    const live = strokeWidths(line(20, 40), 10, 1, false);
    expect(live[live.length - 1]).toBeCloseTo(middle(live), 0);
    const light = strokeWidths(line(20, 40).map((p) => ({...p, pressure: 0.2})), 10);
    const heavy = strokeWidths(line(20, 40).map((p) => ({...p, pressure: 0.9})), 10);
    expect(middle(heavy)).toBeGreaterThan(middle(light) * 1.5);
});

test('29.2 Ink colours: old saved choices keep their ink, in the new shade', () => {
    expect(savedInkColor('#1447e6')).toBe('#1d3b8f');
    expect(savedInkColor('#1a1a2e')).toBe('#1f2230');
    expect(savedInkColor(null)).toBe('#1f2230');
    expect(savedInkColor('#123456')).toBe('#1f2230'); // unknown: the default ink
});

async function openPad(page: Page) {
    await page.goto('/');
    await page.getByTestId('btn-sample').click();
    await expect(page.getByTestId('btn-exit')).toBeVisible();
    await tid(page, 'btn-add-sig').click();
    await expect(page.getByTestId('signature-pad')).toBeVisible();
    await page.getByTestId('btn-sig-draw').click();
    await page.getByTestId('btn-clear-sig').click();
}

/** Ink thickness (in canvas pixels) of the stroke at a column, a fraction across the pad. */
const thicknessAt = (page: Page, frac: number) => page.getByTestId('signature-pad').evaluate((c: HTMLCanvasElement, f) => {
    const {data, width, height} = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
    const x = Math.round(width * f);
    let n = 0;
    for (let y = 0; y < height; y++) if (data[(y * width + x) * 4 + 3] > 128) n++;
    return n;
}, frac);

async function stroke(page: Page, msPerStep: number) {
    const box = (await page.getByTestId('signature-pad').boundingBox())!;
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width * 0.1, y);
    await page.mouse.down();
    for (let i = 1; i <= 24; i++) {
        await page.mouse.move(box.x + box.width * (0.1 + 0.8 * i / 24), y);
        if (msPerStep) await page.waitForTimeout(msPerStep);
    }
    await page.mouse.up();
}

test.describe('29. Pen ink @phone', () => {
    test('29.3 On the pad a slow stroke is thicker than a fast one, and its end narrows', async ({page}) => {
        await openPad(page);
        await stroke(page, 60);
        const slowMid = await thicknessAt(page, 0.5);
        const slowEnd = await thicknessAt(page, 0.885);
        expect(slowMid).toBeGreaterThan(0);
        expect(slowEnd).toBeLessThan(slowMid);

        await page.getByTestId('btn-clear-sig').click();
        await stroke(page, 0);
        const fastMid = await thicknessAt(page, 0.5);
        expect(fastMid).toBeGreaterThan(0);
        expect(fastMid).toBeLessThan(slowMid);
    });

    test('29.4 In the saved PDF, placed items blend with the page like ink (multiply)', async ({page}) => {
        await page.goto('/');
        await page.getByTestId('btn-sample').click();
        await expect(page.getByTestId('btn-exit')).toBeVisible();
        await tid(page, 'btn-add-date').click();
        const download = page.waitForEvent('download');
        await tid(page, 'btn-save').click();
        const stream = await (await download).createReadStream();
        const chunks: Buffer[] = [];
        for await (const c of stream) chunks.push(c as Buffer);
        expect(Buffer.concat(chunks).toString('latin1')).toMatch(/\/BM\s*\/Multiply/);
    });
});
