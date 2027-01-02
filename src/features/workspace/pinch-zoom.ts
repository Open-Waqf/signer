// Two fingers on the page zoom it. While the fingers move, the page is only stretched (cheap,
// so it follows the fingers); when they lift, the new zoom is set and the page is drawn sharp.
// The point between the fingers stays under them.

export const MIN_ZOOM = 0.5;
/** Above this the page is not drawn any larger (see pixelsPerPoint). */
export const MAX_ZOOM = 2;

export interface PinchHost {
    viewport: HTMLElement;
    container: HTMLElement;
    scale: number;
    minZoom: number;
    /** A finger may already be dragging an item or waiting for a long press. */
    stopInteraction(): void;
    /** Set the new zoom and draw the page; the page has its new size when this returns. */
    applyZoom(scale: number): void;
}

type Point = {x: number; y: number};

const middle = (t: TouchList): Point => ({x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2});
const distance = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);

export class PinchZoom {
    private start: {distance: number; middle: Point; scale: number; focus: Point} | null = null;
    private ratio = 1;
    private now: Point = {x: 0, y: 0};

    constructor(private host: PinchHost) {}

    /** True when the two fingers start a zoom. */
    begin(e: TouchEvent): boolean {
        if (e.touches.length !== 2 || distance(e.touches) < 1) return false;
        this.host.stopInteraction();
        const page = this.host.container.getBoundingClientRect();
        const at = middle(e.touches);
        this.start = {
            distance: distance(e.touches),
            middle: at,
            scale: this.host.scale,
            // Which point of the page is between the fingers, as a share of the page.
            focus: {x: (at.x - page.left) / page.width, y: (at.y - page.top) / page.height},
        };
        this.ratio = 1;
        this.now = at;
        const style = this.host.container.style;
        style.transition = 'none';
        style.transformOrigin = `${this.start.focus.x * 100}% ${this.start.focus.y * 100}%`;
        return true;
    }

    /** True while a zoom is going on: nothing else may use the move. */
    move(e: TouchEvent): boolean {
        if (!this.start) return false;
        if (e.touches.length < 2) return true;
        const wanted = this.start.scale * distance(e.touches) / this.start.distance;
        this.ratio = Math.max(this.host.minZoom, Math.min(MAX_ZOOM, wanted)) / this.start.scale;
        this.now = middle(e.touches);
        const dx = this.now.x - this.start.middle.x;
        const dy = this.now.y - this.start.middle.y;
        this.host.container.style.transform = `translate(${dx}px, ${dy}px) scale(${this.ratio})`;
        return true;
    }

    end() {
        if (!this.start) return;
        const {scale, focus} = this.start;
        this.start = null;
        const {container, viewport} = this.host;
        container.style.transform = '';
        container.style.transformOrigin = '';
        if (this.ratio !== 1) this.host.applyZoom(scale * this.ratio);
        const page = container.getBoundingClientRect();
        viewport.scrollLeft += page.left + focus.x * page.width - this.now.x;
        viewport.scrollTop += page.top + focus.y * page.height - this.now.y;
        container.style.transition = '';
    }
}
