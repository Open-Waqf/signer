// old-webview.spec.ts: an Android phone whose WebView is too old gets a page that says what to
// update, not a blank screen. "Too old" is faked by removing what pdf.js needs.
import {expect, test, type Page} from '@playwright/test';
import {fakeAndroid} from './support/native-fake';

const tooOld = (page: Page) => page.addInitScript(() => { delete (Promise as any).withResolvers; });
const ua = (android: number) =>
    `Mozilla/5.0 (Linux; Android ${android}; Phone; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/100.0.0.0 Mobile Safari/537.36`;

for (const [locale, title, dir] of [
    ['en', 'This phone needs an update to use Open Signer', 'ltr'],
    ['ar', 'يحتاج هذا الهاتف إلى تحديث لفتح الموقّع المفتوح', 'rtl'],
    ['fr', 'Ce téléphone a besoin d\'une mise à jour pour ouvrir Open Signer', 'ltr'],
    ['es', 'Este teléfono necesita una actualización para abrir Open Signer', 'ltr'],
    ['it', 'Questo telefono ha bisogno di un aggiornamento per aprire Open Signer', 'ltr'],
] as const) {
    test.describe(() => {
        test.use({locale, userAgent: ua(14), viewport: {width: 320, height: 568}});
        test(`34.1 Too old a WebView (${locale}): the page says what to update @phone`, async ({page}) => {
            await fakeAndroid(page);
            await tooOld(page);
            await page.goto('/');
            await expect(page.getByRole('heading')).toHaveText(title);
            await expect(page.locator('html')).toHaveAttribute('dir', dir);
            await expect(page.locator('#old-webview p')).toContainText('Android System WebView');
            await expect(page.getByRole('link')).toHaveAttribute('href', /id=com\.google\.android\.webview$/);
            await expect(page.locator('app-root')).toHaveCount(0);
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
        });
    });
}

test.describe(() => {
    test.use({userAgent: ua(8)});
    test('34.2 On Android 7 to 9 the WebView is a part of Chrome, so the page names Chrome @phone', async ({page}) => {
        await fakeAndroid(page);
        await tooOld(page);
        await page.goto('/');
        await expect(page.locator('#old-webview p')).toContainText('Google Chrome');
        await expect(page.getByRole('link')).toHaveAttribute('href', /id=com\.android\.chrome$/);
    });
});

test('34.3 The page stays away from an up-to-date phone and from the website @phone', async ({page}) => {
    await fakeAndroid(page);
    await page.goto('/');
    await expect(page.getByTestId('btn-select-file')).toBeVisible();
    await expect(page.locator('#old-webview')).toHaveCount(0);
});

test('34.4 The website never speaks of a WebView @phone', async ({page}) => {
    await tooOld(page);
    await page.goto('/');
    await expect(page.getByTestId('btn-select-file')).toBeVisible();
    await expect(page.locator('#old-webview')).toHaveCount(0);
});
