// file-name.ts: a safe, readable PDF name from whatever another app hands over.

const FALLBACK = 'Shared_Document.pdf';
/** main-activity adds the real file name (asked from Android) after this mark. */
export const NAME_MARK = '#owq-name=';

/**
 * Keep the last part of a path, drop storage ids ("primary:Download/contract.pdf"), and
 * replace what a file name cannot hold. Always ends in ".pdf" and is never empty.
 */
export function safePdfName(raw: string | null | undefined, fallback = FALLBACK): string {
    let name = (raw ?? '').split(/[\\/]/).pop() ?? '';
    name = name.replace(/^(primary|raw|msf|document|file|home|[0-9A-F]{4}-[0-9A-F]{4}):/i, '');
    // eslint-disable-next-line no-control-regex
    name = name.replace(/[\u0000-\u001f\u007f:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim();
    const base = name.replace(/\.pdf$/i, '').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 120).trim();
    return base.replace(/_/g, '') ? `${base}.pdf` : fallback;
}

/** Split an incoming Android address into the address to read and the name to show. */
export function parseIncomingUrl(incoming: string): {url: string; name: string} {
    const at = incoming.indexOf(NAME_MARK);
    const url = at >= 0 ? incoming.slice(0, at) : incoming;
    const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
    if (at >= 0) return {url, name: safePdfName(decode(incoming.slice(at + NAME_MARK.length)))};
    // No name from Android: the address itself, only when it clearly ends in a PDF name.
    const last = decode(url.split('?')[0].split('/').pop() ?? '');
    return {url, name: /\.pdf$/i.test(last) ? safePdfName(last) : FALLBACK};
}
