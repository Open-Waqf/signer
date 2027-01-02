import {css, html, LitElement} from 'lit';
import {customElement, property, query, state} from 'lit/decorators.js';
import {i18n} from '../lib/i18n-service';
import {ICONS} from '../lib/icons';
import {sharedStyles} from '../styles/shared-styles';
import {TranslationKey} from '../i18n/locales';
import {HapticService} from '../lib/haptic-service';
import type {DrawnSignaturePayload} from '../types';
import {savedInkColor, strokeWidths, type PenPoint} from '../domain/pen-stroke';
import {
    clearLastUsed,
    loadLastUsed,
    loadPresets as loadPresetsFromDb,
    persistLastUsed,
    updatePresets
} from '../lib/preset-store';
import './owq-modal';

// Real ink colours (a ballpoint blue, an ink black), not bright screen colours, so a
// printed signature looks written, not pasted.
const INK_COLORS: Array<{ value: string; labelKey: TranslationKey }> = [
    {value: '#1f2230', labelKey: 'inkDark'},
    {value: '#1d3b8f', labelKey: 'inkBlue'},
    {value: '#a8262e', labelKey: 'inkRed'},
    {value: '#1f6b3a', labelKey: 'inkGreen'},
];

// Typed signature: handwriting fonts bundled with the app (works offline), loaded only
// when Type is opened. Licences: public/fonts/OFL-*.txt.
const TYPE_FONTS: Array<{ id: string; family: string; file: string | null; sample: string }> = [
    {id: 'script', family: 'OWQ Script', file: 'fonts/DancingScript.ttf', sample: 'Aa'},
    {id: 'ruqaa', family: 'OWQ Ruqaa', file: 'fonts/ArefRuqaa-Regular.ttf', sample: 'أب'},
    {id: 'amiri', family: 'Amiri', file: null, sample: 'أب Aa'}, // already loaded by style.css
];
const fontLoads = new Map<string, Promise<void>>();

function loadTypeFont(font: (typeof TYPE_FONTS)[number]): Promise<void> {
    let pending = fontLoads.get(font.id);
    if (!pending) {
        pending = (async () => {
            if (font.file) {
                const url = new URL(font.file, new URL(import.meta.env.BASE_URL, window.location.href)).toString();
                const face = new FontFace(font.family, `url(${url})`);
                await face.load();
                document.fonts.add(face);
            } else {
                await document.fonts.load(`48px "${font.family}"`);
            }
        })().catch((e) => {
            fontLoads.delete(font.id); // try again next time
            console.warn('[OWQ] Could not load font', font.family, e);
        });
        fontLoads.set(font.id, pending);
    }
    return pending;
}

const hasArabic = (text: string) => /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/.test(text);

const MAX_PRESETS = 5;
const MIN_STROKE_DISTANCE = 6;

interface SignaturePreset {
    id: string;
    name: string;
    dataURL: string;
}

@customElement('signature-modal')
export class SignatureModal extends LitElement {
    @query('canvas') canvas!: HTMLCanvasElement;
    @property() mode: 'signature' | 'initials' = 'signature';
    @state() private inkColor = savedInkColor(localStorage.getItem('signer_ink_color'));
    @state() private presets: SignaturePreset[] = [];
    @state() private showSaveNameRow = false;
    @state() private saveNameValue = '';
    @state() private saveError = '';
    @state() private pendingDeleteId: string | null = null;
    private pendingDeleteTimer: number | null = null;

    private isDrawing = false;
    private ctx: CanvasRenderingContext2D | null = null;
    private points: PenPoint[] = [];
    private strokeBase: ImageData | null = null;
    /** Normal pen width in canvas pixels (set with the pad size). */
    private penBase = 12;
    private hasCommittedStroke = false;
    private _resizeHandler: (() => void) | null = null;
    private _pointerDownHandler: ((e: PointerEvent) => void) | null = null;
    private _pointerMoveHandler: ((e: PointerEvent) => void) | null = null;
    private _pointerUpHandler: ((e: PointerEvent) => void) | null = null;
    private _pointerCancelHandler: ((e: PointerEvent) => void) | null = null;
    private activePointerId: number | null = null;

    @state() private originalData: string | null = null;
    @state() private isDirty = false;

    /** Draw with a finger, or type the name in a handwriting font (step 5). */
    @state() private entryMode: 'draw' | 'type' = localStorage.getItem('signer_sig_input') === 'type' ? 'type' : 'draw';
    @state() private typedText = '';
    @state() private typedFont = localStorage.getItem('signer_sig_font') ?? (i18n.lang === 'ar' ? 'ruqaa' : 'script');
    private typedRenderToken = 0;

