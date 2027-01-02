// seo.spec.ts: what a search engine reads. The title says what the app does, and each
// language is a page of its own (its canonical address matches public/sitemap.xml).
import {expect, test} from '@playwright/test';

test('the home page names what the app does and is its own canonical page', async ({page}) => {
    await page.goto('/');
    await expect(page).toHaveTitle('Open Signer: sign a PDF free, offline, no account');
    await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', 'https://sign.open-waqf.org/');
    // The screen itself keeps the short name.
    await expect(page.getByRole('heading', {level: 1})).toHaveText('Open Signer');
});

for (const [lang, title] of [
    ['ar', /الموقّع المفتوح: وقّع ملف PDF مجاناً/],
    ['fr', /signer un PDF gratuitement, hors ligne, sans compte/],
    ['es', /firmar PDF gratis, sin registro/],
    ['it', /firma PDF gratis, offline/],
] as const) {
    test(`/?lang=${lang} is a page of its own in that language`, async ({page}) => {
        await page.goto(`/?lang=${lang}`);
        await expect(page.locator('html')).toHaveAttribute('lang', lang);
        await expect(page).toHaveTitle(title);
        await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', `https://sign.open-waqf.org/?lang=${lang}`);
    });
}

test('the sitemap lists the five language pages', async ({request}) => {
    const xml = await (await request.get('/sitemap.xml')).text();
    for (const loc of ['', '?lang=ar', '?lang=fr', '?lang=es', '?lang=it'])
        expect(xml).toContain(`<loc>https://sign.open-waqf.org/${loc}</loc>`);
});
