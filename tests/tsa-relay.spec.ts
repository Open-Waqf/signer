import {expect, test} from '@playwright/test';
import {getTimestampProof} from '../src/lib/tsa-service';
import {handleTsaRelayRequest} from '../workers/tsa-relay/src/index';

test('tsa relay health endpoint returns ok', async () => {
    const request = new Request('https://tsa.open-waqf.org/api/tsa/health', {method: 'GET'});
    const response = await handleTsaRelayRequest(request, {});
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ok: true, service: 'tsa-relay'});
});

test('tsa relay forwards query bytes and returns timestamp reply', async () => {
    const upstreamReply = new Uint8Array([0x30, 0x03, 0x02, 0x01, 0x00]);
    const originalFetch = globalThis.fetch;
    let calledUrl = '';
    let calledMethod = '';
    let calledBodyLength = 0;
    try {
        globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
            calledUrl = String(url);
            calledMethod = String(init?.method || '');
            calledBodyLength = new Uint8Array(init?.body as ArrayBufferLike).length;
            return new Response(upstreamReply, {status: 200, headers: {'content-type': 'application/timestamp-reply'}});
        }) as typeof fetch;

        const reqBytes = new Uint8Array([0x30, 0x03, 0x02, 0x01, 0x01]);
        const request = new Request('https://sign.open-waqf.org/api/tsa', {
            method: 'POST',
            headers: {'content-type': 'application/timestamp-query'},
            body: reqBytes,
        });
        const response = await handleTsaRelayRequest(request, {});
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toBe('application/timestamp-reply');
        expect(calledUrl).toContain('freetsa.org/tsr');
        expect(calledMethod).toBe('POST');
        expect(calledBodyLength).toBe(5);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('tsa relay rejects unsupported content type', async () => {
    const request = new Request('https://sign.open-waqf.org/api/tsa', {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify({bad: true}),
    });
    const response = await handleTsaRelayRequest(request, {});
    expect(response.status).toBe(415);
});

test('tsa relay maps upstream timeout to 504', async () => {
    const originalFetch = globalThis.fetch;
    try {
        globalThis.fetch = (async () => {
            const err = new Error('aborted');
            (err as any).name = 'AbortError';
            throw err;
        }) as typeof fetch;
        const request = new Request('https://sign.open-waqf.org/api/tsa', {
            method: 'POST',
            headers: {'content-type': 'application/timestamp-query'},
            body: new Uint8Array([0x30, 0x03, 0x02, 0x01, 0x01]),
        });
        const response = await handleTsaRelayRequest(request, {});
        expect(response.status).toBe(504);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('tsa relay allows the Android app (https://localhost) as well as the website', async () => {
    const env = {ALLOWED_ORIGIN: 'https://sign.open-waqf.org,https://localhost'};
    for (const origin of ['https://sign.open-waqf.org', 'https://localhost']) {
        const request = new Request('https://tsa.open-waqf.org/api/tsa', {
            method: 'OPTIONS',
            headers: {Origin: origin, 'Access-Control-Request-Method': 'POST'},
        });
        const response = await handleTsaRelayRequest(request, env);
        expect(response.status).toBe(204);
        expect(response.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    }
    // Without settings, the built-in default allows both too.
    const fromApp = new Request('https://tsa.open-waqf.org/api/tsa', {method: 'OPTIONS', headers: {Origin: 'https://localhost'}});
    expect((await handleTsaRelayRequest(fromApp, {})).headers.get('Access-Control-Allow-Origin')).toBe('https://localhost');
});

test('tsa relay never echoes an origin that is not allowed', async () => {
    const request = new Request('https://tsa.open-waqf.org/api/tsa', {
        method: 'OPTIONS',
        headers: {Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST'},
    });
    const response = await handleTsaRelayRequest(request, {ALLOWED_ORIGIN: 'https://sign.open-waqf.org,https://localhost'});
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://sign.open-waqf.org');
});

test('tsa relay accepts what the app really sends, and nothing else', async () => {
    // The app's own request, taken from its code (not a hand-made one).
    let sent = new Uint8Array();
    await getTimestampProof('ab'.repeat(32), {
        isOnline: async () => true,
        fetchImpl: (async (_url: any, init: any) => {
            sent = new Uint8Array(await (init.body as Blob).arrayBuffer());
            return {ok: false, status: 500, arrayBuffer: async () => new ArrayBuffer(0)};
        }) as any,
    } as any);
    expect(sent.length).toBeGreaterThan(30);

    let forwarded = 0;
    const originalFetch = globalThis.fetch;
    const post = (body: Uint8Array) => handleTsaRelayRequest(new Request('https://tsa.open-waqf.org/api/tsa', {
        method: 'POST', headers: {'content-type': 'application/timestamp-query'}, body: body as any,
    }), {});
    try {
        globalThis.fetch = (async () => { forwarded++; return new Response(new Uint8Array([0x30, 0]), {status: 200}); }) as any;
        expect((await post(sent)).status).toBe(200);
        expect(forwarded).toBe(1);
        for (const bad of [new TextEncoder().encode('hello world'), new Uint8Array([0x30]), new Uint8Array(2000).fill(0x30), new Uint8Array([0x30, 0x03, 0x02, 0x01, 0x05])]) {
            expect((await post(bad)).status).toBe(400);
        }
        expect(forwarded, 'bad requests never reach FreeTSA').toBe(1);
    } finally {
        globalThis.fetch = originalFetch;
    }
});
