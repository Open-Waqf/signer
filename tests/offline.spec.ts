// offline.spec.ts: the installed website opens without a network, on every address the app
// uses. Needs the service worker, so it runs only against the production build
// (npm run test:build, and CI).
import {expect, test} from '@playwright/test';

test.describe('30. Offline @phone', () => {
    test.skip(!process.env.TEST_BUILD, 'the service worker exists only in the production build');

    test('30.1 Offline, the app opens on /, a language address and a verify link', async ({page, context}) => {
        await page.goto('/');
        await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
        await page.reload(); // now served by the service worker
        await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
        await context.setOffline(true);
        for (const address of ['/', '/?lang=ar', '/?id=ABC123DEF456', '/?utm_source=x&lang=fr']) {
            await page.goto(address);
            await expect(page.locator('app-root'), address).toBeAttached();
            await expect(page.getByTestId('logo-img'), address).toBeVisible();
        }
        await page.goto('/?lang=en');
        await page.getByTestId('btn-sample').click();
        await expect(page.getByTestId('btn-exit')).toBeVisible();
        await context.setOffline(false);
    });
});