        static styles = [sharedStyles, css`
        canvas {
            border: 2px dashed var(--border, #e5e7eb);
            border-radius: 8px;
            touch-action: none;
            background: color-mix(in srgb, var(--bg-surface, #ffffff), #000 2%);
            width: 100%;
            height: auto;
            min-height: 180px;
            aspect-ratio: 2 / 1;
            display: block;
            cursor: crosshair;
            margin-bottom: 20px;
        }

        @media (max-width: 480px) {
            canvas {
                min-height: 140px;
            }
        }

        canvas.typed {
            cursor: default;
        }

        .input-mode {
            display: flex;
            gap: 8px;
            margin-bottom: 10px;
        }

        /* Compact, so Done stays on screen on phones in Type mode. */
        .input-mode .btn,
        .font-choice {
            flex: 1;
            min-height: 44px;
            padding: 6px 10px;
        }

        .input-mode .btn.active,
        .input-mode .btn.active:hover:not(:disabled),
        .font-choice.active,
        .font-choice.active:hover:not(:disabled) {
            border-color: var(--primary, #1d4ed8);
            color: var(--primary, #1d4ed8);
            background: color-mix(in srgb, var(--primary, #1d4ed8), transparent 92%);
        }

        .typed-input {
            margin-bottom: 8px;
            padding: 10px 14px;
        }

        .font-strip {
            display: flex;
            gap: 8px;
            margin-bottom: 10px;
        }

        .font-choice {
            font-size: 1.15rem;
            text-transform: none;
            white-space: nowrap;
        }

        .actions {
            display: grid;
            grid-template-columns: repeat(3, minmax(0, 1fr));
            gap: 10px;
            justify-content: stretch;
        }

        .color-strip {
            display: flex;
            gap: 6px;
            align-items: center;
            margin-bottom: 10px;
        }

        /* A 32 px ink dot inside a 44 px area to touch. */
        .color-swatch {
            width: 44px;
            height: 44px;
            display: grid;
            place-items: center;
            border: none;
            background: transparent;
            cursor: pointer;
            padding: 0;
            flex-shrink: 0;
        }

        .color-swatch::before {
            content: '';
            width: 32px;
            height: 32px;
            border-radius: 50%;
            background: var(--ink);
        }

        .color-swatch.selected::before {
            box-shadow: 0 0 0 2px var(--bg-surface, #fff), 0 0 0 4px var(--text-sub-strong, #4b5563);
        }

        .presets-section {
            margin-bottom: 10px;
        }

        .presets-label {
            font-size: 0.85rem;
            color: var(--text-sub, #6b7280);
            margin-bottom: 8px;
            text-align: start;
        }

        .presets-strip {
            display: flex;
            gap: 18px;
            flex-wrap: wrap;
            padding-top: 10px;
        }

        .preset-item {
            position: relative;
            cursor: pointer;
            border: 2px solid var(--border, #e5e7eb);
            border-radius: 6px;
            background: var(--bg-surface, #fff);
            padding: 0;
            width: 80px;
            height: 48px;
            overflow: visible;
            transition: border-color 0.15s;
        }

        .preset-item:hover {
            border-color: var(--primary, #1447e6);
            z-index: 10;
        }

        .preset-item img {
            width: 100%;
            height: 100%;
            object-fit: contain;
        }

        /* A small × to see, a 44 px area to touch. Always visible: hover does not exist on
           a phone, and a hidden button is hard to find anywhere. */
        .preset-delete {
            position: absolute;
            top: -18px;
            right: -18px;
            width: 44px;
            height: 44px;
            display: grid;
            place-items: center;
            padding: 0;
            border: none;
            background: transparent;
            cursor: pointer;
        }

        .preset-delete i {
            display: grid;
            place-items: center;
            width: 24px;
            height: 24px;
            border-radius: 50%;
            border: 1px solid #f5c2c2;
            background: var(--bg-surface, #fff);
            color: #dc2626;
            font-style: normal;
            font-size: 12px;
            line-height: 1;
        }

        .preset-item.asking {
            border-color: #dc2626;
        }

        .preset-ask {
            position: absolute;
            inset: 0;
            display: grid;
            place-items: center;
            border-radius: 4px;
            background: #dc2626;
            color: #fff;
            font-size: 0.7rem;
            font-weight: 700;
            line-height: 1.15;
        }

        .preset-name {
            font-size: 0.6rem;
            color: var(--text-sub, #6b7280);
            text-align: center;
            position: absolute;
            bottom: 0;
            inset-inline: 0;
            background: color-mix(in srgb, var(--bg-surface, #fff), transparent 20%);
            padding: 1px 0;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }

        .save-preset-row {
            display: flex;
            justify-content: flex-start;
            margin-bottom: 6px;
        }

        .save-name-row {
            display: flex;
            gap: 8px;
            align-items: stretch;
            flex-wrap: wrap;
            margin-bottom: 14px;
        }

        .save-name-row .input-field {
            flex: 1 1 100%;
            margin: 0;
        }

        .save-name-row .btn {
            flex: 1 1 calc(50% - 4px);
        }

        .save-preset-row .btn {
            border: none;
            background: transparent;
            color: var(--primary, #1d4ed8);
            padding: 6px 8px;
        }

        .save-error {
            color: var(--danger-text, #b91c1c);
            background: var(--danger-bg, #fee2e2);
            border-radius: 8px;
            padding: 8px 12px;
            font-size: 0.8rem;
            text-align: start;
            margin-bottom: 14px;
        }

        .actions .btn {
            width: 100%;
            padding-inline: 6px;
        }

        /* A phone on its side: the pad takes the full height, the rest stands beside it. */
        @media (min-width: 560px) and (max-height: 500px) and (orientation: landscape) {
            :host {
                --owq-modal-max-width: 100vw;
                --owq-modal-padding: 6px;
                --owq-modal-content-padding: 10px;
            }

            .sig-layout {
                display: grid;
                grid-template-columns: minmax(0, 1fr) max(220px, 30vw);
                column-gap: 12px;
                align-items: start;
            }

            .sig-layout > * {
                grid-column: 2;
            }

            .sig-layout > canvas {
                grid-column: 1;
                grid-row: 1 / span 12;
                position: sticky;
                top: 0;
                aspect-ratio: auto;
                height: calc(100dvh - 48px);
                min-height: 0;
                margin: 0;
            }

            .modal-title {
                margin-bottom: 4px;
                text-align: start;
            }

            .presets-section,
            .color-strip,
            .input-mode,
            .save-preset-row {
                margin-bottom: 4px;
            }

            .actions {
                grid-template-columns: repeat(2, minmax(0, 1fr));
                gap: 6px;
                position: sticky;
                /* Down to the edge of the window, or the rows behind show under Done. */
                bottom: -10px;
                margin-bottom: -10px;
                padding-block: 4px 10px;
                background: var(--bg-surface, #fff);
            }

            /* Nothing saved yet: the line says nothing useful and costs height here. */
            .presets-section.none {
                display: none;
            }

            .actions .btn-primary {
                grid-column: 1 / -1;
            }
        }

    `];

