import {normalizeForHash} from './normalize-for-hash';

self.onmessage = async (event: MessageEvent) => {
    const {id, type, data} = event.data;

    try {
        if (type === 'CALCULATE_SHA256') {
            const hash = await calculateSHA256(data);
            self.postMessage({id, hash});
        } else if (type === 'CALCULATE_DETERMINISTIC_HASH') {
            const hash = await calculateDeterministicHashIgnoringSubject(data);
            self.postMessage({id, hash});
        }
    } catch (error: any) {
        self.postMessage({id, error: error?.message || 'Unknown worker error'});
    }
};

async function calculateSHA256(data: Uint8Array): Promise<string> {
    const hashBuffer = await crypto.subtle.digest('SHA-256', data as any);
    return Array.from(new Uint8Array(hashBuffer))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
}

async function calculateDeterministicHashIgnoringSubject(fileData: Uint8Array): Promise<string> {
    return calculateSHA256(await normalizeForHash(fileData));
}
