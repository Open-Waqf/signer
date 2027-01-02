// touch-layout.spec.ts: everything a finger needs is on screen, large enough and readable, on
// a small phone, a common phone and a phone held sideways, in every language.
import {expect, test, type Page} from '@playwright/test';

const LANGS = ['en', 'ar', 'fr', 'es', 'it'];
const SIZES = [[320, 568], [360, 740], [740, 340]] as const;

async function openSample(page: Page, lang = 'en') {
    await page.goto(`/?lang=${lang}`);
    await page.getByTestId('btn-sample').click();
    await expect(page.getByTestId('btn-exit')).toBeVisible();
    await page.waitForTimeout(400);
}

/** Buttons that are off the screen, under 44 px, or narrower than their words. */
const problems = (page: Page) => page.locator('pdf-workspace').evaluate((el) => {
    const found: string[] = [];
    for (const b of el.shadowRoot!.querySelectorAll<HTMLElement>('button, select')) {
        const r = b.getBoundingClientRect();
        if (!r.width || !r.height || getComputedStyle(b).visibility === 'hidden' || b.closest('owq-modal')) continue;
        const name = b.dataset.testid || b.textContent!.trim();
        if (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1) found.push(`${name}: off screen`);
        // The item bar's own buttons may be 40 px wide, so that six fit beside each other.
        if (r.height < 43.5 || r.width < (b.closest('.style-popup') ? 39.5 : 43.5)) found.push(`${name}: ${Math.round(r.width)}x${Math.round(r.height)}`);
        for (const span of b.querySelectorAll('span')) {
            const words = document.createRange();
            words.selectNodeContents(span);
            const w = words.getBoundingClientRect();
            if (w.left < r.left - 1 || w.right > r.right + 1) found.push(`${name}: words wider than the button`);
        }
    }
    return found;
});

for (const lang of LANGS) {
    test(`36.1 The editor fits a finger and the screen, upright and sideways (${lang}) @phone`, async ({page}) => {
        for (const [width, height] of SIZES) {
            await page.setViewportSize({width, height});
            await page.goto('/');
            await page.evaluate(() => localStorage.clear()); // the app remembers "all tools"
            await openSample(page, lang);
            expect(await problems(page), `${width}x${height}`).toEqual([]);
            await page.getByTestId('m-btn-toggle-advanced').click();
            await page.getByTestId('m-btn-toggle-audit').click(); // the fifth tool of the short row
            await page.getByTestId('m-btn-add-date').click();
            await page.waitForTimeout(200);
            expect(await problems(page), `${width}x${height}, all tools and a date`).toEqual([]);
        }
    });
}

test('36.2 The bar of a date stays in one row on a 360 px phone @phone', async ({page}) => {
    await page.setViewportSize({width: 360, height: 740});
    for (const lang of LANGS) {
        await openSample(page, lang);
        await page.getByTestId('m-btn-add-date').click();
        const bar = (await page.getByTestId('style-popup').boundingBox())!;
        expect(bar.height, lang).toBeLessThan(60);
    }
});

test('36.3 Sideways, the tools are beside the page and the signature window fits @phone', async ({page}) => {
    await page.setViewportSize({width: 740, height: 340});
    await openSample(page);
    const sheet = (await page.getByTestId('page-container').boundingBox())!;
    const tools = (await page.getByTestId('m-btn-add-sig').boundingBox())!;
    expect(tools.x >= sheet.x + sheet.width || tools.x + tools.width <= sheet.x).toBe(true);
    await page.getByTestId('m-btn-add-sig').click();
    await page.waitForTimeout(300);
    for (const id of ['signature-pad', 'btn-save-sig']) {
        const box = (await page.getByTestId(id).boundingBox())!;
        expect(box.y, id).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height, id).toBeLessThanOrEqual(340);
    }
});

test('36.8 Sideways, the fixed buttons of the signature window hide nothing @phone', async ({page}) => {
    await page.setViewportSize({width: 955, height: 432});
    await openSample(page, 'ar');
    await page.getByTestId('m-btn-add-sig').click();
    await page.getByTestId('btn-sig-type').click();
    await expect(page.getByTestId('input-typed-sig')).toHaveAttribute('dir', 'rtl'); // the hint is Arabic
    const box = async (id: string) => (await page.getByTestId(id).boundingBox())!;
    const clear = await box('btn-clear-sig');
    for (const id of ['btn-sig-font-script', 'btn-sig-font-ruqaa', 'btn-save-preset']) {
        const b = await box(id);
        expect(b.y + b.height, id).toBeLessThanOrEqual(clear.y + 1);
    }
    // On a lower screen the rows scroll, and none of them shows under Done.
    await page.setViewportSize({width: 740, height: 340});
    const done = await box('btn-save-sig');
    const under = await page.evaluate(([x, y]) => {
        let el = document.elementFromPoint(x, y);
        while (el?.shadowRoot?.elementFromPoint(x, y) && el.shadowRoot.elementFromPoint(x, y) !== el) el = el.shadowRoot.elementFromPoint(x, y);
        return el?.className;
    }, [done.x + done.width / 2, done.y + done.height + 5]);
    expect(under).toBe('actions');
});

test('36.4 Turning the phone fits the page again and keeps the items @phone', async ({page}) => {
    await page.setViewportSize({width: 360, height: 740});
    await openSample(page);
    await page.getByTestId('m-btn-add-date').click();
    for (const [width, height] of [[740, 340], [360, 740]]) {
        await page.setViewportSize({width, height});
        await page.waitForTimeout(700);
        const box = (await page.getByTestId('page-container').boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        await expect(page.locator('pdf-workspace .draggable')).toHaveCount(1);
    }
});

test('36.5 The list of items names them in the language of the app @phone', async ({page}) => {
    await openSample(page, 'ar');
    await page.locator('pdf-workspace').evaluate((el: any) => {
        el.annotations = [{id: 'one', type: 'signature', page: 0, xPct: 0.2, yPct: 0.3, widthPct: 0.25,
            data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='}];
    });
    await page.getByTestId('btn-toggle-annotations').click();
    await expect(page.locator('pdf-workspace .annotation-row')).toContainText('توقيع');
    await expect(page.locator('pdf-workspace .annotation-row')).not.toContainText(/signature/i);
    await page.getByTestId('btn-close-items').click();
    await expect(page.getByTestId('items-sheet')).toBeHidden();
    await expect(page.locator('pdf-workspace .draggable')).toHaveAttribute('aria-label', 'توقيع');
});

test('36.6 Every control uses the font of the app, not the one of the browser', async ({page}) => {
    await openSample(page);
    const other = await page.evaluate(() => {
        const body = getComputedStyle(document.body).fontFamily;
        const roots: ParentNode[] = [document];
        document.querySelectorAll('*').forEach((e) => e.shadowRoot && roots.push(e.shadowRoot));
        return roots.flatMap((r) => [...r.querySelectorAll('button, select, input, textarea')])
            .filter((e) => getComputedStyle(e).fontFamily !== body)
            .map((e) => (e as HTMLElement).dataset.testid || e.outerHTML.slice(0, 60));
    });
    expect(other).toEqual([]);
});

test('36.7 No promise the app cannot keep: nothing is called secure or verified', async () => {
    const {resources} = await import('../src/i18n/locales');
    const en = resources.en as Record<string, string>;
    const bad = Object.entries(en).filter(([, text]) => /\bsecure|100%|integrity verified|no servers/i.test(text));
    expect(bad).toEqual([]);
});