    async firstUpdated() {
        await new Promise(requestAnimationFrame);
        this.ctx = this.canvas.getContext('2d');
        this.resizeCanvas();

        this._resizeHandler = () => {
            this.resizeCanvas();
        };
        window.addEventListener('resize', this._resizeHandler!);
        this.setupEvents();
        await this.loadSaved();
        if (this.entryMode === 'type') void this.loadTypeFonts();
        // Focus trapping and Escape-to-close are handled by the native <dialog>
        // showModal() in owq-modal (same as every other modal), so no custom
        // keydown trap is needed here.
    }

    updated(changed: Map<string, unknown>) {
        if (changed.has('showSaveNameRow') && this.showSaveNameRow) {
            const input = this.shadowRoot?.querySelector<HTMLInputElement>('.save-name-row input');
            input?.focus();
            input?.select();
        }
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        this.clearPendingDelete();
        if (this._resizeHandler) window.removeEventListener('resize', this._resizeHandler);
        if (this.canvas) {
            if (this._pointerDownHandler) this.canvas.removeEventListener('pointerdown', this._pointerDownHandler);
            if (this._pointerMoveHandler) this.canvas.removeEventListener('pointermove', this._pointerMoveHandler);
            if (this._pointerUpHandler) this.canvas.removeEventListener('pointerup', this._pointerUpHandler);
            if (this._pointerCancelHandler) this.canvas.removeEventListener('pointercancel', this._pointerCancelHandler);
        }
    }

    async loadSaved() {
        // Load presets and migrate legacy single-key if needed
        let presets = await loadPresetsFromDb(this.mode);
        const legacyKey = `signer_${this.mode}`;
        const legacy = localStorage.getItem(legacyKey);
        if (legacy && presets.length === 0) {
            const defaultName = `${this.mode === 'signature' ? i18n.t('presetBaseSignature') : i18n.t('presetBaseInitials')} 1`;
            presets = [{id: Date.now().toString(), name: defaultName, dataURL: legacy}];
            const first = presets[0];
            presets = await updatePresets(this.mode, (stored) => stored.length ? stored : [first]);
        }
        this.presets = presets;

        // Load last-used drawing into canvas
        let saved = await loadLastUsed(this.mode);
        if (!saved) saved = localStorage.getItem(legacyKey);
        if (saved) {
            this.originalData = saved;
            this.drawFromData(saved);
        }
        localStorage.removeItem(`signer_presets_${this.mode}`);
        localStorage.removeItem(legacyKey);
    }

    drawFromData(dataUrl: string) {
        const img = new Image();
        img.onload = () => {
            if (!this.ctx) return;
            this.resizeSource = null;
            this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

            const {drawWidth, drawHeight, offsetX, offsetY} = this.getFittedImageLayout(img.width, img.height);

            this.ctx.drawImage(img, offsetX, offsetY, drawWidth, drawHeight);
        };
        img.src = dataUrl;
    }

    private getFittedImageLayout(imageWidth: number, imageHeight: number) {
        const maxWidth = this.canvas.width * 0.9;
        const maxHeight = this.canvas.height * 0.9;
        const fitScale = Math.min(
            maxWidth / Math.max(1, imageWidth),
            maxHeight / Math.max(1, imageHeight),
            1
        );
        const drawWidth = imageWidth * fitScale;
        const drawHeight = imageHeight * fitScale;
        return {
            drawWidth,
            drawHeight,
            offsetX: (this.canvas.width - drawWidth) / 2,
            offsetY: (this.canvas.height - drawHeight) / 2,
        };
    }

