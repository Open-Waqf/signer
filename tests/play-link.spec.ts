// play-link.spec.ts: the website shows a Google Play link; the Android app and iPhones do not.
import {expect, test} from '@playwright/test';
import {PLAY_URL, showPlayLink} from '../src/lib/runtime-platform';
import {fakeAndroid} from './support/native-fake';

const UA = {
    android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
    windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
    mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
    iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    ipad: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
};
const nav = (userAgent: string, maxTouchPoints = 0) => ({userAgent, maxTouchPoints});

test('showPlayLink: shown on an Android browser and a computer, hidden in the app and on iPhone/iPad', () => {
    expect(showPlayLink(nav(UA.android, 5), false)).toBe(true);
    expect(showPlayLink(nav(UA.windows), false)).toBe(true);
    expect(showPlayLink(nav(UA.mac), false)).toBe(true);
    expect(showPlayLink(nav(UA.android, 5), true)).toBe(false);
    expect(showPlayLink(nav(UA.iphone, 5), false)).toBe(false);
    expect(showPlayLink(nav(UA.ipad, 5), false)).toBe(false);
    // An iPad that says "Macintosh": the touch screen gives it away.
    expect(showPlayLink(nav(UA.mac, 5), false)).toBe(false);
    expect(PLAY_URL).toBe('https://play.google.com/store/apps/details?id=org.openwaqf.signer');
});

test('the website shows the Google Play link on the home screen', async ({page}) => {
    await page.goto('/');
    await expect(page.getByTestId('link-play')).toHaveAttribute('href', PLAY_URL);
});

test('the Android app shows no Google Play link @phone', async ({page}) => {
    await fakeAndroid(page);
    await page.goto('/');
    await expect(page.getByTestId('btn-share-app')).toBeVisible();
    await expect(page.getByTestId('link-play')).toHaveCount(0);
});
