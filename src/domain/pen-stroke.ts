// pen-stroke.ts: make a finger-drawn stroke look like a real pen line.
// A real pen line is thinner where the hand moves fast, thicker where it slows down,
// and narrows where the pen lands and lifts. A stylus that reports pressure uses that.

export type PenPoint = {
    x: number;
    y: number;
    /** Time in ms (PointerEvent.timeStamp). */
    t: number;
    /** 0..1 from a stylus; undefined for a finger or mouse. */
    pressure?: number;
};

const MIN = 0.45;
const MAX = 1.4;
const TAPER_POINTS = 4;

/**
 * Width at each point, as a multiple of `base` (the normal pen width).
 * `scale` turns canvas pixels into screen pixels, so speed means the same on any screen.
 * `taperEnd` narrows the last points too (false while the pen is still down).
 */
export function strokeWidths(points: PenPoint[], base: number, scale = 1, taperEnd = true): number[] {
    const widths: number[] = [];
    let smooth = 1;
    for (let i = 0; i < points.length; i++) {
        const p = points[i];
        let target: number;
        if (p.pressure !== undefined && p.pressure > 0 && p.pressure !== 0.5) {
            target = 0.35 + 1.1 * p.pressure; // a stylus: pressure decides
        } else if (i === 0) {
            target = 1;
        } else {
            const prev = points[i - 1];
            const dist = Math.hypot(p.x - prev.x, p.y - prev.y) / scale;
            const dt = Math.max(1, p.t - prev.t);
            const speed = dist / dt; // screen px per ms; 0.3 is slow, 3 is fast
            target = 1.35 - 0.3 * speed;
        }
        target = Math.min(MAX, Math.max(MIN, target));
        // Follow the target smoothly, so the line never jumps in width.
        smooth = i === 0 ? target : smooth * 0.7 + target * 0.3;
        let w = smooth;
        const fromStart = (i + 1) / TAPER_POINTS;
        const fromEnd = (points.length - i) / TAPER_POINTS;
        w *= Math.min(1, 0.35 + 0.65 * Math.min(1, fromStart));
        if (taperEnd) w *= Math.min(1, 0.35 + 0.65 * Math.min(1, fromEnd));
        widths.push(w * base);
    }
    return widths;
}

/** The default ink (Dark). The pad's four inks are the values of OLD_INK below. */
const INK_DEFAULT = '#1f2230';

// A colour chosen before Dec 2026 is kept as the same ink, in its new shade.
const OLD_INK: Record<string, string> = {
    '#1a1a2e': '#1f2230',
    '#1447e6': '#1d3b8f',
    '#c0392b': '#a8262e',
    '#1e8449': '#1f6b3a',
};

export function savedInkColor(stored: string | null): string {
    if (!stored) return INK_DEFAULT;
    const value = OLD_INK[stored] ?? stored;
    return Object.values(OLD_INK).includes(value) ? value : INK_DEFAULT;
}