    private async buildPayloadFromDataUrl(dataUrl: string): Promise<DrawnSignaturePayload | null> {
        const img = new Image();
        const loaded = await new Promise<boolean>((resolve) => {
            img.onload = () => resolve(true);
            img.onerror = () => resolve(false);
            img.src = dataUrl;
        });
        if (!loaded) return null;
        const {drawWidth, drawHeight} = this.getFittedImageLayout(img.width, img.height);
        return {
            dataUrl,
            cropWidth: drawWidth,
            cropHeight: drawHeight,
            padWidth: this.canvas.width,
            padHeight: this.canvas.height,
        };
    }

    /** The pad as it was last drawn on, before any resize. */
    private resizeSource: HTMLCanvasElement | null = null;

    resizeCanvas() {
        const rect = this.canvas.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
            const ratio = 3;
            const nextWidth = Math.round(rect.width * ratio);
            const nextHeight = Math.round(rect.height * ratio);
            if (this.canvas.width === nextWidth && this.canvas.height === nextHeight) return;

            // Preserve current drawing across viewport resizes (mobile URL/status bar changes).
            // Until something new is drawn, every resize starts from the same picture: fitting
            // the last result again made the signature smaller at each turn of the phone.
            const hadPixels = this.canvas.width > 0 && this.canvas.height > 0;
            const snapshot = this.resizeSource ?? document.createElement('canvas');
            if (hadPixels && !this.resizeSource) {
                this.resizeSource = snapshot;
                snapshot.width = this.canvas.width;
                snapshot.height = this.canvas.height;
                snapshot.getContext('2d')?.drawImage(this.canvas, 0, 0);
            }

            this.canvas.width = nextWidth;
            this.canvas.height = nextHeight;

            if (this.ctx) {
                this.ctx.lineJoin = 'round';
                this.ctx.lineCap = 'round';
                this.ctx.lineWidth = 4 * ratio;
                this.penBase = 4 * ratio;
                this.ctx.fillStyle = this.inkColor;
                this.ctx.strokeStyle = this.inkColor;
                if (this.entryMode === 'type' && this.typedText.trim()) {
                    void this.renderTyped();
                } else if (hadPixels) {
                    // Same shape, centred: turning the phone must not stretch the signature.
                    const fit = Math.min(nextWidth / snapshot.width, nextHeight / snapshot.height);
                    const w = snapshot.width * fit;
                    const h = snapshot.height * fit;
                    this.ctx.drawImage(snapshot, (nextWidth - w) / 2, (nextHeight - h) / 2, w, h);
                } else if (this.originalData) {
                    this.drawFromData(this.originalData);
                }
            }
        }
    }

    private setEntryMode(mode: 'draw' | 'type') {
        if (this.entryMode === mode) return;
        HapticService.selection();
        this.entryMode = mode;
        localStorage.setItem('signer_sig_input', mode);
        if (mode === 'type' && this.typedText.trim()) void this.renderTyped();
        if (mode === 'type') {
            void this.loadTypeFonts();
            void this.updateComplete.then(() =>
                this.shadowRoot?.querySelector<HTMLInputElement>('[data-testid="input-typed-sig"]')?.focus());
        }
    }

    private setTypedFont(id: string) {
        HapticService.selection();
        this.typedFont = id;
        localStorage.setItem('signer_sig_font', id);
        void this.loadTypeFonts(); // keep the style buttons' samples right
        if (this.typedText.trim()) void this.renderTyped();
    }

    private onTypedInput(value: string) {
        this.typedText = value;
        void this.renderTyped();
    }

    private loadTypeFonts() {
        return Promise.all(TYPE_FONTS.map(loadTypeFont)).then(() => this.requestUpdate());
    }

    /** Draw the typed name on the pad, as large as fits, in the chosen font and ink. */
    private async renderTyped() {
        const token = ++this.typedRenderToken;
        const font = TYPE_FONTS.find((f) => f.id === this.typedFont) ?? TYPE_FONTS[0];
        await loadTypeFont(font);
        if (token !== this.typedRenderToken || !this.ctx || !this.canvas) return;
        const ctx = this.ctx;
        const text = this.typedText.trim();
        this.resizeSource = null;
        ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        this.originalData = null;
        this.isDirty = text.length > 0;
        if (!text) return;
        let size = Math.round(this.canvas.height * 0.42);
        const maxWidth = this.canvas.width * 0.88;
        ctx.font = `${size}px "${font.family}"`;
        const width = ctx.measureText(text).width;
        if (width > maxWidth) {
            size = Math.max(12, Math.floor(size * maxWidth / width));
            ctx.font = `${size}px "${font.family}"`;
        }
        ctx.save();
        ctx.fillStyle = this.inkColor;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        (ctx as CanvasRenderingContext2D & { direction?: CanvasDirection }).direction = hasArabic(text) ? 'rtl' : 'ltr';
        ctx.fillText(text, this.canvas.width / 2, this.canvas.height / 2);
        ctx.restore();
    }

    getMousePos(e: { clientX: number, clientY: number }) {
        const rect = this.canvas.getBoundingClientRect();
        return {
            x: (e.clientX - rect.left) * (this.canvas.width / rect.width),
            y: (e.clientY - rect.top) * (this.canvas.height / rect.height)
        };
    }

    private penPoint(e: { clientX: number, clientY: number, timeStamp?: number, pressure?: number, pointerType?: string }): PenPoint {
        const pos = this.getMousePos(e);
        return {
            ...pos,
            t: e.timeStamp ?? performance.now(),
            pressure: e.pointerType === 'pen' ? e.pressure : undefined,
        };
    }

    /** Canvas pixels per screen pixel (the pad is drawn at 3x for sharpness). */
    private get padScale() {
        const rect = this.canvas.getBoundingClientRect();
        return rect.width > 0 ? this.canvas.width / rect.width : 1;
    }

    /** Draw points[from..] of the stroke with pen widths (each segment its own width). */
    private paintStroke(points: PenPoint[], from: number, taperEnd: boolean) {
        const ctx = this.ctx;
        if (!ctx || points.length < 2) return;
        const widths = strokeWidths(points, this.penBase, this.padScale, taperEnd);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = this.inkColor;
        const mid = (a: PenPoint, b: PenPoint) => ({x: (a.x + b.x) / 2, y: (a.y + b.y) / 2});
        for (let i = Math.max(1, from); i < points.length; i++) {
            const a = points[i - 1];
            const b = points[i];
            ctx.lineWidth = (widths[i - 1] + widths[i]) / 2;
            ctx.beginPath();
            if (i === 1) {
                ctx.moveTo(a.x, a.y);
                ctx.lineTo(mid(a, b).x, mid(a, b).y);
            } else {
                const m1 = mid(points[i - 2], a);
                ctx.moveTo(m1.x, m1.y);
                ctx.quadraticCurveTo(a.x, a.y, mid(a, b).x, mid(a, b).y);
            }
            ctx.stroke();
            if (i === points.length - 1) {
                // The smoothing stops at the last midpoint: draw on to where the pen is.
                ctx.lineWidth = widths[i];
                ctx.beginPath();
                ctx.moveTo(mid(a, b).x, mid(a, b).y);
                ctx.lineTo(b.x, b.y);
                ctx.stroke();
            }
        }
    }

    setupEvents() {
        this._pointerDownHandler = (e: PointerEvent) => {
            if (this.entryMode === 'type') return; // the pad only shows the typed name
            if (e.button !== 0 && e.pointerType === 'mouse') return;
            e.preventDefault();
            this.activePointerId = e.pointerId;
            this.canvas.setPointerCapture(e.pointerId);
            this.start(e);
        };
        this._pointerMoveHandler = (e: PointerEvent) => {
            if (this.activePointerId !== e.pointerId) return;
            e.preventDefault();
            this.draw(e);
        };
        this._pointerUpHandler = (e: PointerEvent) => {
            if (this.activePointerId !== e.pointerId) return;
            this.canvas.releasePointerCapture(e.pointerId);
            this.activePointerId = null;
            this.stop();
        };
        this._pointerCancelHandler = (e: PointerEvent) => {
            if (this.activePointerId !== e.pointerId) return;
            this.activePointerId = null;
            this.stop();
        };

        this.canvas.addEventListener('pointerdown', this._pointerDownHandler, {passive: false});
        this.canvas.addEventListener('pointermove', this._pointerMoveHandler, {passive: false});
        this.canvas.addEventListener('pointerup', this._pointerUpHandler);
        this.canvas.addEventListener('pointercancel', this._pointerCancelHandler);
    }

    start(e: { clientX: number, clientY: number }) {
        this.isDrawing = true;
        this.resizeSource = null;
        this.hasCommittedStroke = false;
        this.points = [this.penPoint(e)];
        // The page before this stroke: on release the whole stroke is drawn again, so its
        // end can narrow like a lifted pen (the end is only known on release).
        this.strokeBase = this.ctx && this.canvas.width > 0
            ? this.ctx.getImageData(0, 0, this.canvas.width, this.canvas.height)
            : null;
    }

    draw(e: { clientX: number, clientY: number }) {
        if (!this.isDrawing || !this.ctx) return;
        const point = this.penPoint(e);
        if (!this.hasCommittedStroke) {
            const origin = this.points[0];
            if (!origin) return;
            const dx = point.x - origin.x;
            const dy = point.y - origin.y;
            if ((dx * dx) + (dy * dy) < MIN_STROKE_DISTANCE * MIN_STROKE_DISTANCE) {
                return;
            }
            this.hasCommittedStroke = true;
            this.isDirty = true;
        }
        this.points.push(point);
        // Live: draw only the newest segment, end not narrowed yet.
        this.paintStroke(this.points, this.points.length - 1, false);
    }

    stop() {
        if (this.isDrawing && this.hasCommittedStroke && this.ctx && this.points.length >= 2) {
            if (this.strokeBase) this.ctx.putImageData(this.strokeBase, 0, 0);
            this.paintStroke(this.points, 1, true);
        }
        this.strokeBase = null;
        this.isDrawing = false;
        this.points = [];
        this.hasCommittedStroke = false;
    }

    clear() {
        HapticService.impact();
        this.typedRenderToken++;
        this.typedText = '';
        this.resizeSource = null;
        this.ctx?.clearRect(0, 0, this.canvas.width, this.canvas.height);
        this.isDirty = false;
        this.originalData = null;
        this.showSaveNameRow = false;
        void clearLastUsed(this.mode);
    }

    private setInkColor(color: string) {
        HapticService.selection();
        this.inkColor = color;
        localStorage.setItem('signer_ink_color', color);
        // Only affect subsequent strokes — do NOT clear the canvas. Wiping the
        // in-progress drawing on a colour change destroyed the user's work with
        // no warning or undo.
        if (this.ctx) {
            this.ctx.strokeStyle = color;
            this.ctx.fillStyle = color;
        }
        if (this.entryMode === 'type' && this.typedText.trim()) void this.renderTyped();
    }

    private usePreset(preset: SignaturePreset) {
        HapticService.impact();
        this.typedRenderToken++;
        this.typedText = '';
        this.originalData = preset.dataURL;
        this.isDirty = false;
        if (this.ctx) {
            this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        }
        this.drawFromData(preset.dataURL);
        // Update last-used cache
        void persistLastUsed(this.mode, preset.dataURL);
    }

    private clearPendingDelete() {
        if (this.pendingDeleteTimer !== null) {
            clearTimeout(this.pendingDeleteTimer);
            this.pendingDeleteTimer = null;
        }
        this.pendingDeleteId = null;
    }

    // Two-tap guard: the first tap arms deletion (and is visible on touch, where
    // there is no hover), the second within 3s confirms. Prevents accidental,
    // unrecoverable loss of a saved signature.
    private requestDeletePreset(id: string) {
        if (this.pendingDeleteId === id) {
            this.clearPendingDelete();
            void this.deletePreset(id);
            return;
        }
        HapticService.selection();
        this.clearPendingDelete();
        this.pendingDeleteId = id;
        this.pendingDeleteTimer = window.setTimeout(() => {
            this.pendingDeleteId = null;
            this.pendingDeleteTimer = null;
            this.requestUpdate();
        }, 3000);
    }

    private async deletePreset(id: string) {
        HapticService.impact();
        const previous = this.presets;
        this.presets = this.presets.filter(p => p.id !== id);
        try {
            this.presets = await updatePresets(this.mode, (stored) => stored.filter((p) => p.id !== id));
        } catch (e) {
            console.error('[OWQ] Failed to persist preset deletion', e);
            this.presets = previous; // keep the UI consistent with what is actually stored
            this.saveError = i18n.t('presetSaveFailed');
            return;
        }
        this.saveError = '';
        const target = previous.find(p => p.id === id);
        if (target && this.originalData === target.dataURL) {
            this.ctx?.clearRect(0, 0, this.canvas.width, this.canvas.height);
            this.originalData = null;
            this.isDirty = false;
            this.showSaveNameRow = false;
            void clearLastUsed(this.mode);
        }
    }

    private saveAsPreset() {
        HapticService.selection();
        if (this.presets.length >= MAX_PRESETS) return;
        this.saveError = '';
        const defaultName = `${this.mode === 'signature' ? i18n.t('presetBaseSignature') : i18n.t('presetBaseInitials')} ${this.presets.length + 1}`;
        this.saveNameValue = defaultName;
        this.showSaveNameRow = true;
    }

    private async confirmSavePreset() {
        const name = this.saveNameValue.trim();
        if (!name) return;

        const exportPayload = this.exportCanvas();
        if (!exportPayload) return;

        const preset: SignaturePreset = {id: Date.now().toString(), name, dataURL: exportPayload.dataUrl};
        let updated: SignaturePreset[];
        // Persist BEFORE signalling success — a rejected IndexedDB write (quota
        // exceeded, private mode) must surface an error instead of silently
        // dropping the preset after a success haptic.
        try {
            updated = await updatePresets(this.mode, (stored) => [...stored, preset]);
        } catch (e) {
            console.error('[OWQ] Failed to persist signature preset', e);
            HapticService.impact();
            this.saveError = i18n.t('presetSaveFailed');
            return;
        }
        HapticService.success();
        this.presets = updated;
        this.saveError = '';
        this.showSaveNameRow = false;
        this.saveNameValue = '';
    }

    private exportCanvas(): DrawnSignaturePayload | null {
        const srcW = this.canvas.width;
        const srcH = this.canvas.height;
        if (srcW <= 0 || srcH <= 0) return null;

        const srcCtx = this.canvas.getContext('2d');
        if (!srcCtx) return null;
        const data = srcCtx.getImageData(0, 0, srcW, srcH).data;
        let minX = srcW;
        let minY = srcH;
        let maxX = -1;
        let maxY = -1;
        for (let y = 0; y < srcH; y++) {
            for (let x = 0; x < srcW; x++) {
                const a = data[(y * srcW + x) * 4 + 3];
                if (a > 8) {
                    if (x < minX) minX = x;
                    if (y < minY) minY = y;
                    if (x > maxX) maxX = x;
                    if (y > maxY) maxY = y;
                }
            }
        }

        const exportCanvas = document.createElement('canvas');
        if (maxX < minX || maxY < minY) {
            exportCanvas.width = srcW;
            exportCanvas.height = srcH;
            const exportCtx = exportCanvas.getContext('2d');
            if (!exportCtx) return null;
            exportCtx.drawImage(this.canvas, 0, 0);
            return {
                dataUrl: exportCanvas.toDataURL('image/png'),
                cropWidth: srcW,
                cropHeight: srcH,
                padWidth: srcW,
                padHeight: srcH,
            };
        }

        const padding = 18;
        const cropX = Math.max(0, minX - padding);
        const cropY = Math.max(0, minY - padding);
        const cropW = Math.min(srcW - cropX, (maxX - minX + 1) + padding * 2);
        const cropH = Math.min(srcH - cropY, (maxY - minY + 1) + padding * 2);
        const MAX_WIDTH = 2000;
        let w = cropW;
        let h = cropH;
        if (w > MAX_WIDTH) {
            h = Math.round((MAX_WIDTH / w) * h);
            w = MAX_WIDTH;
        }
        exportCanvas.width = w;
        exportCanvas.height = h;
        const exportCtx = exportCanvas.getContext('2d');
        if (!exportCtx) return null;
        exportCtx.imageSmoothingEnabled = true;
        exportCtx.imageSmoothingQuality = 'high';
        exportCtx.drawImage(this.canvas, cropX, cropY, cropW, cropH, 0, 0, w, h);
        return {
            dataUrl: exportCanvas.toDataURL('image/png'),
            cropWidth: cropW,
            cropHeight: cropH,
            padWidth: srcW,
            padHeight: srcH,
        };
    }

    async save() {
        if (!this.isDirty && this.originalData) {
            HapticService.impact();
            const originalPayload = await this.buildPayloadFromDataUrl(this.originalData);
            this.dispatchEvent(new CustomEvent<DrawnSignaturePayload | string>('signed', {
                detail: originalPayload ?? this.originalData
            }));
            this.remove();
            return;
        }
        if (!this.isDirty && !this.originalData) {
            this.remove();
            return;
        }

        const exportPayload = this.exportCanvas();
        if (!exportPayload) return;
        HapticService.success();
        void persistLastUsed(this.mode, exportPayload.dataUrl);
        this.dispatchEvent(new CustomEvent<DrawnSignaturePayload>('signed', {detail: exportPayload}));
        this.remove();
    }

    render() {
        return html`
            <owq-modal .open=${true}
                       .center=${true}
                       @modal-close=${() => this.remove()}>
                <div class="sig-layout">
                    <h3 class="modal-title">
                        ${this.mode === 'initials' ? i18n.t('addInitials') : i18n.t('addSig')}</h3>

                    <div class="presets-section ${this.presets.length === 0 ? 'none' : ''}">
                        <div class="presets-label">${i18n.t('savedPresets')}${this.presets.length === 0 ? `: ${i18n.t('noPresets')}` : ''}</div>
                        ${this.presets.length === 0 ? '' : html`
                            <div class="presets-strip">
                                ${this.presets.map(p => html`
                                    <div class="preset-item ${this.pendingDeleteId === p.id ? 'asking' : ''}" title="${p.name}" data-testid="preset-${p.id}"
                                         @click=${() => {
                                             // While one asks "Tap again to delete": a tap on it deletes, elsewhere cancels.
                                             if (this.pendingDeleteId === p.id) this.requestDeletePreset(p.id);
                                             else if (this.pendingDeleteId) this.clearPendingDelete();
                                             else this.usePreset(p);
                                         }}>
                                        <img src="${p.dataURL}" alt="${p.name}">
                                        ${this.pendingDeleteId === p.id
                                            ? html`<span class="preset-ask" role="status">${i18n.t('confirmDeletePreset')}</span>`
                                            : html`<span class="preset-name">${p.name}</span>`}
                                        <button
                                            class="preset-delete ${this.pendingDeleteId === p.id ? 'confirm' : ''}"
                                            data-testid="btn-delete-preset-${p.id}"
                                            title="${this.pendingDeleteId === p.id ? i18n.t('confirmDeletePreset') : i18n.t('deletePreset')}"
                                            aria-label="${this.pendingDeleteId === p.id ? i18n.t('confirmDeletePreset') : i18n.t('deletePreset')}"
                                            @click=${(e: Event) => {
                                                e.stopPropagation();
                                                this.requestDeletePreset(p.id);
                                            }}><i aria-hidden="true">✕</i></button>
                                    </div>
                                `)}
                            </div>
                        `}
                    </div>

                    <div class="color-strip" aria-label="${i18n.t('inkColor')}">
                        ${INK_COLORS.map(c => html`
                            <button
                                class="color-swatch ${this.inkColor === c.value ? 'selected' : ''}"
                                data-testid="color-${c.value}"
                                style="--ink:${c.value}"
                                title="${i18n.t(c.labelKey)}"
                                aria-label="${i18n.t(c.labelKey)}"
                                aria-pressed="${this.inkColor === c.value}"
                                @click=${() => this.setInkColor(c.value)}
                            ></button>
                        `)}
                    </div>

                    <div class="input-mode" role="group" aria-label="${i18n.t('sigInputMode')}">
                        <button class="btn btn-sm ${this.entryMode === 'draw' ? 'active' : ''}" data-testid="btn-sig-draw"
                                aria-pressed="${this.entryMode === 'draw'}" @click=${() => this.setEntryMode('draw')}>
                            ${i18n.t('sigDraw')}
                        </button>
                        <button class="btn btn-sm ${this.entryMode === 'type' ? 'active' : ''}" id="btn-sig-type" data-testid="btn-sig-type"
                                aria-pressed="${this.entryMode === 'type'}" @click=${() => this.setEntryMode('type')}>
                            ${i18n.t('sigType')}
                        </button>
                    </div>

                    ${this.entryMode === 'type' ? html`
                        <input type="text" class="input-field typed-input" id="input-typed-sig" data-testid="input-typed-sig"
                               dir=${this.typedText ? 'auto' : i18n.lang === 'ar' ? 'rtl' : 'ltr'} maxlength="40" autocomplete="name"
                               aria-label="${i18n.t('typeYourName')}" placeholder="${i18n.t('typeYourName')}"
                               .value=${this.typedText}
                               @input=${(e: Event) => this.onTypedInput((e.target as HTMLInputElement).value)}>
                        <div class="font-strip" role="group" aria-label="${i18n.t('sigFontStyle')}">
                            ${TYPE_FONTS.map((f) => html`
                                <button class="btn btn-sm font-choice ${this.typedFont === f.id ? 'active' : ''}"
                                        data-testid="btn-sig-font-${f.id}"
                                        aria-pressed="${this.typedFont === f.id}"
                                        style="font-family: '${f.family}'"
                                        @click=${() => this.setTypedFont(f.id)}>${f.sample}</button>
                            `)}
                        </div>
                    ` : ''}

                    <canvas id="signature-pad" data-testid="signature-pad"
                            class="${this.entryMode === 'type' ? 'typed' : ''}"
                            tabindex="0" autofocus
                            role="img" aria-label="${i18n.t('signaturePadLabel')}"></canvas>

                    ${this.showSaveNameRow ? html`
                        <div class="save-name-row">
                            <input
                                type="text"
                                class="input-field"
                                data-testid="input-preset-name"
                                .value=${this.saveNameValue}
                                @input=${(e: Event) => { this.saveNameValue = (e.target as HTMLInputElement).value; }}
                                @keydown=${(e: KeyboardEvent) => { if (e.key === 'Enter') this.confirmSavePreset(); if (e.key === 'Escape') { this.showSaveNameRow = false; } }}
                                placeholder="${i18n.t('presetName')}"
                            >
                            <button class="btn btn-primary btn-sm" data-testid="btn-confirm-preset"
                                    @click=${() => this.confirmSavePreset()}>
                                ${i18n.t('savePresetShort')}
                            </button>
                            <button class="btn btn-sm"
                                    @click=${() => { this.showSaveNameRow = false; }}>
                                ${i18n.t('cancel')}
                            </button>
                        </div>
                    ` : html`
                        <div class="save-preset-row">
                            <button class="btn btn-sm" data-testid="btn-save-preset"
                                    ?disabled=${this.presets.length >= MAX_PRESETS || (!this.isDirty && !this.originalData)}
                                    title=${this.presets.length >= MAX_PRESETS ? i18n.t('presetMaxReached') : ''}
                                    @click=${() => this.saveAsPreset()}>
                                ${ICONS.bookmark} ${i18n.t('savePresetNext')}
                            </button>
                        </div>
                    `}

                    ${this.saveError ? html`
                        <div class="save-error" role="alert" data-testid="preset-save-error">${this.saveError}</div>
                    ` : ''}

                    <div class="actions">
                        <button class="btn" @click=${() => this.remove()}>${i18n.t('cancel')}</button>
                        <button class="btn btn-danger" data-testid="btn-clear-sig" @click=${() => this.clear()}>${i18n.t('clear')}</button>
                        <button class="btn btn-primary" id="btn-save-sig" data-testid="btn-save-sig"
                                ?disabled=${!this.isDirty && !this.originalData}
                                @click=${() => this.save()}>${i18n.t('done')}</button>
                    </div>
                </div>
            </owq-modal>
        `;
    }
}
