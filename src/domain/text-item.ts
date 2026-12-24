// text-item.ts: the size and colour rules for dates and text, shared by the screen and the
// saved PDF, so both always show the same.

/** Points in the PDF for one unit of an item's fontSize (12 -> 9 pt, 16 -> 12 pt). */
export const TEXT_PT = 0.75;
/** New dates and text: 16 -> 12 pt, normal contract text. (Items without a size are 12.) */
export const NEW_TEXT_SIZE = 16;
/** Line height, as a multiple of the font size (textToImage draws the same box). */
export const TEXT_LINE = 1.5;

/** Too light to survive blending into white paper (white, pale yellow, ...). */
export function isLightColor(hex: string | undefined): boolean {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex ?? '');
    if (!m) return false;
    const [r, g, b] = m.slice(1).map((v) => parseInt(v, 16) / 255);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.6;
}
