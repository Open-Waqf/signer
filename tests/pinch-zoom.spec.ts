// pinch-zoom.spec.ts: two fingers zoom the page; one finger still moves an item.
import {expect, test, type CDPSession, type Page} from '@playwright/test';

const pageBox = async (page: Page) => (await page.getByTestId('page-container').boundingBox())!;
const scale = (page: Page) => page.locator('pdf-workspace').evaluate((el: any) => el.scale as number);

async function open(page: Page) {
    await page.goto('/');
    await page.getByTestId('btn-sample').click();
    await expect(page.getByTestId('btn-exit')).toBeVisible();
    // The page is first fitted to the phone; a pinch before that would be undone by it.
    await expect.poll(() => scale(page)).toBeLessThan(0.5);
    await page.waitForTimeout(300);
    return page.context().newCDPSession(page);
}

/** Two fingers around (x, y), from `from` to `to` pixels apart. */
async function pinch(cdp: CDPSession, x: number, y: number, from: number, to: number) {
    const points = (d: number) => [{x: x - d / 2, y, id: 0}, {x: x + d / 2, y, id: 1}];
    await cdp.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [points(from)[0]]});
    await cdp.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: points(from)});
    for (let i = 1; i <= 8; i++) {
        await cdp.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: points(from + (to - from) * i / 8)});
    }
    await cdp.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
}

test.describe('35. Pinch zoom @phone', () => {
    test('35.1 Two fingers zoom in around the point between them, and back out @rtl', async ({page}) => {
        const cdp = await open(page);
        const before = await pageBox(page);
        const startScale = await scale(page);
        const at = {x: before.x + before.width * 0.5, y: before.y + before.height * 0.4};
        await pinch(cdp, at.x, at.y, 80, 200);
        await page.waitForTimeout(600);
        const after = await pageBox(page);
        expect(await scale(page) / startScale).toBeCloseTo(2.5, 1);
        expect(after.width / before.width).toBeCloseTo(2.5, 1);
        // The same point of the page is still under the fingers.
        expect(Math.abs((at.x - after.x) / after.width - 0.5)).toBeLessThan(0.02);
        expect(Math.abs((at.y - after.y) / after.height - 0.4)).toBeLessThan(0.02);

        await pinch(cdp, at.x, at.y, 200, 80);
        await page.waitForTimeout(600);
        expect((await pageBox(page)).width / before.width).toBeCloseTo(1, 1);
    });

    test('35.2 The page is drawn sharp again after the zoom, and never past the limit', async ({page}) => {
        const cdp = await open(page);
        const box = await pageBox(page);
        for (let i = 0; i < 3; i++) await pinch(cdp, box.x + box.width / 2, box.y + 150, 60, 260);
        await page.waitForTimeout(900);
        expect(await scale(page)).toBe(2);
        const canvas = await page.locator('pdf-workspace #pdf-canvas').evaluate((c: HTMLCanvasElement) => ({
            drawn: c.width, shown: c.getBoundingClientRect().width,
        }));
        expect(canvas.drawn / canvas.shown).toBeGreaterThanOrEqual(1);
    });

    test('35.3 An item under the fingers does not move; one finger still drags it', async ({page}) => {
        const cdp = await open(page);
        await page.getByTestId('m-btn-add-date').click();
        const item = page.locator('pdf-workspace .draggable');
        const place = () => page.locator('pdf-workspace').evaluate((el: any) => {
            const {xPct, yPct} = el.annotations[0];
            return {xPct, yPct};
        });
        const first = await place();
        const box = (await item.boundingBox())!;
        // The first finger lands on the item, the second beside it.
        await pinch(cdp, box.x + box.width / 2 + 40, box.y + box.height / 2, 80, 160);
        await page.waitForTimeout(600);
        expect(await place()).toEqual(first);

        const now = (await item.boundingBox())!;
        const x = now.x + now.width / 2, y = now.y + now.height / 2;
        await cdp.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [{x, y}]});
        for (let i = 1; i <= 5; i++) await cdp.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: [{x: x - 6 * i, y: y + 8 * i}]});
        await cdp.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
        await page.waitForTimeout(200);
        const moved = (await item.boundingBox())!;
        expect(moved.y - now.y).toBeCloseTo(40, -1);
        expect(now.x - moved.x).toBeCloseTo(30, -1);
    });

    test('35.4 The minus button never makes the page larger', async ({page}) => {
        await open(page);
        const before = await scale(page); // fitted to the phone, below the usual lowest zoom
        expect(before).toBeLessThan(0.5);
        await page.getByTestId('m-btn-zoom-out').click();
        expect(await scale(page)).toBe(before);
    });
});
