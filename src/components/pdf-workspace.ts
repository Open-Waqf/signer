import {css, html, LitElement, unsafeCSS} from 'lit';
import {customElement, property, query, state} from 'lit/decorators.js';
import {styleMap} from 'lit/directives/style-map.js';
import {pdfEngine} from '../lib/pdf-engine';
import {fileService} from '../lib/file-service';
import {i18n} from '../lib/i18n-service';
import {Annotation, AnnotationType, DrawnSignaturePayload, SignaturePayload} from '../types';
import './signature-modal';
import './owq-modal';
import {ICONS} from '../lib/icons';
import {sharedStyles} from '../styles/shared-styles';
import {LANGUAGES} from '../i18n/locales';
import {HapticService} from '../lib/haptic-service';
import {clearDraft, writeDraftPdf, writeDraftState, type Draft, type DraftState} from '../lib/draft-store';
import {preferences} from '../lib/preferences';

/** Thrown by loadPdf for a password-protected PDF. */
/** Same conditions as the @media rules in the styles of this component. */
const PHONE_LAYOUT = window.matchMedia('(max-width: 768px), (max-height: 500px)');
const SIDEWAYS = window.matchMedia('(min-width: 560px) and (max-height: 500px) and (orientation: landscape)');

export const ENCRYPTED_PDF = 'OWQ_ENCRYPTED_PDF';
import {safePdfName} from '../domain/file-name';
import {NEW_TEXT_SIZE, TEXT_LINE, TEXT_PT} from '../domain/text-item';
import {DATE_FORMATS, formatSigningDate, isDateFormat, type DateFormat} from '../domain/date-format';
import {
    applyAnnotationStyle,
    applyToAllPages as applyToAllPagesStore,
    createCenteredAnnotation,
    deleteAnnotationById,
    isAnnotationLocked as isAnnotationLockedStore,
    updateAnnotationById
} from '../features/workspace/annotation-store';
import {HistoryController} from './controllers/history-controller';
import {InteractionController} from './controllers/interaction-controller';
import {MAX_ZOOM, MIN_ZOOM, PinchZoom} from '../features/workspace/pinch-zoom';
import {runHandoverCheck} from '../features/workspace/handover-workflow';
import {executeSave, finalizeSave, shareLatestDocument} from '../features/workspace/save-workflow';
import {isNativePlatform} from '../lib/runtime-platform';
import {
    validatePkcs12Certificate,
    wipeCertificateConfig
} from '../lib/pdf/cms-signature-service';
import {
    loadPresets as loadPresetsFromDb,
    updatePresets
} from '../lib/preset-store';
import type {CertificateSigningConfig} from '../types';

@customElement('pdf-workspace')
export class PdfWorkspace extends LitElement {
    private historyManager = new HistoryController(this);
    private interactionManager = new InteractionController(this as any);
    @property() pdfName = '';
    @state() currentPage = 1;
    @state() totalPages = 0;
    @state() scale = 1.0;

    @state() showProofModal = false;
    /** Whether the "Saved" sheet offers Share (false on desktop browsers that can only download). */
    @state() lastSaveCanShare = false;
    @state() lastSavedId: string | null = null;
    @state() lastSavedHash: string | null = null;
    @state() lastSavedCode: string | null = null;
    @state() lastSaveTsaVerified = true;
    @state() isSaving = false;
    @state() handoverChecking = false;
    private _renderController: AbortController | null = null;
    @state() includeFooter = false;

    @state() validationMsg: string | null = null;
    @state() annotations: Annotation[] = [];
    @state() includeAudit = false;

    @state() showHandoverModal = false;
    /** The "signed before by someone else" banner was closed for this file (step 6). */
    @state() handoverBannerClosed = false;
    /** The file already holds a certificate signature, which saving here breaks. */
    @state() certificateWarning = false;
    /** Audit pages at the end of the opened file. */
    private oldAuditPages = 0;
    /** The style bar shows its rarer controls (font, colour, bold, apply to all). */
    @state() styleBarExpanded = false;
    @state() handoverHashInput = '';
    @state() handoverResult: 'idle' | 'success' | 'fail' = 'idle';
    /** Why the check failed: a wrong code, a broken signer history, or the check itself. */
    @state() private handoverFailMsg = '';
    @state() detectedRefId = '';
    @state() signaturesChain: SignaturePayload[] = [];
    @state() previousHashManuallyVerified = true;
    @state() openedDocumentHash = '';

    @state() selectedIds: string[] = [];
    @state() isMultiSelectMode = false;

    @state() lastSaved: { filename: string; uri?: string } | null = null;
    private lastSavedBytes: Uint8Array | null = null;
    @state() outputFilename = '';
    @state() showStampLibraryModal = false;
    /** The stamp whose × was tapped once: the next tap deletes it. */
    @state() stampToDelete: string | null = null;
    private stampDeleteTimer: number | null = null;
    @state() stampPresets: Array<{ id: string; name: string; dataURL: string }> = [];
    @state() showCertificateModal = false;
    @state() certificatePassword = '';
    @state() certificateFileName = '';
    @state() certificateReady = false;
    private certificateConfig: CertificateSigningConfig | null = null;
    private pendingCertificateBytes: Uint8Array | null = null;
    private pendingCertificateName = '';

    @state() public isDirty = false;

    // Draft autosave (step 3): unfinished work is kept on the device until Finish or leave.
    private draftTimer: number | null = null;
    /** This editor wrote the stored draft (so leaving or finishing may delete it). */
    private draftOwned = false;
    /** The PDF bytes that are really in the draft store (set only after the write worked). */
    private draftStoredPdf: Uint8Array | null = null;
    /** Ties the stored PDF to its edits: two files can have the same name. */
    private draftId = '';
    private restoringDraft = false;
    /** Draft writes and deletes run one after another, never at the same time. */
    private draftQueue: Promise<unknown> = Promise.resolve();
    @state() isRendering = false;
    private touchTimer: ReturnType<typeof setTimeout> | null = null;

    private touchDragStart: { x: number; y: number } | null = null;
    private thumbObserver: IntersectionObserver | null = null;
    private thumbVisiblePages = new Set<number>();
    private thumbQueuedPages = new Set<number>();
    private thumbRenderingPages = new Set<number>();
    private thumbRenderAbortController: AbortController | null = null;
    private thumbQueueTimer: number | null = null;
    private thumbObserverRefreshTimer: number | null = null;
    private thumbRenderToken = 0;
    private readonly thumbScale = 0.18;
    private readonly maxThumbnailBlobUrls = 48;
    // First guess for one thumbnail row (item + gap). The real height depends on the panel
    // width (phones are narrower), so it is measured from the rendered rows: a wrong value
    // made the virtual list jump back on phones after a long scroll (bug T1).
    @state() thumbItemPitch = 84;
    private readonly thumbVirtualOverscan = 8;
    private readonly maxStampUploadBytes = 5 * 1024 * 1024;
    private readonly maxStampImagePixels = 12_000_000;
    private readonly maxStampPresetCount = 30;
    private readonly maxStampPresetTotalBytes = 25 * 1024 * 1024;

    private loadedBytes: Uint8Array | null = null;
    @state() isVerified = false;

    @query('#pdf-canvas') canvas!: HTMLCanvasElement;
    @query('.page-container') container!: HTMLDivElement;
    @query('.viewport') viewport!: HTMLDivElement;
    @query('#cert-input') certInput!: HTMLInputElement;

    // Phones start without the sidebar (it took a fifth of the screen, bug O3); desktop starts
    // with thumbnails. Once the user chooses, that choice is remembered on any screen.
    /** Small screen, upright or on its side: the phone layout of the styles below. */
    @state() private phoneLayout = PHONE_LAYOUT.matches;
    /** A phone on its side: tools in a side rail, everything else in one top bar. */
    @state() private sideways = SIDEWAYS.matches;
    /** Phones: the list of items opens as a sheet over the page. */
    @state() private showItemsSheet = false;
    /** The page width was chosen by the app, not by the user, so turning the phone may change it. */
    private userZoomed = false;
    @state() activeSidebar: 'thumbnails' | 'annotations' | null = preferences.getActiveSidebar(this.phoneLayout ? null : 'thumbnails');
    @state() thumbnailURLs: Array<string | null> = [];
    @state() thumbPanelScrollTop = 0;
    @state() thumbPanelClientHeight = 0;
    @state() uiMode: 'basic' | 'advanced' = preferences.getUiMode();

    @state() customPrompt: {
        show: boolean,
        title: string,
        value: string,
        placeholder: string,
        isIdentity: boolean,
        targetId?: string
    } = {show: false, title: '', value: '', placeholder: '', isIdentity: false};

    private get hasEdits(): boolean {
        return this.annotations.length > 0 || this.includeAudit;
    }

    private get isBasicMode(): boolean {
        return this.uiMode === 'basic';
    }

    private get isAnyModalOpen(): boolean {
        return this.showProofModal || this.showHandoverModal
            || this.showStampLibraryModal || this.showCertificateModal || this.customPrompt.show || this.showItemsSheet;
    }

    annotationsChanged(next: Annotation[]) {
        this.annotations = next;
    }

    updateAnnotation(id: string, updates: Partial<Annotation>) {
        if (this.isAnnotationLocked(id)) return;
        this.annotations = updateAnnotationById(this.annotations, id, updates);
        this.isDirty = true;
    }

    private persistActiveSidebar() {
        preferences.setActiveSidebar(this.activeSidebar);
    }

    /**
     * Android Back: close the open dialog exactly as Escape or a backdrop tap would.
     * Returns false when no dialog was open, so the caller can go back a screen instead.
     */
    public closeOpenDialog(): boolean {
        if (this.customPrompt.show) this.closeCustomPrompt();
        else if (this.showCertificateModal) this.closeCertificateModal();
        else if (this.showStampLibraryModal) this.closeStampLibrary();
        else if (this.showItemsSheet) this.showItemsSheet = false;
        else if (this.showProofModal) this.showProofModal = false;
        else if (this.showHandoverModal) this.closeHandoverModal(true);
        else return false;
        return true;
    }

    // Leaving the editor must never leave a dialog open: a hidden open <dialog> makes the
    // whole page inert, so nothing on the home screen could be tapped (bug O1).
    private closeAllDialogs() {
        if (this.showCertificateModal) this.closeCertificateModal();
        if (this.customPrompt.show) this.closeCustomPrompt();
        this.closeStampLibrary();
        this.showItemsSheet = false;
        this.showProofModal = false;
        this.showHandoverModal = false;
        this.handoverResult = 'idle';
    }

    private renderCertificateWarning() {
        if (!this.certificateWarning) return '';
        return html`
            <div class="handover-banner" data-testid="certificate-warning" role="status">
                <div class="handover-banner-text">
                    ${ICONS.alert}
                    <span><strong>${i18n.t('certWarningTitle')}</strong> ${i18n.t('certWarningText')}</span>
                </div>
                <div class="handover-banner-actions">
                    <button class="btn btn-sm" data-testid="btn-certificate-warning-close"
                            aria-label="${i18n.t('close')}"
                            @click=${() => { this.certificateWarning = false; }}>×</button>
                </div>
            </div>
        `;
    }

    private openHandoverCheck() {
        this.handoverHashInput = '';
        this.handoverResult = 'idle';
        this.showHandoverModal = true;
    }

    private renderHandoverBanner() {
        if (!this.detectedRefId || this.handoverBannerClosed) return '';
        const checked = this.isVerified;
        return html`
            <div class="handover-banner ${checked ? 'is-checked' : ''}" id="handover-banner" data-testid="handover-banner"
                 data-checked="${checked}" role="status">
                <div class="handover-banner-text">
                    ${checked ? ICONS.check : ICONS.alert}
                    <span>${(checked ? i18n.t('handoverBannerChecked') : i18n.t('handoverBannerText'))
                        .replace('{ref}', this.detectedRefId)}</span>
                </div>
                <div class="handover-banner-actions">
                    ${checked ? '' : html`
                        <button class="btn btn-sm btn-primary" data-testid="btn-handover-check"
                                @click=${this.openHandoverCheck}>${i18n.t('handoverCheckCode')}</button>
                    `}
                    <button class="btn btn-sm" data-testid="btn-handover-banner-close"
                            aria-label="${i18n.t('close')}"
                            @click=${() => { this.handoverBannerClosed = true; }}>×</button>
                </div>
            </div>
        `;
    }

    private closeHandoverModal(markSkipped = false) {
        if (markSkipped && this.detectedRefId) {
            this.validationMsg = i18n.t('handoverSkippedMsg').replace('{ref}', this.detectedRefId);
            this.isVerified = false;
            this.previousHashManuallyVerified = false;
        }
        this.showHandoverModal = false;
        this.handoverResult = 'idle';
    }

    private closeCustomPrompt() {
        // Reassign the object (not a nested mutation) so Lit re-renders and the
        // modal actually closes — mutating this.customPrompt.show does not trigger
        // an update, leaving the dialog stuck open on Cancel/Escape/backdrop.
        this.customPrompt = {...this.customPrompt, show: false};
    }

    private generateId(): string {
        return crypto.randomUUID().split('-')[0];
    }

    private isAnnotationLocked(id: string): boolean {
        return isAnnotationLockedStore(this.annotations, id);
    }

    addIdentity() {
        const savedEmail = preferences.getUserEmail();
        this.customPrompt = {
            show: true,
            title: i18n.t('identityPrompt'),
            value: savedEmail,
            placeholder: i18n.t('emailPlaceholder'),
            isIdentity: true
        };
    }


    saveCustomPrompt() {
        const val = this.customPrompt.value.trim();
        if (this.customPrompt.isIdentity && val) {
            preferences.setUserEmail(val);
            const text = `${i18n.t('signedBy')}: ${val}`;
            this.addAnnotation('identity', text, 0);
        } else if (!this.customPrompt.isIdentity && this.customPrompt.targetId && val) {
            this.snapshot();
            this.annotations = this.annotations.map((a) => (a.id === this.customPrompt.targetId ? {
                ...a,
                data: val
            } : a));
            this.isDirty = true;
        }
        this.closeCustomPrompt();
    }

    sendProofEmail() {
        if (!this.lastSavedId) return;
        const subject = i18n.t('emailSubject').replace('{id}', this.lastSavedId);
        let body = i18n.t('emailBody').replace('{id}', this.lastSavedId).replace('{hash}', this.lastSavedHash || 'N/A');
        if (this.lastSavedCode) {
            body += `\n\n${i18n.t('handoverPinLabel')}: ${this.lastSavedCode}`;
        }
        window.open(`mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`, '_blank');
        this.showProofModal = false;
    }

    copyHash() {
        if (this.lastSavedHash) {
            const value = this.lastSavedCode
                ? `${this.lastSavedHash}\n${i18n.t('handoverPinLabel')}: ${this.lastSavedCode}`
                : this.lastSavedHash;
            navigator.clipboard.writeText(value);
            this.toast(i18n.t('hashPinCopied'));
        }
    }


    static styles = [sharedStyles, css`
        :host {
            height: 100%;
            flex: 1;
            display: flex;
            flex-direction: column;
            background: var(--bg-app);
            overflow: hidden;
            position: relative;
        }

        header {
            background: var(--bg-surface);
            height: 56px;
            padding: 0 16px;
            display: flex;
            justify-content: space-between;
            align-items: center;
            border-bottom: 1px solid var(--border);
            z-index: 100;
            flex-shrink: 0;
            box-shadow: var(--shadow-flat);
        }

        @media (max-width: 768px) {
            header {
                height: auto;
                min-height: 64px;
                padding-top: 8px;
            }
        }

        .brand {
            font-weight: 700;
            color: var(--text-main);
            display: flex;
            align-items: center;
            gap: 12px;
        }

        .brand-title {
            display: inline;
        }

        .icon-only-btn {
            border: none;
            padding: 8px;
            display: flex;
            align-items: center;
            justify-content: center;
            width: 44px;
            height: 44px;
        }

        .exit-icon {
            display: block;
        }

        .exit-icon-rtl {
            transform: scaleX(-1);
        }

        .btn-label {
            margin-left: 6px;
        }

        .brand img {
            height: 32px;
            width: 32px;
            border-radius: var(--radius-sm);
        }

        /* --- Toolbar System --- */

        .toolbar-top {
            background: linear-gradient(180deg, var(--bg-surface) 0%, var(--workspace-toolbar-gradient-end) 100%);
            border-bottom: 1px solid var(--border);
            z-index: 90;
            display: flex;
            flex-direction: column;
        }

        .toolbar-row {
            display: flex;
            padding: 10px 12px;
            gap: 8px;
            align-items: center;
            overflow-x: auto;
            scrollbar-width: none;
        }

        .toolbar-row.secondary-tools {
            justify-content: space-between;
            background: var(--bg-muted);
        }

        .toolbar-group {
            display: flex;
            gap: 8px;
        }

        .toolbar-btn-compact {
            padding: 8px 12px;
        }

        /* Option toggles show a short name under the icon: icons alone were not
           understood (bug N3). */
        .labelled-toggle {
            flex-direction: column;
            gap: 2px;
            padding: 4px 8px;
        }

        .toggle-label {
            font-size: 0.75rem;
            font-weight: 700;
            line-height: 1.1;
            white-space: nowrap;
        }

        .toolbar-divider {
            width: 1px;
            background: var(--border);
            margin: 4px 4px;
        }

        .toolbar-row::-webkit-scrollbar {
            display: none;
        }

        .toolbar-bottom {
            display: none; /* Desktop hidden */
            background: var(--bg-surface);
            border-top: 1px solid var(--border);
            /* No safe-area here: the page body already keeps clear of the gesture bar
               (style.css). Adding it again lifted Finish ~50 px too high (bug N1). */
            padding: 8px 8px 12px;
            z-index: 200;
            box-shadow: var(--workspace-bottom-bar-shadow);
            align-items: center;
            gap: 8px;
        }

        /* An even grid: four tools, or rows of five when there are more. */
        .bottom-tools {
            display: grid;
            grid-template-columns: repeat(4, minmax(0, 1fr));
            gap: 4px 2px;
            flex: 1;
            min-width: 0;
        }

        .bottom-tools.five {
            grid-template-columns: repeat(5, minmax(0, 1fr));
        }

        .btn-finish {
            gap: 6px;
            font-weight: 700;
            white-space: nowrap;
        }

        .btn-finish svg {
            width: 18px;
            height: 18px;
        }

        /* Phones: Finish at the end of the top bar, so the tools have the whole bottom bar. */
        .finish-phone {
            display: none;
            flex: none;
            padding: 8px 14px;
            margin-inline-start: auto;
        }

        /* Saved sheet */
        .saved-head {
            display: flex;
            align-items: center;
            gap: 12px;
            margin-bottom: 16px;
        }

        .saved-icon {
            flex: none;
            width: 44px;
            height: 44px;
            border-radius: 50%;
            display: grid;
            place-items: center;
            background: var(--success-bg);
            color: var(--success);
        }

        .saved-icon svg {
            width: 22px;
            height: 22px;
        }

        .saved-head-text {
            min-width: 0;
        }

        .saved-title {
            margin: 0;
            font-size: 1.2rem;
        }

        .saved-where {
            color: var(--text-sub);
            font-size: 0.85rem;
            overflow-wrap: anywhere;
        }

        .saved-actions,
        .saved-detail-actions {
            display: flex;
            gap: 8px;
            margin-bottom: 12px;
        }

        .saved-actions .btn,
        .saved-detail-actions .btn {
            flex: 1;
            min-height: 44px;
        }

        .saved-details {
            border-top: 1px solid var(--border);
            padding-top: 4px;
        }

        .saved-details summary {
            cursor: pointer;
            color: var(--text-sub);
            font-weight: 600;
            font-size: 0.9rem;
            min-height: 44px;
            display: flex;
            align-items: center;
        }

        .saved-help {
            color: var(--text-sub);
            font-size: 0.85rem;
            margin: 0 0 10px;
        }

        /* Fingerprint in blocks of 8 so a person can compare it by eye.
           The blocks are spans, so copied text stays one unbroken hash. */
        .saved-hash {
            direction: ltr;
            text-align: start;
        }

        .saved-hash span {
            display: inline-block;
            margin-inline-end: 0.6em;
        }

        .saved-note {
            color: var(--text-sub);
            font-size: 0.78rem;
            margin: 0;
            overflow-wrap: anywhere;
        }

        @media (max-width: 768px), (max-height: 500px) {
            .toolbar-bottom {
                display: flex;
                /* Last in the column, so it sits on the bottom edge under the thumb.
                   In the markup it comes before the page, which put it at the top. */
                order: 1;
            }

            .finish-phone {
                display: inline-flex;
            }

            .toolbar-top .primary-tools {
                display: none;
            }

            .brand .brand-title {
                display: none;
            }

            /* One top row on phones: back button, then undo/redo/zoom. The logo and the
               language picker (already on the home screen) give the room to the page. */
            :host {
                display: grid;
                grid-template-columns: auto minmax(0, 1fr);
                grid-template-rows: auto minmax(0, 1fr) auto;
            }

            header {
                grid-column: 1;
                grid-row: 1;
                min-height: 0;
                padding: 0;
                padding-inline-start: 8px;
                box-shadow: none;
                background: var(--bg-muted); /* same as the tool row next to it */
            }

            .toolbar-top {
                grid-column: 2;
                grid-row: 1;
            }

            .workspace-area {
                grid-column: 1 / -1;
                grid-row: 2;
                min-height: 0;
            }

            .toolbar-bottom {
                grid-column: 1 / -1;
                grid-row: 3;
            }

            .brand img,
            header .lang-select,
            .option-toggles {
                display: none;
            }

            .workspace-top-controls {
                margin-bottom: 8px;
                padding: 2px 8px;
            }

            .btn-tool.active {
                color: var(--primary) !important;
            }

            .toolbar-row.secondary-tools {
                overflow: visible;
            }

            .toolbar-row.secondary-tools::after {
                display: none;
            }
        }

        /* Very small phones: five tools next to each other, the longest name is "Certificate". */
        @media (max-width: 340px) {
            :host([dir="ltr"]) .bottom-tools.five .btn-tool span {
                font-size: 0.6875rem;
                letter-spacing: -0.02em;
            }
        }

        /* A phone on its side: the tools stand in a rail, and one top bar holds the rest,
           so the page gets nearly the full height of the screen. */
        @media (min-width: 560px) and (max-height: 500px) and (orientation: landscape) {
            :host {
                grid-template-columns: auto auto minmax(0, 1fr);
                grid-template-rows: auto minmax(0, 1fr);
            }

            .toolbar-bottom {
                grid-column: 1;
                grid-row: 1 / -1;
                padding: 4px;
                border-top: none;
                border-inline-end: 1px solid var(--border);
                box-shadow: none;
                align-items: stretch;
            }

            .bottom-tools,
            .bottom-tools.five {
                grid-template-columns: none;
                grid-template-rows: repeat(4, minmax(0, 1fr));
                grid-auto-flow: column;
                grid-auto-columns: 76px;
            }

            .bottom-tools.five {
                grid-template-rows: repeat(5, minmax(0, 1fr));
            }

            header {
                grid-column: 2;
            }

            .toolbar-top {
                grid-column: 3;
            }

            .toolbar-row {
                padding-block: 4px;
            }

            .workspace-area {
                grid-column: 2 / -1;
            }

            .viewport {
                padding: 8px;
            }

            /* Only these controls may scroll on a very narrow screen; Finish always stays. */
            .toolbar-row .workspace-top-controls {
                flex: 0 1 auto;
                min-width: 0;
                overflow-x: auto;
                scrollbar-width: none;
                margin: 0;
                padding: 0;
                border: none;
                background: transparent;
                box-shadow: none;
            }

            .workspace-top-controls .btn {
                flex: none;
            }
        }

        .btn-tool {
            flex-direction: column;
            gap: 4px;
            /* Four tools and Finish must fit a 360 px phone in every language (step 5). */
            padding: 6px 1px !important;
            border: none !important;
            background: transparent !important;
            color: var(--text-sub) !important;
            min-width: 0;
            justify-content: flex-start;
            transition: var(--transition-fast);
            border-radius: var(--radius-sm);
        }

        .btn-tool svg {
            width: 24px;
            height: 24px;
        }

        .btn-tool span {
            font-size: 0.75rem;
            font-weight: 600;
            text-align: center;
            line-height: 1.15;
            white-space: normal;
        }

        /* Arabic letters are smaller at the same size. */
        :host([dir="rtl"]) .btn-tool span {
            font-size: 0.875rem;
        }

        .btn-tool:active {
            color: var(--primary) !important;
            transform: scale(0.9);
        }

        .btn-tool:hover:not(:disabled) {
            background: var(--overlay-white-85) !important;
            color: var(--text-main) !important;
        }

        /* Viewport & Canvas */

        .workspace-area {
            flex: 1;
            display: flex;
            overflow: hidden;
            position: relative;
        }

        .viewport {
            flex: 1;
            display: grid;
            place-items: start center;
            overflow: auto;
            padding: 24px;
            background: var(--bg-app);
            background-image: radial-gradient(var(--border) 1px, transparent 1px);
            background-size: 24px 24px;
            touch-action: pan-x pan-y;
        }

        .viewport.drag-active {
            touch-action: none;
        }

        .page-container {
            position: relative;
            box-shadow: var(--shadow-floating);
            background: white;
            border-radius: 2px;
            margin-bottom: 40px;
            transition: transform 0.2s ease;
            direction: ltr;
        }

        #pdf-canvas {
            display: block;
            direction: ltr;
        }

        .thumb-panel {
            width: 80px;
            background: var(--workspace-sidebar-bg);
            border-inline-end: 1px solid var(--workspace-sidebar-border);
            overflow-y: auto;
            flex-shrink: 0;
            padding: 12px 8px;
            display: flex;
            flex-direction: column;
            gap: 12px;
            z-index: 50;
        }

        @media (max-width: 768px), (max-height: 500px) {
            .thumb-panel {
                width: 64px;
                padding: 8px 4px;
            }
        }

        .annotations-panel {
            width: min(250px, 40vw);
            padding: 12px;
            align-items: stretch;
            background: var(--bg-surface);
            border-inline-end: 1px solid var(--border);
        }

        @media (max-width: 1024px) {
            .annotations-panel {
                width: min(210px, 44vw);
                padding: 10px;
            }
        }

        .thumb-item {
            position: relative;
            cursor: pointer;
            border: 2px solid transparent;
            border-radius: var(--radius-sm);
            background: var(--bg-surface);
            transition: all 0.2s;
            overflow: hidden;
            flex-shrink: 0;
            min-height: 60px;
            box-shadow: var(--shadow-flat);
        }

        .thumb-item.active {
            border-color: var(--workspace-thumb-active-border);
            transform: scale(1.05);
            box-shadow: var(--shadow-raised);
        }

        /* Same box as the placeholder, so a row keeps one height before and after its
           image loads; the virtual list needs equal rows (bug T1). The page is fitted
           inside (A4 gets a thin margin at the sides). */
        .thumb-image {
            width: 100%;
            display: block;
            aspect-ratio: 1 / 1.35;
            object-fit: contain;
        }

        .thumb-placeholder {
            width: 100%;
            aspect-ratio: 1 / 1.35;
            background: linear-gradient(90deg, var(--bg-muted) 25%, var(--bg-app) 50%, var(--bg-muted) 75%);
            background-size: 200% 100%;
            animation: thumb-shimmer 1.1s linear infinite;
        }

        @keyframes thumb-shimmer {
            0% {
                background-position: 200% 0;
            }
            100% {
                background-position: -200% 0;
            }
        }

        .thumb-index {
            font-size: 0.6rem;
            color: var(--workspace-thumb-index);
            text-align: center;
            padding: 2px 0;
        }

        .thumb-spacer {
            width: 100%;
            flex-shrink: 0;
            pointer-events: none;
        }

        .thumb-has-annotations {
            position: absolute;
            top: 2px;
            right: 2px;
            width: 8px;
            height: 8px;
            border-radius: 50%;
            background: var(--primary);
            border: 1px solid var(--workspace-thumb-dot-border);
        }

        .items-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            margin-bottom: 12px;
        }

        .items-head .modal-title {
            margin: 0;
        }

        .annotations-title {
            color: var(--text-main);
            margin: 0 0 12px 0;
            font-size: 0.9rem;
        }

        .annotations-empty {
            color: var(--text-sub);
            font-size: 0.8rem;
            text-align: center;
            margin-top: 20px;
        }

        .annotations-list {
            display: flex;
            flex-direction: column;
            gap: 8px;
            overflow-y: auto;
        }

        .annotation-row {
            background: var(--bg-surface);
            padding: 8px 12px;
            min-height: 48px;
            box-sizing: border-box;
            border-radius: var(--radius-md);
            cursor: pointer;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            font-size: 0.95rem;
            color: var(--text-main);
            border: 1px solid var(--border);
        }

        .annotation-row.is-selected {
            background: var(--primary);
            color: var(--bg-surface);
        }

        .annotation-row-main {
            display: flex;
            align-items: center;
            gap: 8px;
            overflow: hidden;
        }

        .annotation-row-icon {
            width: 16px;
            height: 16px;
            flex-shrink: 0;
            display: flex;
            align-items: center;
            justify-content: center;
        }

        .annotation-row-label {
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }

        .annotation-row-meta {
            display: flex;
            align-items: center;
            gap: 4px;
            flex-shrink: 0;
        }

        .annotation-page-pill {
            background: var(--bg-surface);
            color: var(--text-main);
            padding: 2px 10px;
            border-radius: 999px;
            font-size: 0.75rem;
            border: 1px solid var(--border);
        }

        .handover-banner {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            justify-content: space-between;
            gap: 8px 12px;
            width: min(100%, 640px);
            box-sizing: border-box;
            margin-bottom: 12px;
            padding: 10px 12px;
            border-radius: var(--radius-md);
            border: 1px solid color-mix(in srgb, var(--warning, #f59e0b), #fff 40%);
            background: var(--warning-bg, #fffbeb);
            color: var(--warning-text, #92400e);
            font-size: 0.88rem;
            line-height: 1.4;
        }

        .handover-banner.is-checked {
            border-color: color-mix(in srgb, var(--success-text, #166534), #fff 55%);
            background: color-mix(in srgb, var(--success-text, #166534), transparent 92%);
            color: var(--success-text, #166534);
        }

        .handover-banner-text {
            display: flex;
            align-items: flex-start;
            gap: 8px;
            flex: 1 1 220px;
        }

        .handover-banner-text svg {
            flex: none;
            margin-top: 1px;
        }

        .handover-banner-actions {
            display: flex;
            gap: 6px;
            margin-inline-start: auto;
        }

        .workspace-top-controls {
            display: flex;
            align-items: center;
            gap: 12px;
            margin-bottom: 24px;
            background: var(--bg-surface);
            padding: 8px 16px;
            border-radius: var(--radius-lg);
            box-shadow: var(--shadow-flat);
            border: 1px solid var(--border);
        }

        .workspace-top-controls .btn {
            border: none;
        }

        /* Phones: a compact bar that fits the screen (it was wider than the screen, bug O3). */
        @media (max-width: 768px), (max-height: 500px) {
            .viewport {
                padding: 12px;
            }

            .workspace-top-controls {
                max-width: 100%;
                gap: 4px;
                padding: 4px 8px;
                margin-bottom: 12px;
            }
        }

        .pager-btn {
            padding: 6px 12px;
        }

        .panel-toggle-btn {
            padding: 6px;
        }

        .page-indicator {
            font-weight: 800;
            font-size: 0.9rem;
            color: var(--text-main);
        }

        .workspace-control-divider {
            width: 1px;
            height: 20px;
            background: var(--border);
            margin: 0 4px;
        }

        .guide-line-x {
            position: absolute;
            top: 0;
            bottom: 0;
            width: 1px;
            background: var(--primary);
            z-index: 50;
        }

        .guide-line-y {
            position: absolute;
            inset-inline: 0;
            height: 1px;
            background: var(--primary);
            z-index: 50;
        }

        .marquee-box {
            position: absolute;
            border: 1px dashed var(--primary);
            background: color-mix(in srgb, var(--primary), transparent 88%);
            pointer-events: none;
            z-index: 60;
        }

        /* Draggables */

        .draggable {
            position: absolute;
            cursor: grab;
            user-select: none;
            border: 2px solid transparent;
            border-radius: 4px;
            transition: border-color 0.2s;
            touch-action: none;
        }

        .draggable.selected {
            border-color: var(--primary);
            background: var(--workspace-selection-overlay);
            z-index: 100;
            box-shadow: 0 0 0 2px var(--workspace-selection-outline);
        }

        .draggable.locked {
            border-color: var(--workspace-locked-border);
            cursor: not-allowed;
            opacity: 0.92;
        }

        /* "hidden" must win over the display rules below: the resize handle belongs to the
           selected item only. */
        .resize-handle[hidden] {
            display: none !important;
        }

        .delete-btn {
            width: 44px;
            height: 44px;
            flex: none;
            border-radius: 6px;
            background: var(--bg-surface);
            color: #dc2626;
            border: none;
            cursor: pointer;
            font-family: inherit;
            font-weight: bold;
            font-size: 22px;
            line-height: 1;
        }

        .style-popup {
            position: absolute;
            /* Anchored by its bottom edge: when it wraps to two rows on a phone it grows
               upward, never down over the item being styled. */
            bottom: calc(100% + 10px);
            inset-inline-start: 50%;
            transform: translateX(calc(-50% + var(--popup-shift, 0px)));
            /* One row sized to its buttons (not to the small annotation it hangs from);
               wraps only on a screen narrower than the row. */
            width: max-content;
            max-width: calc(100vw - 24px);
            flex-wrap: wrap;
            background: var(--workspace-style-popup-bg);
            border-radius: 8px;
            /* Tight enough for a date's six controls in one row at 360 px. */
            padding: 4px;
            display: flex;
            gap: 2px;
            z-index: 200;
            box-shadow: var(--shadow-floating);
        }

        .style-tool-btn {
            background: transparent;
            border: 1px solid var(--workspace-style-tool-border);
            color: var(--workspace-style-tool-text);
            width: 40px;
            height: 44px;
            border-radius: 6px;
            font-family: inherit;
            cursor: pointer;
        }

        .style-tool-words {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            width: auto;
            padding: 0 12px;
            font-size: 0.85rem;
            font-weight: 600;
            white-space: nowrap;
        }

        .style-tool-btn.is-active {
            background: var(--primary);
        }

        .style-tool-btn-bold {
            font-weight: bold;
        }

        .style-tool-select {
            background: transparent;
            border: 1px solid var(--workspace-style-tool-border);
            color: var(--workspace-style-tool-text);
            height: 44px;
            max-width: 108px;
            border-radius: 6px;
            font-family: inherit;
            cursor: pointer;
        }

        .style-tool-color {
            background: transparent;
            border: 1px solid var(--workspace-style-tool-border);
            height: 44px;
            width: 44px;
            border-radius: 6px;
            cursor: pointer;
            padding: 0;
        }

        .resize-handle {
            position: absolute;
            box-sizing: border-box;
            bottom: -11px;
            inset-inline-end: -11px;
            width: 20px;
            height: 20px;
            background: var(--primary);
            border: 3px solid var(--bg-surface);
            border-radius: 50%;
            cursor: nwse-resize;
            box-shadow: var(--shadow-raised);
        }

        /* A small dot to see, a 44 px area to touch. It grows away from the item, so that a
           small item can still be picked up. */
        .resize-handle::after {
            content: '';
            position: absolute;
            inset: -3px -27px -27px -3px;
        }

        .draggable-stamp {
            width: 100%;
            display: block;
            pointer-events: none;
        }

        .prompt-input {
            margin-bottom: 20px;
        }

        .code-field {
            margin-bottom: 12px;
            text-align: center;
            font-size: 1.4rem;
            font-weight: 600;
            letter-spacing: 0.3em;
        }

        .code-matched {
            display: flex;
            align-items: center;
            gap: 8px;
            font-weight: 600;
        }

        .code-hint {
            margin: 12px 0 0;
            font-size: 0.85rem;
        }

        .stamp-presets {
            display: flex;
            gap: 14px;
            flex-wrap: wrap;
            margin: 14px 0;
        }

        .stamp-library-btn {
            width: 100%;
            margin-top: 10px;
        }

        .stamp-preset {
            position: relative;
            width: 96px;
            min-height: 84px;
            border: 1px solid var(--border);
            border-radius: var(--radius-md);
            background: var(--bg-surface);
            cursor: pointer;
            padding: 8px 6px 6px;
            box-sizing: border-box;
            text-align: center;
        }

        .stamp-preset.asking {
            border-color: #dc2626;
            background: var(--danger-bg);
        }

        .stamp-preset img {
            width: 100%;
            height: 50px;
            display: block;
            object-fit: contain;
            pointer-events: none;
        }

        .stamp-preset-name,
        .stamp-preset-ask {
            display: block;
            margin-top: 4px;
            font-size: 0.75rem;
            line-height: 1.2;
        }

        .stamp-preset-name {
            color: var(--text-main);
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }

        .stamp-preset-ask {
            padding: 4px;
            border-radius: 6px;
            background: #dc2626;
            color: #fff;
            font-weight: 700;
        }

        /* A small × to see, a 44 px area to touch. */
        .stamp-preset-delete {
            position: absolute;
            top: -12px;
            inset-inline-end: -12px;
            width: 44px;
            height: 44px;
            display: grid;
            place-items: center;
            border: none;
            background: transparent;
            cursor: pointer;
        }

        .stamp-preset-delete i {
            display: grid;
            place-items: center;
            width: 26px;
            height: 26px;
            border-radius: 50%;
            border: 1px solid #f5c2c2;
            background: var(--bg-surface);
            color: #dc2626;
            font-style: normal;
            font-weight: 700;
        }

        /* RTL for style popup */

        :host([dir="rtl"]) .style-popup {
            left: auto;
            right: 50%;
            transform: translateX(calc(50% + var(--popup-shift, 0px)));
        }

        .style-popup.below,
        .page-container[data-near-top] .style-popup {
            bottom: auto;
            top: 100%;
            margin-top: 10px;
        }

        .text-content {
            display: block;
            background: transparent;
            white-space: nowrap;
            font-family: 'Amiri', sans-serif;
            color: black;
            /* Exactly the box of the saved PDF: no padding, and the item's own border undone. */
            line-height: ${unsafeCSS(TEXT_LINE)};
            pointer-events: none;
            margin: -2px;
        }

        /* Text is shown at its true, often small, size: a larger area to tap and drag. */
        .draggable.text-item::before {
            content: '';
            position: absolute;
            inset: -12px -8px;
        }

        .toolbar-row {
            position: relative;
        }

        .panel-toggle.active {
            background: var(--primary) !important;
            color: var(--bg-surface) !important;
            border-color: var(--primary) !important;
            box-shadow: 0 0 0 3px var(--workspace-active-ring);
        }

        .panel-toggle.active svg {
            stroke: currentColor;
        }

        .btn.toggle.active {
            background: var(--primary) !important;
            color: var(--bg-surface) !important;
            border-color: var(--primary) !important;
        }

        /* Toolbar scroll indicator gradient. Not on the row of Finish: it does not scroll, and the
           fade washed out the edge of the button. */

        .toolbar-row:not(.secondary-tools)::after {
            content: '';
            position: absolute;
            right: 0;
            top: 0;
            bottom: 0;
            width: 30px;
            background: linear-gradient(to right, transparent, var(--workspace-toolbar-gradient-end));
            pointer-events: none;
            opacity: 0.8;
        }
    `];

    private onLangChanged = () => {
        const dir = i18n.lang === 'ar' ? 'rtl' : 'ltr';
        this.dir = dir;
        this.setAttribute('dir', dir);
        this.requestUpdate();
    };

    /** The phone was turned: new layout, and the page fits the new width (unless the user zoomed). */
    private onLayoutChange = async () => {
        this.phoneLayout = PHONE_LAYOUT.matches;
        this.sideways = SIDEWAYS.matches;
        if (this.userZoomed || this.totalPages === 0) return;
        await this.updateComplete;
        await this.fitPageToWidth();
        await this.renderPage();
    };

    connectedCallback() {
        super.connectedCallback();
        void this.loadStampPresets();
        if (this.activeSidebar === 'annotations' && this.annotations.length === 0) {
            this.activeSidebar = this.phoneLayout ? null : 'thumbnails';
            this.persistActiveSidebar();
        }
        PHONE_LAYOUT.addEventListener('change', this.onLayoutChange);
        SIDEWAYS.addEventListener('change', this.onLayoutChange);
        const dir = i18n.lang === 'ar' ? 'rtl' : 'ltr';
        this.dir = dir;
        this.setAttribute('dir', dir);
        window.addEventListener('lang-changed', this.onLangChanged);
        window.addEventListener('mousemove', this.handleGlobalMove);
        this.addEventListener('touchstart', this.startPinch, {capture: true, passive: false});
        window.addEventListener('touchmove', this.handleGlobalMove as any, {passive: false});
        window.addEventListener('mouseup', this.stopInteraction);
        window.addEventListener('touchend', this.stopInteraction);
        window.addEventListener('touchcancel', this.stopInteraction);
        window.addEventListener('keydown', this.handleKeyboard);
        document.addEventListener('visibilitychange', this.flushDraftWhenHidden);
        window.addEventListener('pagehide', this.flushDraftWhenHidden);
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        this._renderController?.abort();
        this._renderController = null;
        this.resetThumbnailState();
        PHONE_LAYOUT.removeEventListener('change', this.onLayoutChange);
        SIDEWAYS.removeEventListener('change', this.onLayoutChange);
        window.removeEventListener('lang-changed', this.onLangChanged);
        window.removeEventListener('mousemove', this.handleGlobalMove);
        this.removeEventListener('touchstart', this.startPinch, {capture: true});
        window.removeEventListener('touchmove', this.handleGlobalMove as any);
        window.removeEventListener('mouseup', this.stopInteraction);
        window.removeEventListener('touchend', this.stopInteraction);
        window.removeEventListener('touchcancel', this.stopInteraction);
        window.removeEventListener('keydown', this.handleKeyboard);
        document.removeEventListener('visibilitychange', this.flushDraftWhenHidden);
        window.removeEventListener('pagehide', this.flushDraftWhenHidden);
    }

    private queueDraft(work: () => Promise<unknown>) {
        this.draftQueue = this.draftQueue.then(work).catch((e) => console.warn('[OWQ][DRAFT]', e));
        return this.draftQueue;
    }

    /** Delete the stored draft of the document that was open before (the user agreed). */
    public dropStoredDraft(): Promise<unknown> {
        return this.queueDraft(() => { this.draftStoredPdf = null; return clearDraft(); });
    }

    /** Resolves when every pending draft write or delete is done. */
    public draftIdle(): Promise<void> {
        return this.draftQueue.then(() => undefined);
    }

    private scheduleDraftSave() {
        if (this.restoringDraft || !this.pdfName || !this.loadedBytes) return;
        if (this.draftTimer) clearTimeout(this.draftTimer);
        this.draftTimer = null;
        if (this.isDirty && this.hasEdits) {
            this.draftTimer = window.setTimeout(() => {
                this.draftTimer = null;
                void this.saveDraftNow();
            }, 500);
        } else if (this.draftOwned) {
            // Finished (saved) or every item removed: nothing left to keep.
            this.draftOwned = false;
            void this.queueDraft(() => { this.draftStoredPdf = null; return clearDraft(); });
        }
    }

    private saveDraftNow() {
        if (!this.pdfName || !this.loadedBytes?.byteLength || !this.isDirty || !this.hasEdits) return this.draftQueue;
        const name = this.pdfName;
        const bytes = this.loadedBytes;
        const state: DraftState = {
            version: 1,
            name,
            savedAt: new Date().toISOString(),
            annotations: this.annotations,
            includeAudit: this.includeAudit,
            includeFooter: this.includeFooter,
            validationMsg: this.validationMsg,
            isVerified: this.isVerified,
            previousHashManuallyVerified: this.previousHashManuallyVerified,
            handoverOpen: this.showHandoverModal,
        };
        this.draftOwned = true;
        return this.queueDraft(async () => {
            if (this.draftStoredPdf !== bytes) {
                const id = crypto.randomUUID();
                await writeDraftPdf({name, bytes, id}); // throws when storage is full: then no draft is offered
                this.draftStoredPdf = bytes;
                this.draftId = id;
            }
            await writeDraftState({...state, id: this.draftId});
        });
    }

    // Android may close the app soon after it goes to the background: save at once.
    private flushDraftWhenHidden = () => {
        if (document.visibilityState !== 'hidden' || !this.draftTimer) return;
        clearTimeout(this.draftTimer);
        this.draftTimer = null;
        void this.saveDraftNow();
    };

    /** Open a stored draft: the same PDF with the items and handover answer it had. */
    public async restoreDraft(draft: Draft) {
        this.restoringDraft = true;
        try {
            await this.loadPdf(draft.pdf.bytes, draft.pdf.name);
            const st = draft.state;
            this.annotations = st.annotations;
            this.includeAudit = st.includeAudit;
            this.includeFooter = st.includeFooter;
            this.validationMsg = st.validationMsg;
            this.isVerified = st.isVerified;
            this.previousHashManuallyVerified = st.previousHashManuallyVerified;
            if (!st.handoverOpen) {
                this.showHandoverModal = false;
                this.handoverResult = 'idle';
            }
            this.isDirty = true;
            this.draftOwned = true;
            this.draftStoredPdf = draft.pdf.bytes;
            this.draftId = draft.pdf.id ?? '';
            await this.updateComplete;
        } finally {
            this.restoringDraft = false;
        }
    }

    handleKeyboard = (e: KeyboardEvent) => {
        // Resolve the actual focused element across the shadow boundary — a
        // window-level listener sees the retargeted host as e.target, not the
        // inner control, so use composedPath()[0].
        const focused = (e.composedPath()[0] as HTMLElement | undefined);
        const focusedTag = focused?.tagName;

        // Never intercept while typing in a field or while any modal is open.
        if (focusedTag === 'INPUT' || focusedTag === 'TEXTAREA' || focusedTag === 'SELECT'
            || this.isAnyModalOpen) return;

        if ((e.ctrlKey || e.metaKey) && e.key === 'z') {
            e.preventDefault();
            this.undo();
            return;
        }
        if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || (e.shiftKey && e.key === 'Z'))) {
            e.preventDefault();
            this.redo();
            return;
        }

        if (e.key === 'Escape') {
            this.selectedIds = [];
            return;
        }

        // Tab: cycle through annotations on the current page — but only when focus
        // is on the workspace surface, not an interactive control. Hijacking Tab
        // while a button/link is focused broke normal toolbar/keyboard navigation.
        if (e.key === 'Tab') {
            if (focusedTag === 'BUTTON' || focusedTag === 'A' || focused?.getAttribute?.('role') === 'button') return;
            const pageAnns = this.annotations.filter(a => a.page === this.currentPage - 1);
            if (pageAnns.length > 0) {
                e.preventDefault();
                const lastSelected = this.selectedIds[this.selectedIds.length - 1];
                const idx = pageAnns.findIndex(a => a.id === lastSelected);
                let next: number;
                if (idx === -1) {
                    next = e.shiftKey ? pageAnns.length - 1 : 0;
                } else {
                    next = e.shiftKey
                        ? (idx - 1 + pageAnns.length) % pageAnns.length
                        : (idx + 1) % pageAnns.length;
                }
                this.selectedIds = [pageAnns[next].id];
            }
            return;
        }

        if (this.selectedIds.length === 0) return;

        // Delete selected annotation
        if (e.key === 'Delete' || e.key === 'Backspace') {
            e.preventDefault();
            const deletableIds = this.selectedIds.filter((id) => !this.isAnnotationLocked(id));
            if (deletableIds.length === 0) return;
            this.snapshot();
            this.annotations = this.annotations.filter(a => !deletableIds.includes(a.id));
            this.selectedIds = [];
            this.isDirty = true;
            return;
        }

        // Arrow keys: nudge selected annotation (Shift = 4× step)
        if (e.key.startsWith('Arrow')) {
            const annsToMove = this.annotations.filter(a => this.selectedIds.includes(a.id) && !a.lockedByChain);
            if (annsToMove.length === 0) return;
            e.preventDefault();
            if (!e.repeat) this.snapshot(); // Snapshot only on first keydown, not on hold
            const step = e.shiftKey ? 0.02 : 0.005;
            
            this.annotations = this.annotations.map(a => {
                // Only move selected AND unlocked annotations — chain-locked (prior
                // signer) annotations are immutable and must not be nudged even when
                // multi-selected alongside movable ones.
                if (this.selectedIds.includes(a.id) && !a.lockedByChain) {
                    let {xPct, yPct} = a;
                    const heightPct = (a.widthPct || 0) * (a.aspectRatio || 1);
                    if (e.key === 'ArrowLeft') xPct = Math.max(0, xPct - step);
                    else if (e.key === 'ArrowRight') xPct = Math.min(1 - a.widthPct, xPct + step);
                    else if (e.key === 'ArrowUp') yPct = Math.max(0, yPct - step);
                    else if (e.key === 'ArrowDown') yPct = Math.min(Math.max(0, 1 - heightPct), yPct + step);
                    return {...a, xPct, yPct};
                }
                return a;
            });
            this.isDirty = true;
        }
    };

    snapshot() {
        this.historyManager.snapshot(this.annotations);
    }

    undo() {
        this.annotations = this.historyManager.undo(this.annotations);
        this.selectedIds = [];
        this.isDirty = true;
    }

    redo() {
        this.annotations = this.historyManager.redo(this.annotations);
        this.selectedIds = [];
        this.isDirty = true;
    }

    async loadPdf(file: Uint8Array, name: string) {
        if (this.draftTimer) {
            // Keep the previous document's last edits before switching (e.g. "Open with").
            clearTimeout(this.draftTimer);
            this.draftTimer = null;
            void this.saveDraftNow();
        }
        this.draftOwned = false; // the stored draft (if any) belongs to the previous document
        // From here on nothing of the previous document may be saved with the new PDF, while
        // this one is still loading.
        this.isDirty = false;
        this.annotations = [];
        this.closeAllDialogs(); // a new document never inherits the previous one's dialogs
        pdfEngine.destroy();
        this.resetThumbnailState();
        this.clearCertificateSession();
        this.pdfName = name;
        this.loadedBytes = file;
        try {
            this.openedDocumentHash = await pdfEngine.getIntegrityAnchorHash(file);
        } catch (error) {
            // A password-protected PDF cannot be changed safely: stop now with a clear
            // message, not after the user did all the work (it used to fail at Finish).
            if (/is encrypted/i.test(String((error as Error)?.message ?? error))) {
                throw new Error(ENCRYPTED_PDF);
            }
            // Some Android WebView/PDF edge cases fail deterministic normalization.
            // Fall back to direct SHA-256 so the document can still be opened/signed.
            console.error('[OWQ][INTEGRITY_HASH_FALLBACK]', error);
            this.openedDocumentHash = await pdfEngine.getFileHash(file);
        }
        this.previousHashManuallyVerified = true;
        this.isVerified = false;
        this.validationMsg = null;
        this.lastSavedId = null;
        this.lastSavedHash = null;
        this.lastSavedCode = null;
        this.lastSaveTsaVerified = true;
        this.totalPages = await pdfEngine.load(file);
        const meta = await pdfEngine.readMetadataID(file);
        const existingID = meta.id;
        this.signaturesChain = meta.signatures || [];
        this.certificateWarning = meta.hasStandardSignature;
        this.oldAuditPages = this.signaturesChain.length > 0 ? await pdfEngine.countAuditPages(file).catch(() => 0) : 0;
        this.measureTextZoom();
        if (existingID || this.signaturesChain.length > 0) {
            this.includeAudit = true;
            this.detectedRefId = existingID || this.signaturesChain[this.signaturesChain.length - 1]?.refId || '';
            this.previousHashManuallyVerified = false;
            this.handoverHashInput = '';
            this.handoverResult = 'idle';
            // A banner, not a blocking question: the next signer usually never got a code
            // (step 6). Until a code is checked, the file counts as "not checked", the same
            // as skipping the question used to, so the audit page stays honest.
            this.validationMsg = i18n.t('handoverSkippedMsg').replace('{ref}', this.detectedRefId);
            this.isVerified = false;
            this.handoverBannerClosed = false;
        } else {
            this.includeAudit = false;
            this.detectedRefId = '';
        }
        this.currentPage = 1;
        this.userZoomed = false;
        this.scale = 1.0; // phones: fitted to the screen width once the page area is laid out
        this.annotations = [];
        this.selectedIds = [];
        if (this.activeSidebar === 'annotations') {
            this.activeSidebar = 'thumbnails';
            this.persistActiveSidebar();
        }
        this.isDirty = false;
        this.lastSaved = null;
        this.lastSavedBytes = null;
        this.historyManager.reset();

        const cleanName = safePdfName(name, 'document.pdf').replace(/_signed_\d{4}-\d{2}-\d{2}(_\d{4})?.*$/, '').replace(/\.pdf$/i, '');
        const now = new Date();
        // The local day, like the time next to it (the UTC day was yesterday's after midnight).
        const pad = (n: number) => String(n).padStart(2, '0');
        const datePart = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
        const timePart = now.toTimeString().slice(0, 5).replace(':', '');
        this.outputFilename = `${cleanName}_signed_${datePart}_${timePart}`;
        this.thumbnailURLs = new Array(this.totalPages).fill(null);

        await this.updateComplete;
        await this.fitPageToWidth();
        void this.renderPage();
        if (this.activeSidebar === 'thumbnails') {
            this.setupThumbnailObserver();
        }
        this.queueVisibleThumbnailsNow();
    }

    async checkHandover() {
        if (!this.loadedBytes || this.handoverChecking) return;
        this.handoverChecking = true;
        let result;
        try {
            result = await runHandoverCheck({
                handoverInput: this.handoverHashInput,
                loadedBytes: this.loadedBytes,
                signaturesChain: this.signaturesChain,
                detectedRefId: this.detectedRefId,
                deps: {
                    getFileHash: (bytes) => pdfEngine.getFileHash(bytes),
                    getSixDigitCode: (hash) => pdfEngine.getSixDigitCode(hash),
                    verifySignatureChain: (bytes) => pdfEngine.verifySignatureChain(bytes),
                },
            });
        } catch (e) {
            // A malformed assertion or engine error must not freeze the modal with
            // a live Verify button and no feedback.
            console.error('Handover check failed', e);
            this.handoverResult = 'fail';
            this.isVerified = false;
            this.validationMsg = i18n.t('handoverCheckError');
            this.handoverFailMsg = this.validationMsg;
            this.toast(i18n.t('handoverCheckError'));
            return;
        } finally {
            this.handoverChecking = false;
        }

        this.handoverResult = result.handoverResult;
        this.isVerified = result.isVerified;
        this.previousHashManuallyVerified = result.previousHashManuallyVerified;
        const validationBase = result.validationMessageKey === 'handoverVerifiedMsg'
            ? i18n.t('handoverVerifiedMsg')
            : result.validationMessageKey === 'handoverChainFailMsg'
                ? i18n.t('handoverChainFailMsg')
                : i18n.t('handoverMismatchMsg');
        this.validationMsg = validationBase.replace('{ref}', this.detectedRefId);
        this.handoverFailMsg = result.validationMessageKey === 'handoverMismatchMsg' ? i18n.t('statusMismatch') : this.validationMsg;

        if (result.shouldAutoClose) {
            setTimeout(() => {
                this.closeHandoverModal(false);
            }, 1500);
        }
    }

    // Phones: open the page at the width of the page area, so it is not cut off at the sides
    // (bug O3; in Arabic the left part could not even be scrolled to). Never above 100 %.
    private async fitPageToWidth() {
        if (this.totalPages === 0) return;
        if (!this.phoneLayout) {
            this.scale = 1;
            this.minZoom = MIN_ZOOM;
            return;
        }
        const area = this.shadowRoot?.querySelector('.viewport') as HTMLElement | null;
        if (!area) return;
        const {width} = await pdfEngine.getPageSize(this.currentPage);
        const style = getComputedStyle(area);
        const available = area.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        if (available > 0 && width > 0) this.scale = Math.min(1, available / (width * 1.5));
        this.minZoom = Math.min(MIN_ZOOM, this.scale);
    }

    // Keep the annotation style toolbar inside the page area: it was wider than a phone's
    // free space and ran off the edge, or under the sidebar in Arabic (bugs O3, R1).
    private keepStylePopupsOnScreen() {
        const area = this.shadowRoot?.querySelector('.viewport') as HTMLElement | null;
        const popups = this.shadowRoot?.querySelectorAll<HTMLElement>('.style-popup');
        if (!area || !popups?.length) return;
        const a = area.getBoundingClientRect();
        const margin = 8;
        for (const popup of popups) {
            popup.style.removeProperty('--popup-shift');
            // Above the item by default; below it when there is no room above.
            popup.classList.remove('below');
            if (popup.getBoundingClientRect().top < a.top + margin) popup.classList.add('below');
            const p = popup.getBoundingClientRect();
            let shift = 0;
            if (p.right > a.right - margin) shift = (a.right - margin) - p.right;
            if (p.left + shift < a.left + margin) shift = (a.left + margin) - p.left;
            if (shift) popup.style.setProperty('--popup-shift', `${shift}px`);
        }
    }

    async renderPage() {
        if (!this.canvas) return;
        // Cancel any in-flight render before starting a new one. Rapid page
        // switches previously ran concurrent render tasks on the same canvas
        // (pdf.js throws "Cannot use the same canvas...") and could land a stale
        // page or clear the skeleton early.
        this._renderController?.abort();
        const controller = new AbortController();
        this._renderController = controller;
        this.isRendering = true;
        try {
            const renderScale = this.pixelsPerPoint;
            // Sharp on phones: up to 2 device pixels per screen pixel, at most 8 megapixels.
            await pdfEngine.renderPage(this.currentPage, this.canvas, renderScale, {
                signal: controller.signal,
                pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
                maxPixels: 8_000_000,
            });
        } catch (e) {
            // A superseded render was cancelled — ignore it and let the newer
            // render own the canvas and the isRendering flag.
            if (controller.signal.aborted) return;
            throw e;
        } finally {
            if (this._renderController === controller) {
                this.isRendering = false;
                this._renderController = null;
            }
        }
    }

    async generateThumbnails() {
        if (this.totalPages === 0) return;
        if (this.thumbnailURLs.length !== this.totalPages) {
            this.thumbnailURLs = new Array(this.totalPages).fill(null);
        }
        this.setupThumbnailObserver();
        this.queueVisibleThumbnailsNow();
    }

    updated(changed: Map<string, unknown>) {
        this.keepStylePopupsOnScreen();
        if (changed.has('selectedIds') && this.styleBarExpanded) this.styleBarExpanded = false;
        if (['annotations', 'includeAudit', 'includeFooter', 'isDirty', 'validationMsg', 'showHandoverModal']
            .some((key) => changed.has(key))) {
            this.scheduleDraftSave();
        }
        if (changed.has('showProofModal') && this.showProofModal) {
            // The verification details always start closed when the Saved sheet opens.
            const details = this.shadowRoot?.querySelector<HTMLDetailsElement>('.saved-details');
            if (details) details.open = false;
        }
        if (changed.has('currentPage') && this.activeSidebar === 'thumbnails') {
            this.ensureThumbPageVisible(this.currentPage);
            this.scheduleThumbObserverRefresh();
        }
        if (changed.has('activeSidebar')) {
            if (this.activeSidebar === 'thumbnails') {
                this.setupThumbnailObserver();
                this.queueVisibleThumbnailsNow();
            } else {
                this.disconnectThumbnailObserver();
            }
        }
        if (this.activeSidebar === 'thumbnails'
            && (changed.has('totalPages') || changed.has('activeSidebar') || changed.has('thumbPanelClientHeight') || changed.has('thumbnailURLs'))) {
            this.measureThumbItemPitch();
        }
        if (changed.has('thumbPanelScrollTop') || changed.has('thumbPanelClientHeight')) {
            this.scheduleThumbObserverRefresh();
        }
        if (changed.has('annotations') && this.activeSidebar === 'annotations' && this.annotations.length === 0) {
            this.activeSidebar = 'thumbnails';
            this.persistActiveSidebar();
        }
        if (changed.has('selectedIds') && this.selectedIds.length === 0) {
            this.isMultiSelectMode = false;
        }
    }

    private setupThumbnailObserver() {
        if (this.activeSidebar !== 'thumbnails' || this.totalPages === 0) return;
        const panel = this.shadowRoot?.querySelector('.thumb-panel');
        if (!panel) return;
        if (this.thumbPanelClientHeight !== (panel as HTMLElement).clientHeight) {
            this.thumbPanelClientHeight = (panel as HTMLElement).clientHeight;
        }

        this.disconnectThumbnailObserver();
        this.thumbVisiblePages.clear();
        this.thumbObserver = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                const pageAttr = (entry.target as HTMLElement).dataset.page;
                if (!pageAttr) continue;
                const page = Number(pageAttr);
                if (!Number.isFinite(page)) continue;
                if (entry.isIntersecting) {
                    this.thumbVisiblePages.add(page);
                } else {
                    this.thumbVisiblePages.delete(page);
                }
            }
            this.scheduleThumbnailQueueFlush();
        }, {
            root: panel,
            rootMargin: '160px 0px',
            threshold: 0.01
        });

        for (const el of panel.querySelectorAll('.thumb-item[data-page]')) {
            this.thumbObserver.observe(el);
        }
    }

    private disconnectThumbnailObserver() {
        if (this.thumbObserver) {
            this.thumbObserver.disconnect();
            this.thumbObserver = null;
        }
        if (this.thumbRenderAbortController) {
            this.thumbRenderAbortController.abort();
            this.thumbRenderAbortController = null;
        }
        if (this.thumbQueueTimer != null) {
            window.clearTimeout(this.thumbQueueTimer);
            this.thumbQueueTimer = null;
        }
        this.thumbVisiblePages.clear();
        this.thumbQueuedPages.clear();
        this.thumbRenderingPages.clear();
        if (this.thumbObserverRefreshTimer != null) {
            window.clearTimeout(this.thumbObserverRefreshTimer);
            this.thumbObserverRefreshTimer = null;
        }
        this.thumbRenderToken++;
    }

    private scheduleThumbObserverRefresh() {
        if (this.activeSidebar !== 'thumbnails') return;
        if (this.thumbObserverRefreshTimer != null) {
            window.clearTimeout(this.thumbObserverRefreshTimer);
        }
        this.thumbObserverRefreshTimer = window.setTimeout(() => {
            this.thumbObserverRefreshTimer = null;
            this.setupThumbnailObserver();
            this.queueVisibleThumbnailsNow();
        }, 40);
    }

    private scheduleThumbnailQueueFlush() {
        if (this.thumbQueueTimer != null) {
            window.clearTimeout(this.thumbQueueTimer);
        }
        this.thumbQueueTimer = window.setTimeout(() => {
            this.thumbQueueTimer = null;
            this.queueVisibleThumbnailsNow();
        }, 80);
    }

    private queueVisibleThumbnailsNow() {
        if (this.activeSidebar !== 'thumbnails' || this.totalPages === 0) return;
        let focused: number[] = [];
        if (this.thumbVisiblePages.size > 0) {
            focused = Array.from(this.thumbVisiblePages).sort((a, b) => a - b);
        } else {
            const windowed = this.getThumbVirtualWindow();
            if (windowed.endPage >= windowed.startPage) {
                const winCount = windowed.endPage - windowed.startPage + 1;
                focused = Array.from({length: winCount}, (_, i) => windowed.startPage + i);
            } else {
                focused = [this.currentPage];
            }
        }
        const targets = new Set<number>(focused);
        for (const page of focused) {
            if (page > 1) targets.add(page - 1);
            if (page < this.totalPages) targets.add(page + 1);
        }
        const panelHeight = this.thumbPanelClientHeight || 500;
        const approxTotalHeight = this.totalPages * this.thumbItemPitch;
        const nearBottom = (this.thumbPanelScrollTop + panelHeight) >= (approxTotalHeight - (this.thumbItemPitch * 2));
        const pages = Array.from(targets)
            .filter((page) => !this.thumbnailURLs[page - 1])
            .sort((a, b) => nearBottom ? b - a : a - b);
        this.thumbQueuedPages = new Set(pages);
        if (this.thumbRenderAbortController) {
            this.thumbRenderAbortController.abort();
            this.thumbRenderAbortController = null;
        }
        this.thumbRenderToken++;
        void this.processThumbnailQueue(this.thumbRenderToken);
    }

    private async processThumbnailQueue(token: number) {
        for (const page of Array.from(this.thumbQueuedPages)) {
            if (token !== this.thumbRenderToken) return;
            if (!this.thumbQueuedPages.has(page)) continue;
            if (this.thumbRenderingPages.has(page)) continue;
            if (this.thumbnailURLs[page - 1]) continue;
            this.thumbQueuedPages.delete(page);
            this.thumbRenderingPages.add(page);
            const abortController = new AbortController();
            this.thumbRenderAbortController = abortController;
            try {
                const url = await this.renderThumbnailBlobUrl(page, abortController.signal);
                if (token !== this.thumbRenderToken) {
                    URL.revokeObjectURL(url);
                    return;
                }
                const prev = this.thumbnailURLs[page - 1];
                if (prev) URL.revokeObjectURL(prev);
                const next = [...this.thumbnailURLs];
                next[page - 1] = url;
                this.thumbnailURLs = this.trimThumbnailCache(next);
            } catch (error) {
                if (!(error instanceof DOMException && error.name === 'AbortError')) {
                    // Keep placeholder if rendering fails.
                }
            } finally {
                if (this.thumbRenderAbortController === abortController) {
                    this.thumbRenderAbortController = null;
                }
                this.thumbRenderingPages.delete(page);
            }
            await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
        }
    }

    private async renderThumbnailBlobUrl(page: number, signal?: AbortSignal): Promise<string> {
        const offscreen = document.createElement('canvas');
        await pdfEngine.renderPage(page, offscreen, this.thumbScale, {signal});
        const blob = await new Promise<Blob>((resolve, reject) => {
            if (typeof offscreen.toBlob === 'function') {
                offscreen.toBlob((result) => {
                    if (result) {
                        resolve(result);
                        return;
                    }
                    try {
                        const dataUrl = offscreen.toDataURL('image/jpeg', 0.75);
                        resolve(this.dataUrlToBlob(dataUrl));
                    } catch (error) {
                        reject(error);
                    }
                }, 'image/jpeg', 0.75);
                return;
            }
            try {
                const dataUrl = offscreen.toDataURL('image/jpeg', 0.75);
                resolve(this.dataUrlToBlob(dataUrl));
            } catch (error) {
                reject(error);
            }
        });
        return URL.createObjectURL(blob);
    }

    private dataUrlToBlob(dataUrl: string): Blob {
        const parts = dataUrl.split(',');
        if (parts.length !== 2) throw new Error('thumb-data-url-invalid');
        const header = parts[0];
        const payload = parts[1];
        const mimeMatch = header.match(/data:(.*?);base64/);
        const mime = mimeMatch?.[1] || 'image/jpeg';
        const binary = atob(payload);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return new Blob([bytes], {type: mime});
    }

    private trimThumbnailCache(urls: Array<string | null>): Array<string | null> {
        const loadedPages: number[] = [];
        for (let i = 0; i < urls.length; i++) {
            if (urls[i]) loadedPages.push(i + 1);
        }
        if (loadedPages.length <= this.maxThumbnailBlobUrls) return urls;

        const keepPages = new Set<number>();
        const pinPage = (p: number) => {
            if (p >= 1 && p <= this.totalPages) keepPages.add(p);
        };
        pinPage(this.currentPage);
        pinPage(this.currentPage - 1);
        pinPage(this.currentPage + 1);
        pinPage(this.currentPage - 2);
        pinPage(this.currentPage + 2);
        for (const p of this.thumbVisiblePages) {
            pinPage(p);
            pinPage(p - 1);
            pinPage(p + 1);
        }

        const distanceToFocus = (page: number) => {
            if (keepPages.has(page)) return -1;
            const anchors = [this.currentPage, ...Array.from(this.thumbVisiblePages)];
            let min = Number.POSITIVE_INFINITY;
            for (const anchor of anchors) {
                min = Math.min(min, Math.abs(anchor - page));
            }
            return min;
        };

        const evictable = loadedPages
            .filter((p) => !keepPages.has(p))
            .sort((a, b) => distanceToFocus(b) - distanceToFocus(a));

        let loadedCount = loadedPages.length;
        for (const page of evictable) {
            if (loadedCount <= this.maxThumbnailBlobUrls) break;
            const idx = page - 1;
            const current = urls[idx];
            if (!current) continue;
            URL.revokeObjectURL(current);
            urls[idx] = null;
            loadedCount--;
        }
        return urls;
    }

    private revokeThumbnailUrls() {
        for (const url of this.thumbnailURLs) {
            if (url) URL.revokeObjectURL(url);
        }
    }

    private resetThumbnailState() {
        this.disconnectThumbnailObserver();
        this.revokeThumbnailUrls();
        this.thumbnailURLs = [];
        this.thumbPanelScrollTop = 0;
        this.thumbPanelClientHeight = 0;
    }

    private onThumbPanelScroll = (e: Event) => {
        const panel = e.currentTarget as HTMLElement;
        this.measureThumbItemPitch();
        this.thumbPanelScrollTop = panel.scrollTop;
        this.thumbPanelClientHeight = panel.clientHeight;
        this.scheduleThumbnailQueueFlush();
    };

    // Distance from one rendered thumbnail row to the next (item height + gap).
    private measureThumbItemPitch() {
        const items = this.shadowRoot?.querySelectorAll<HTMLElement>('.thumb-panel .thumb-item[data-page]');
        if (!items || items.length < 2) return;
        const pitch = items[1].getBoundingClientRect().top - items[0].getBoundingClientRect().top;
        if (pitch > 0 && Math.abs(pitch - this.thumbItemPitch) > 0.5) this.thumbItemPitch = pitch;
    }

    private ensureThumbPageVisible(page: number) {
        const panel = this.shadowRoot?.querySelector('.thumb-panel') as HTMLElement | null;
        if (!panel) return;
        const top = (page - 1) * this.thumbItemPitch;
        const bottom = top + this.thumbItemPitch;
        const viewTop = panel.scrollTop;
        const viewBottom = viewTop + panel.clientHeight;
        if (top < viewTop) {
            panel.scrollTo({top, behavior: 'smooth'});
        } else if (bottom > viewBottom) {
            panel.scrollTo({top: bottom - panel.clientHeight, behavior: 'smooth'});
        }
    }

    private getThumbVirtualWindow() {
        if (this.totalPages === 0) {
            return {startPage: 1, endPage: 0, topSpacer: 0, bottomSpacer: 0};
        }
        const panelHeight = this.thumbPanelClientHeight || 500;
        const firstVisible = Math.floor(this.thumbPanelScrollTop / this.thumbItemPitch);
        const startIndex = Math.max(0, firstVisible - this.thumbVirtualOverscan);
        const visibleCount = Math.ceil(panelHeight / this.thumbItemPitch) + (this.thumbVirtualOverscan * 2);
        const endIndex = Math.min(this.totalPages - 1, startIndex + visibleCount - 1);
        return {
            startPage: startIndex + 1,
            endPage: endIndex + 1,
            topSpacer: startIndex * this.thumbItemPitch,
            bottomSpacer: Math.max(0, (this.totalPages - 1 - endIndex) * this.thumbItemPitch),
        };
    }

    changePage(offset: number) {
        const newPage = this.currentPage + offset;
        this.gotoPage(newPage);
    }

    gotoPage(page: number) {
        if (page >= 1 && page <= this.totalPages) {
            this.currentPage = page;
            this.selectedIds = [];
            void this.renderPage();
            if (this.viewport) {
                this.viewport.scrollTop = 0;
                this.viewport.scrollLeft = 0;
            }
        }
    }

    zoom(factor: number) {
        this.userZoomed = true;
        this.scale = Math.max(this.minZoom, Math.min(MAX_ZOOM, this.scale + factor));
        void this.renderPage();
    }

    /** The fitted page of a phone can be smaller than MIN_ZOOM: zooming out goes back to it. */
    minZoom = MIN_ZOOM;

    private pinch = new PinchZoom(this);

    applyZoom(scale: number) {
        this.userZoomed = true;
        // The old drawing takes the new size at once, so the page does not jump while the sharp
        // one is made.
        const grow = scale / this.scale;
        this.canvas.style.width = `${this.canvas.offsetWidth * grow}px`;
        this.canvas.style.height = `${this.canvas.offsetHeight * grow}px`;
        this.scale = scale;
        void this.renderPage();
    }

    private startPinch = (e: TouchEvent) => {
        if (e.touches.length !== 2 || !this.viewport || !e.composedPath().includes(this.viewport)) return;
        if (!this.pinch.begin(e)) return;
        if (e.cancelable) e.preventDefault();
        e.stopPropagation(); // the second finger must not pick up an item or clear the selection
    };

    applyToAllPages(id: string) {
        if (this.isAnnotationLocked(id)) return;
        this.snapshot();
        const applied = applyToAllPagesStore({
            annotations: this.annotations,
            id,
            totalPages: this.totalPages,
            generateId: () => this.generateId(),
        });
        if (applied.addedCount > 0) {
            this.annotations = applied.annotations;
            this.isDirty = true;
            this.toast(i18n.t('appliedToPages').replace('{count}', applied.addedCount.toString()));
        }
    }

    /** False when nothing was added (the page shown is an old audit page). */
    addAnnotation(type: AnnotationType, data: string, aspectRatio = 1, widthPct?: number): boolean {
        if (this.oldAuditPages > 0 && this.currentPage > this.totalPages - this.oldAuditPages) {
            // Finish replaces this page with a fresh one: anything placed here would be lost.
            this.toast(i18n.t('auditPageReplaced'));
            return false;
        }
        this.snapshot();
        HapticService.impact();
        const newAnn = createCenteredAnnotation({
            type,
            data,
            aspectRatio,
            widthPct,
            currentPage: this.currentPage,
            pageRect: this.container.getBoundingClientRect(),
            viewportRect: this.viewport.getBoundingClientRect(),
            generateId: () => this.generateId(),
            existing: this.annotations,
        });
        if (type === 'date' || type === 'identity') newAnn.fontSize = NEW_TEXT_SIZE;

        this.annotations = [...this.annotations, newAnn];
        this.selectedIds = [newAnn.id];
        this.isDirty = true;
        return true;
    }

    addTextAnnotation() {
        const text = i18n.t('enterText');
        this.addAnnotation('date', text, 0.5);
    }

    handleTextEdit(id: string, currentText: string | undefined) {
        this.customPrompt = {
            show: true,
            title: i18n.t('editText'),
            value: currentText || '',
            placeholder: i18n.t('typeHerePlaceholder'),
            isIdentity: false,
            targetId: id
        };
    }

    deleteAnnotation(id: string) {
        if (this.isAnnotationLocked(id)) return;
        this.snapshot();
        HapticService.impact();
        this.annotations = deleteAnnotationById(this.annotations, id);
        if (this.selectedIds.includes(id)) {
            this.selectedIds = this.selectedIds.filter(selId => selId !== id);
        }
        this.isDirty = true;
    }

    updateStyle(id: string, style: Partial<Annotation>) {
        if (this.isAnnotationLocked(id)) return;
        this.snapshot();
        this.annotations = applyAnnotationStyle(this.annotations, id, style);
        this.isDirty = true;
    }

    onContainerClick(e: Event) {
        const target = e.target as Element;
        if (target.closest('.draggable') || target.closest('.style-popup')) return;
        this.selectedIds = [];
        this.isMultiSelectMode = false;
    }

    private getPointFromEvent(e: MouseEvent | TouchEvent) {
        if ('touches' in e) {
            const t = e.touches[0] || (e as TouchEvent).changedTouches?.[0];
            if (!t) return {x: 0, y: 0};
            return {x: t.clientX, y: t.clientY};
        }
        return {x: (e as MouseEvent).clientX, y: (e as MouseEvent).clientY};
    }

    updateMarqueeSelection(append: boolean) {
        if (!this.container) return;
        const box = this.interactionManager.marqueeBox;
        if (!box) return;
        const left = box.left;
        const right = box.left + box.width;
        const top = box.top;
        const bottom = box.top + box.height;

        const hitIds: string[] = [];
        const nodes = this.shadowRoot?.querySelectorAll<HTMLElement>('.page-container .draggable') || [];
        nodes.forEach((node) => {
            const annId = node.dataset.annId;
            if (!annId) return;
            const nodeLeft = node.offsetLeft;
            const nodeTop = node.offsetTop;
            const nodeRight = nodeLeft + node.offsetWidth;
            const nodeBottom = nodeTop + node.offsetHeight;
            const intersects = nodeLeft <= right && nodeRight >= left && nodeTop <= bottom && nodeBottom >= top;
            if (intersects) hitIds.push(annId);
        });

        if (append) {
            this.selectedIds = Array.from(new Set([...(this.interactionManager as any).marqueeBaseIds, ...hitIds]));
            return;
        }
        this.selectedIds = hitIds;
    }

    private startMarqueeSelection(e: MouseEvent) {
        if (e.button !== 0) return;
        const target = e.target as Element;
        if (target.closest('.draggable') || target.closest('.style-popup')) return;
        if (!this.container) return;

        const rect = this.container.getBoundingClientRect();
        const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
        const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
        this.interactionManager.startMarquee(x, y, e.shiftKey);
        e.preventDefault();
    }

    startDrag(e: MouseEvent | TouchEvent, id: string) {
        if (this.isAnnotationLocked(id)) return;
        const target = e.target as Element;
        const isControl = !!target.closest('.delete-btn') || !!target.closest('.resize-handle') || !!target.closest('.style-popup');

        if (isControl) {
            e.stopPropagation(); // Stop bubbling to prevent viewport from clearing selectedId
            return;
        }

        if (e.cancelable) e.preventDefault();
        e.stopPropagation();

        const isShift = 'shiftKey' in e ? e.shiftKey : false;
        
        const applySelection = (multi: boolean) => {
            if (multi) {
                if (this.selectedIds.includes(id)) {
                    this.selectedIds = this.selectedIds.filter(i => i !== id);
                } else {
                    this.selectedIds = [...this.selectedIds, id];
                }
            } else {
                if (!this.selectedIds.includes(id)) {
                    this.selectedIds = [id];
                }
            }
        };

        if ('touches' in e) {

            if (this.isMultiSelectMode) {
                applySelection(true);
                return;
            }
            // Touch device: start a long-press timer for multi-select
            applySelection(false); // Default to single select initially
            const startPoint = this.getPointFromEvent(e);
            this.touchDragStart = {x: startPoint.x, y: startPoint.y};
            this.touchTimer = setTimeout(() => {

                this.isMultiSelectMode = true;
                HapticService.impact();
                if (!this.selectedIds.includes(id)) {
                    this.selectedIds = [...this.selectedIds, id];
                }
            }, 500);
        } else {
            // Mouse device: use Shift key
            applySelection(isShift);
        }
        
        const ann = this.annotations.find((a) => a.id === id);
        if (ann) {
            this.interactionManager.startDragging(e, id, ann);
        }
    }

    startResize(e: MouseEvent | TouchEvent, id: string) {
        if (this.isAnnotationLocked(id)) return;
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
        this.interactionManager.startResizing(id);
    }

    handleGlobalMove = (e: MouseEvent | TouchEvent) => {
        if ('touches' in e && this.touchTimer && this.touchDragStart && e.touches.length > 0) {
            const dx = e.touches[0].clientX - this.touchDragStart.x;
            const dy = e.touches[0].clientY - this.touchDragStart.y;
            if ((dx * dx + dy * dy) > (12 * 12)) {
                clearTimeout(this.touchTimer);
                this.touchTimer = null;
            }
        }
        if ('touches' in e && this.pinch.move(e)) {
            if (e.cancelable) e.preventDefault();
            return;
        }
        this.interactionManager.handleGlobalMove(e);
    };

    stopInteraction = () => {
        if (this.touchTimer) {
            clearTimeout(this.touchTimer);
            this.touchTimer = null;
        }
        this.touchDragStart = null;
        this.pinch.end();
        this.interactionManager.stopInteraction();
    };

    openSignModal() {
        this._triggerModal('signature');
    }

    openInitialsModal() {
        this._triggerModal('initials');
    }

    private resolveDrawnAnnotationWidthPct(mode: 'signature' | 'initials', payload: DrawnSignaturePayload): number {
        const baseWidthPct = mode === 'initials' ? 0.15 : 0.25;
        const minWidthPct = mode === 'initials' ? 0.07 : 0.12;
        const maxWidthPct = mode === 'initials' ? 0.18 : 0.3;
        const widthScale = payload.padWidth > 0 ? payload.cropWidth / payload.padWidth : 1;
        return Math.min(maxWidthPct, Math.max(minWidthPct, baseWidthPct * widthScale));
    }

    _triggerModal(mode: 'signature' | 'initials') {
        const modal = document.createElement('signature-modal') as any;
        modal.mode = mode;
        modal.addEventListener('signed', (e: CustomEvent<string | DrawnSignaturePayload>) => {
            const detail = e.detail;
            const dataUrl = typeof detail === 'string' ? detail : detail.dataUrl;
            const img = new Image();
            img.onload = () => {
                if (img.width > 0 && img.height > 0) {
                    const widthPct = typeof detail === 'string'
                        ? undefined
                        : this.resolveDrawnAnnotationWidthPct(mode, detail);
                    this.addAnnotation(mode, dataUrl, img.height / img.width, widthPct);
                }
            };
            img.onerror = () => console.error('Failed to load signature image');
            img.src = dataUrl;
        });
        document.body.appendChild(modal);
    }

    addDateStamp() {
        const now = new Date();
        const format = preferences.getDateFormat();
        if (!this.addAnnotation('date', formatSigningDate(now, i18n.lang, format), 0.3)) return;
        const placed = this.annotations[this.annotations.length - 1];
        this.annotations = [...this.annotations.slice(0, -1), {...placed, dateFormat: format, dateIso: now.toISOString()}];
    }

    /** Show a placed date in another format; the choice is remembered for the next date. */
    changeDateFormat(id: string, format: DateFormat) {
        const ann = this.annotations.find((a) => a.id === id);
        if (!ann?.dateIso || this.isAnnotationLocked(id)) return;
        this.snapshot();
        this.updateAnnotation(id, {data: formatSigningDate(new Date(ann.dateIso), i18n.lang, format), dateFormat: format});
        preferences.setDateFormat(format);
    }

    openCertificatePicker() {
        this.certInput?.click();
    }

    private wipePendingCertificate() {
        if (this.pendingCertificateBytes) this.pendingCertificateBytes.fill(0);
        this.pendingCertificateBytes = null;
        this.pendingCertificateName = '';
        this.certificatePassword = '';
    }

    private clearCertificateSession() {
        wipeCertificateConfig(this.certificateConfig);
        this.certificateConfig = null;
        this.certificateReady = false;
        this.certificateFileName = '';
        this.wipePendingCertificate();
    }

    async handleCertificateUpload(e: Event) {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        input.value = '';
        if (!file) return;
        try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            this.pendingCertificateBytes = bytes;
            this.pendingCertificateName = file.name;
            this.certificatePassword = '';
            this.showCertificateModal = true;
        } catch {
            this.toast(i18n.t('certReadFailed'));
        }
    }

    async confirmCertificatePassword() {
        if (!this.pendingCertificateBytes) {
            this.toast(i18n.t('certReadFailed'));
            return;
        }
        if (!this.certificatePassword) {
            this.toast(i18n.t('certPasswordRequired'));
            return;
        }
        try {
            await validatePkcs12Certificate({
                p12Bytes: this.pendingCertificateBytes,
                password: this.certificatePassword,
            });
            wipeCertificateConfig(this.certificateConfig);
            this.certificateConfig = null;
            this.certificateReady = false;
            this.certificateFileName = '';
            this.certificateConfig = {
                p12Bytes: this.pendingCertificateBytes,
                password: this.certificatePassword,
                signerName: preferences.getUserEmail('User'),
            };
            this.certificateReady = true;
            this.certificateFileName = this.pendingCertificateName;
            this.pendingCertificateBytes = null;
            this.pendingCertificateName = '';
            this.certificatePassword = '';
            this.showCertificateModal = false;
            this.toast(i18n.t('certReady'));
        } catch {
            this.toast(i18n.t('certInvalidPassword'));
        }
    }

    closeCertificateModal() {
        this.showCertificateModal = false;
        this.wipePendingCertificate();
    }

    private toast(msg: string) {
        this.dispatchEvent(new CustomEvent('toast', {detail: msg, bubbles: true, composed: true}));
    }

    private getExecuteSaveDeps() {
        return {
            saveProfessional: (...args: any[]) => (pdfEngine.saveProfessional as any)(...args),
        };
    }

    private getFinalizeSaveDeps() {
        return {
            savePdf: (filename: string, data: Uint8Array) => fileService.savePdf(filename, data),
            isNativePlatform,
            toast: (msg: string) => this.toast(msg),
            messages: {
                savedMsg: i18n.t('savedMsg'),
            },
            hapticSuccess: () => HapticService.success(),
        };
    }

    private getShareLatestDeps() {
        return {
            sharePdf: (file: { filename: string; uri?: string }, bytes?: Uint8Array) => fileService.sharePdf(file, bytes),
            toast: (msg: string) => this.toast(msg),
            messages: {
                noChanges: i18n.t('noChanges'),
            },
        };
    }

    public reset() {
        // Leaving the editor (after Finish, or "leave without saving"): the draft goes too.
        if (this.draftTimer) clearTimeout(this.draftTimer);
        this.draftTimer = null;
        if (this.draftOwned) void this.queueDraft(() => { this.draftStoredPdf = null; return clearDraft(); });
        this.draftOwned = false;
        this.closeAllDialogs();
        pdfEngine.destroy();
        this.resetThumbnailState();
        this.clearCertificateSession();
        this.annotations = [];
        this.signaturesChain = [];
        this.historyManager.reset();
        this.lastSaved = null;
        this.lastSavedBytes = null;
        this.pdfName = '';
        this.outputFilename = '';
        this.isDirty = false;
        this.isVerified = false;
        this.lastSavedCode = null;
        this.lastSaveTsaVerified = true;
        this.previousHashManuallyVerified = true;
        this.openedDocumentHash = '';
        this.totalPages = 0;
        this.currentPage = 1;
        if (this.canvas) {
            this.canvas.getContext('2d')?.clearRect(0, 0, this.canvas.width, this.canvas.height);
            this.canvas.width = 0;
            this.canvas.height = 0;
        }
    }

    async saveDocument(opts?: { silentWeb?: boolean; showToast?: boolean; suppressProofModal?: boolean }) {
        if (!this.hasEdits) {
            this.toast(i18n.t('noChanges'));
            return;
        }
        // Guard against re-entrant saves (a second tap while the first is running).
        if (this.isSaving) return;
        this.isSaving = true;
        console.error('[OWQ][SAVE_START]');

        this.dispatchEvent(new CustomEvent('set-loading', {detail: true, bubbles: true, composed: true}));
        await new Promise((r) => setTimeout(r, 50));
        const certificateConfig = this.certificateConfig
            ? {
                p12Bytes: new Uint8Array(this.certificateConfig.p12Bytes),
                password: this.certificateConfig.password,
                signerName: this.certificateConfig.signerName,
            }
            : undefined;

        try {
            const executed = await executeSave({
                deps: this.getExecuteSaveDeps(),
                annotations: this.annotations,
                pdfName: this.pdfName,
                includeAudit: this.includeAudit,
                includeFooter: this.includeFooter,
                validationMsg: this.validationMsg,
                signaturesChain: this.signaturesChain,
                previousHashManuallyVerified: this.previousHashManuallyVerified,
                openedDocumentHash: this.openedDocumentHash,
                certificateConfig,
            });
            await this.finishSave(executed.result, opts);
            console.error('[OWQ][SAVE_SUCCESS]');
        } catch (e: any) {
            console.error('[OWQ][SAVE_FAILED]');
            console.error('Save Error', e);
            const msg = String(e?.message ?? e);
            if (e?.code === 'STORAGE_PERMISSION') this.toast(i18n.t('storagePermissionNeeded'));
            else this.toast(msg.includes('OOM') ? i18n.t('outOfMemory') : `${i18n.t('errorSaving')}: ${msg}`);
            this.dispatchEvent(new CustomEvent('set-loading', {detail: false, bubbles: true, composed: true}));
        } finally {
            if (certificateConfig) {
                wipeCertificateConfig(certificateConfig);
                this.clearCertificateSession();
            }
            this.isSaving = false;
        }
    }

    private async finishSave(result: {pdfBytes: Uint8Array, docId: string, finalHash: string, finalCode: string, signatures: SignaturePayload[]}, opts?: { silentWeb?: boolean; showToast?: boolean; suppressProofModal?: boolean }) {
        const silentWeb = !!opts?.silentWeb;
        // The "Saved" sheet already says the file is saved, so no toast by default.
        const showToast = opts?.showToast ?? false;
        const suppressProofModal = !!opts?.suppressProofModal;
        const finalized = await finalizeSave({
            deps: this.getFinalizeSaveDeps(),
            result,
            outputFilename: this.outputFilename,
            silentWeb,
            showToast,
        });
        this.lastSaved = finalized.saved;
        this.lastSavedBytes = finalized.savedBytes;
        this.isDirty = false;
        this.lastSavedId = result.docId;
        this.lastSavedHash = result.finalHash;
        this.lastSavedCode = result.finalCode;
        const latestSig = result.signatures[result.signatures.length - 1];
        // tsaVerified is only true when an RFC-3161 token came back; offline/timeout
        // saves fall back to the device clock and must be flagged to the user.
        this.lastSaveTsaVerified = latestSig?.tsaVerified !== false;
        // The editor stays on the document as it was opened (its bytes, its signer history):
        // the items are still editable, so the next Finish must start again from there.
        // Switching to the saved file here added a signer at every Finish, and a draft made
        // afterwards held the items twice (audit Dec 2026).
        this.lastSaveCanShare = fileService.canShareFiles();
        this.showProofModal = !suppressProofModal;
        this.dispatchEvent(new CustomEvent('set-loading', {detail: false, bubbles: true, composed: true}));
    }

    handleStampUpload(e: Event) {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        if (file) {
            if (file.size > this.maxStampUploadBytes) {
                this.toast(i18n.t('stampFileTooLarge').replace('{size}', String(Math.floor(this.maxStampUploadBytes / (1024 * 1024)))));
                input.value = '';
                return;
            }
            const reader = new FileReader();
            reader.onerror = () => this.toast(i18n.t('errorReadingFile'));
            reader.onload = (evt) => {
                const img = new Image();
                img.onerror = () => this.toast(i18n.t('errorReadingFile'));
                img.onload = () => {
                    const pixels = img.width * img.height;
                    if (pixels > this.maxStampImagePixels) {
                        this.toast(i18n.t('stampImageTooLarge'));
                        return;
                    }
                    const canvas = document.createElement('canvas');
                    canvas.width = img.width;
                    canvas.height = img.height;
                    const ctx = canvas.getContext('2d');
                    if (ctx) {
                        ctx.drawImage(img, 0, 0);
                        const dataURL = canvas.toDataURL('image/png');
                        this.addStampFromDataUrl(dataURL, file.name);
                        canvas.remove();
                    }
                };
                img.src = evt.target?.result as string;
            };
            reader.readAsDataURL(file);
        }
        input.value = '';
    }

    private async loadStampPresets() {
        const presets = await loadPresetsFromDb('stamp');
        this.stampPresets = Array.isArray(presets) ? presets : [];
    }

    /** Change the saved stamps; the list on screen follows only what was really stored. */
    private async updateStampPresets(change: (stored: Array<{ id: string; name: string; dataURL: string }>) => Array<{ id: string; name: string; dataURL: string }>) {
        try {
            this.stampPresets = await updatePresets('stamp', change);
        } catch (e) {
            console.error('[OWQ] Could not save the stamps', e);
            this.toast(i18n.t('presetSaveFailed'));
        }
    }

    private clearStampToDelete() {
        if (this.stampDeleteTimer !== null) clearTimeout(this.stampDeleteTimer);
        this.stampDeleteTimer = null;
        this.stampToDelete = null;
    }

    private closeStampLibrary() {
        this.clearStampToDelete();
        this.showStampLibraryModal = false;
    }

    /** Two taps, as for saved signatures: the first one only asks. */
    private async requestDeleteStamp(id: string) {
        if (this.stampToDelete === id) {
            this.clearStampToDelete();
            await this.deleteStampPreset(id);
            return;
        }
        HapticService.selection();
        this.clearStampToDelete();
        this.stampToDelete = id;
        this.stampDeleteTimer = window.setTimeout(() => this.clearStampToDelete(), 3000);
    }

    private async deleteStampPreset(id: string) {
        await this.updateStampPresets((stored) => stored.filter((p) => p.id !== id));
    }

    private addStampFromPreset(preset: { id: string; name: string; dataURL: string }) {
        const img = new Image();
        img.onerror = () => this.toast(i18n.t('errorReadingFile'));
        img.onload = () => {
            if (img.width <= 0 || img.height <= 0) return;
            const pixels = img.width * img.height;
            if (pixels > this.maxStampImagePixels) {
                this.toast(i18n.t('stampImageTooLarge'));
                return;
            }
            this.addAnnotation('stamp', preset.dataURL, img.height / img.width);
            this.showStampLibraryModal = false;
        };
        img.src = preset.dataURL;
    }

    private async addStampFromDataUrl(dataURL: string, fileName: string) {
        const img = new Image();
        img.onerror = () => this.toast(i18n.t('errorReadingFile'));
        img.onload = async () => {
            if (img.width <= 0 || img.height <= 0) return;
            this.addAnnotation('stamp', dataURL, img.height / img.width);
            const cleanName = fileName.replace(/\.[^.]+$/, '').slice(0, 30) || i18n.t('addStamp');
            const existing = this.stampPresets.find((p) => p.dataURL === dataURL);
            if (!existing) {
                if (this.stampPresets.length >= this.maxStampPresetCount) {
                    this.toast(i18n.t('stampPresetLimitReached').replace('{count}', String(this.maxStampPresetCount)));
                    this.showStampLibraryModal = false;
                    return;
                }
                const nextTotalBytes = this.estimateStampPresetsBytes([...this.stampPresets, {id: 'next', name: cleanName, dataURL}]);
                if (nextTotalBytes > this.maxStampPresetTotalBytes) {
                    this.toast(i18n.t('stampPresetStorageFull'));
                    this.showStampLibraryModal = false;
                    return;
                }
                const stamp = {id: this.generateId(), name: cleanName, dataURL};
                await this.updateStampPresets((stored) => [...stored, stamp]);
            }
            this.showStampLibraryModal = false;
        };
        img.src = dataURL;
    }

    private estimateStampPresetsBytes(presets: Array<{ id: string; name: string; dataURL: string }>): number {
        let total = 0;
        for (const preset of presets) {
            const payload = preset.dataURL.split(',')[1] || '';
            total += Math.floor((payload.length * 3) / 4);
        }
        return total;
    }

    private openStampLibrary() {
        this.showStampLibraryModal = true;
    }

    private openStampPicker() {
        this.shadowRoot?.getElementById('stamp-input')?.click();
    }

    /**
     * Finish: save, then show the "Saved" sheet. When nothing changed since the
     * last save, reopen the sheet instead of writing the file again, so Share
     * stays one tap away after the sheet was closed.
     */
    async finish() {
        if (!this.isDirty && this.lastSavedBytes && this.lastSaved) {
            this.showProofModal = true;
            return;
        }
        await this.saveDocument();
    }

    // "Done" on the Saved sheet: the document is saved, so finishing means going back home
    // (bug N4: Finish never closed the document). Back, Escape or a tap outside the sheet
    // still keep the document open for more editing.
    doneAfterSave() {
        this.showProofModal = false;
        this.requestExit();
    }

    async shareFromSavedSheet() {
        this.showProofModal = false;
        await this.shareLatest();
    }

    async shareLatest() {
        await shareLatestDocument({
            deps: this.getShareLatestDeps(),
            hasEdits: this.hasEdits,
            isDirty: this.isDirty,
            lastSavedBytes: this.lastSavedBytes,
            lastSaved: this.lastSaved,
            saveIfNeeded: async () => {
                await this.saveDocument({silentWeb: false, showToast: false, suppressProofModal: false});
            },
        });
    }

    requestExit() {
        this.dispatchEvent(new CustomEvent('exit-workspace', {bubbles: true, composed: true}));
    }

    handleLangChange(e: Event) {
        i18n.setLanguage((e.target as HTMLSelectElement).value as any);
    }

    handleImageError(e: Event) {
        (e.target as HTMLImageElement).style.display = 'none';
    }

    toggleUIMode() {
        this.uiMode = this.isBasicMode ? 'advanced' : 'basic';
        preferences.setUiMode(this.uiMode);
    }

    private annotationStyle(ann: Annotation, isText: boolean) {
        return {
            'inset-inline-start': `${ann.xPct * 100}%`,
            top: `${ann.yPct * 100}%`,
            width: isText ? 'auto' : (ann.widthPct ? `${ann.widthPct * 100}%` : 'auto'),
        };
    }

    /** Screen pixels for one PDF point at this zoom (see renderPage). */
    private get pixelsPerPoint(): number {
        return Math.min(3.0, 1.5 * this.scale);
    }

    /** Android's "font size" setting enlarges all web text; items on the page must not follow. */
    private textZoom = 1;

    private measureTextZoom() {
        const probe = document.createElement('div');
        probe.style.cssText = 'position:absolute;visibility:hidden;font-size:100px;width:1em;height:1px';
        document.body.append(probe);
        this.textZoom = probe.getBoundingClientRect().width / 100 || 1;
        probe.remove();
    }

    private textStyle(ann: Annotation) {
        return {
            // The true size on this page: the same share of the page as in the saved PDF. (The
            // screen used a fixed size, so on a phone text was saved at half the size shown.)
            'font-size': `${(ann.fontSize || 12) * TEXT_PT * this.pixelsPerPoint / this.textZoom}px`,
            'font-weight': ann.fontWeight || 'normal',
            'font-family': ann.fontFamily || 'Amiri',
            'color': ann.color || 'black',
        };
    }

    /** In the bar of the selected item, so it never covers the item itself. */
    private renderDeleteButton(ann: Annotation) {
        const remove = (e: Event) => {
            e.preventDefault(); // a touch must not also send a click to what is under the button
            e.stopPropagation();
            this.deleteAnnotation(ann.id);
        };
        return html`
            <button data-testid="btn-delete-ann" class="delete-btn" aria-label="${i18n.t('delete')}"
                    @mousedown=${remove} @touchstart=${remove}
                    @click=${remove}>×</button>
        `;
    }

    private renderHandoverModal() {
        if (!this.showHandoverModal) return '';
        return html`
            <owq-modal .open=${this.showHandoverModal}
                       data-testid="handover-modal"
                       ariaLabelledby="handover-title"
                       @modal-close=${() => this.closeHandoverModal(true)}>
                <h3 id="handover-title" class="modal-title">${i18n.t('previousSigDetected')}</h3>
                <p class="modal-copy">
                    ${i18n.t('verifyPreviousSigPrompt')}</p>
                <input type="text" class="input-field code-field"
                       data-testid="input-handover-hash"
                       inputmode="numeric" autocomplete="off" dir="ltr"
                       aria-label="${i18n.t('handoverCodePlaceholder')}"
                       autofocus
                       .value="${this.handoverHashInput}" @input="${(e: any) => {
                           this.handoverHashInput = e.target.value;
                           this.handoverResult = 'idle';
                       }}" @keydown=${(e: KeyboardEvent) => {
                           if (e.key === 'Enter') void this.checkHandover();
                       }} placeholder="••••••">
                ${this.handoverResult === 'success' ? html`
                    <div class="alert-box alert-success code-matched" data-testid="handover-success" role="status">
                        ${ICONS.check} ${i18n.t('statusVerified')}</div>` : ''}
                ${this.handoverResult === 'fail' ? html`
                    <div class="alert-box alert-error" data-testid="handover-fail" role="alert">
                        ${this.handoverFailMsg}</div>` : ''}
                <div class="modal-actions">
                    <button class="btn modal-btn-flex" data-testid="btn-skip-handover"
                            @click=${() => this.closeHandoverModal(true)}>
                        ${i18n.t('btnSkip')}
                    </button>
                    <button class="btn btn-primary modal-btn-flex" data-testid="btn-verify-handover"
                            ?disabled=${this.handoverChecking}
                            @click=${this.checkHandover}>
                        ${this.handoverChecking ? i18n.t('verifyingBtn') : i18n.t('verifyBtn')}
                    </button>
                </div>
                <p class="modal-copy code-hint">${i18n.t('handoverSkipRisk')}</p>
            </owq-modal>
        `;
    }

    private renderProofModal() {
        if (!this.showProofModal) return '';
        return html`
            <owq-modal .open=${this.showProofModal}
                       .sheet=${true}
                       data-testid="proof-modal"
                       ariaLabelledby="proof-title"
                       @modal-close=${() => this.showProofModal = false}>
                <div class="saved-head">
                    <div class="saved-icon" aria-hidden="true">${ICONS.check}</div>
                    <div class="saved-head-text">
                        <h2 id="proof-title" class="saved-title">${i18n.t('savedTitle')}</h2>
                        <div class="saved-where" data-testid="saved-where">
                            ${this.lastSaved?.filename ?? ''} · ${isNativePlatform() ? i18n.t('savedWhereNative') : i18n.t('savedWhereWeb')}
                        </div>
                    </div>
                </div>
                <div class="saved-actions">
                    ${this.lastSaveCanShare ? html`
                        <button class="btn btn-primary" id="btn-share-saved" data-testid="btn-share-saved"
                                @click=${this.shareFromSavedSheet}>
                            ${ICONS.share} ${i18n.t('share')}
                        </button>
                    ` : ''}
                    <button class="btn" id="btn-saved-done" data-testid="btn-saved-done"
                            @click=${this.doneAfterSave}>
                        ${i18n.t('done')}
                    </button>
                </div>
                <details class="saved-details" data-testid="saved-details">
                    <summary data-testid="btn-saved-details">${i18n.t('savedDetailsSummary')}</summary>
                    <p class="saved-help">${i18n.t('savedDetailsHelp')}</p>
                    <div class="modal-label">${i18n.t('fingerprintLabel')}</div>
                    <div class="modal-value-mono hash saved-hash" data-testid="saved-doc-hash">${
                        (this.lastSavedHash || '').match(/.{1,8}/g)?.map((group) => html`<span>${group}</span>`)
                    }</div>
                    <div class="modal-label">${i18n.t('nextSignerCodeLabel')}</div>
                    <div class="modal-value-mono code" data-testid="saved-handover-code">${this.lastSavedCode || '------'}</div>
                    <div class="saved-detail-actions">
                        <button class="btn" data-testid="btn-copy-hash" @click=${this.copyHash}>
                            ${ICONS.copy} ${i18n.t('copyShort')}
                        </button>
                        <button class="btn" data-testid="btn-email-proof" @click=${this.sendProofEmail}>
                            ${ICONS.email} ${i18n.t('email')}
                        </button>
                    </div>
                    <p class="saved-note">
                        ${!this.lastSaveTsaVerified ? html`<span data-testid="tsa-unverified-warning">${i18n.t('tsaClockNote')}</span> · ` : ''}
                        <span>${i18n.t('refShort')} <span data-testid="saved-doc-id">${this.lastSavedId}</span></span>
                    </p>
                </details>
            </owq-modal>
        `;
    }

    private renderCustomPromptModal() {
        if (!this.customPrompt.show) return '';
        return html`
            <owq-modal .open=${this.customPrompt.show}
                       data-testid="custom-prompt"
                       ariaLabelledby="prompt-title"
                       @modal-close=${() => this.closeCustomPrompt()}>
                <h3 id="prompt-title" class="modal-title">${this.customPrompt.title}</h3>
                <input type="text" class="input-field prompt-input" data-testid="input-custom-prompt"
                       aria-label="${this.customPrompt.title}"
                       autofocus
                       .value=${this.customPrompt.value}
                       placeholder=${this.customPrompt.placeholder}
                       @input=${(e: any) => this.customPrompt.value = e.target.value}
                       @keydown=${(e: KeyboardEvent) => {
                           if (e.key === 'Enter') this.saveCustomPrompt();
                           if (e.key === 'Escape') this.closeCustomPrompt();
                       }}>
                <div class="modal-actions">
                    <button class="btn modal-btn-flex" data-testid="btn-cancel-prompt"
                            @click=${() => this.closeCustomPrompt()}>
                        ${i18n.t('cancel')}
                    </button>
                    <button class="btn btn-primary modal-btn-flex" data-testid="btn-save-prompt"
                            @click=${this.saveCustomPrompt}>
                        ${i18n.t('done')}
                    </button>
                </div>
            </owq-modal>
        `;
    }

    private renderCertificateModal() {
        if (!this.showCertificateModal) return '';
        return html`
            <owq-modal .open=${this.showCertificateModal}
                       data-testid="cert-password-modal"
                       ariaLabelledby="cert-modal-title"
                       @modal-close=${this.closeCertificateModal}>
                <h3 id="cert-modal-title" class="modal-title">${i18n.t('signWithCertificate')}</h3>
                <p class="modal-copy">${this.pendingCertificateName}</p>
                <div class="alert-box alert-success">
                    ${i18n.t('certTrustNotice')}
                </div>
                <input type="password"
                       class="input-field modal-input-spaced"
                       data-testid="input-cert-password"
                       aria-label="${i18n.t('certPassword')}"
                       placeholder="${i18n.t('certPasswordPlaceholder')}"
                       autofocus
                       .value=${this.certificatePassword}
                       @input=${(e: Event) => this.certificatePassword = (e.target as HTMLInputElement).value}
                       @keydown=${(e: KeyboardEvent) => {
                           if (e.key === 'Enter') void this.confirmCertificatePassword();
                       }}>
                <div class="modal-actions">
                    <button class="btn modal-btn-flex" data-testid="btn-cert-cancel" @click=${this.closeCertificateModal}>
                        ${i18n.t('cancel')}
                    </button>
                    <button class="btn btn-primary modal-btn-flex" data-testid="btn-cert-confirm"
                            @click=${this.confirmCertificatePassword}>
                        ${i18n.t('done')}
                    </button>
                </div>
            </owq-modal>
        `;
    }

    private renderStampLibraryModal() {
        if (!this.showStampLibraryModal) return '';
        return html`
            <owq-modal .open=${this.showStampLibraryModal}
                       data-testid="stamp-library-modal"
                       ariaLabelledby="stamp-library-title"
                       @modal-close=${() => this.closeStampLibrary()}>
                <!-- While a stamp asks "Tap again to delete", a tap anywhere else only cancels. -->
                <div @click=${() => this.clearStampToDelete()}>
                <h3 id="stamp-library-title" class="modal-title">${i18n.t('stampLibraryTitle')}</h3>
                <p class="modal-copy">${i18n.t('stampLibraryHelp')}</p>
                <div class="stamp-presets" data-testid="stamp-presets-list">
                    ${this.stampPresets.length === 0 ? html`
                        <p class="modal-copy">${i18n.t('noStampPresets')}</p>
                    ` : this.stampPresets.map((preset) => html`
                        <div class="stamp-preset ${this.stampToDelete === preset.id ? 'asking' : ''}" role="button" tabindex="0"
                             data-testid="stamp-preset-${preset.id}"
                             title=${preset.name}
                             @click=${(e: Event) => {
                                 if (this.stampToDelete === preset.id) {
                                     e.stopPropagation();
                                     void this.requestDeleteStamp(preset.id);
                                 } else if (!this.stampToDelete) this.addStampFromPreset(preset);
                             }}
                             @keydown=${(e: KeyboardEvent) => {
                                 if (e.key === 'Enter' || e.key === ' ') {
                                     e.preventDefault();
                                     (e.currentTarget as HTMLElement).click();
                                 }
                             }}>
                            <img src=${preset.dataURL} alt=${preset.name}/>
                            ${this.stampToDelete === preset.id
                                ? html`<span class="stamp-preset-ask" role="status">${i18n.t('confirmDeletePreset')}</span>`
                                : html`<span class="stamp-preset-name">${preset.name}</span>`}
                            <button class="stamp-preset-delete"
                                    data-testid="btn-delete-stamp-preset-${preset.id}"
                                    aria-label=${this.stampToDelete === preset.id ? i18n.t('confirmDeletePreset') : i18n.t('deleteStampPreset')}
                                    @keydown=${(e: KeyboardEvent) => e.stopPropagation()}
                                    @click=${async (e: Event) => {
                                        e.stopPropagation();
                                        await this.requestDeleteStamp(preset.id);
                                    }}><i aria-hidden="true">×</i>
                            </button>
                        </div>
                    `)}
                </div>
                <button class="btn btn-primary stamp-library-btn" data-testid="btn-stamp-upload" @click=${this.openStampPicker}>
                    ${i18n.t('uploadStamp')}
                </button>
                <button class="btn stamp-library-btn" data-testid="btn-close-stamp-library"
                        @click=${() => this.closeStampLibrary()}>
                    ${i18n.t('close')}
                </button>
                </div>
            </owq-modal>
        `;
    }

    private toggleSidebar(target: 'thumbnails' | 'annotations') {
        if (target === 'annotations' && this.phoneLayout) {
            this.showItemsSheet = true;
            return;
        }
        this.activeSidebar = this.activeSidebar === target ? null : target;
        this.persistActiveSidebar();
        if (target === 'thumbnails' && this.activeSidebar === 'thumbnails' && this.totalPages > 0) {
            void this.generateThumbnails();
        }
    }

    /** What a screen reader says for an item: its own words, or what kind of item it is. */
    private itemLabel(ann: Annotation): string {
        return (ann.type === 'date' || ann.type === 'identity') && ann.data ? ann.data : this.itemName(ann.type);
    }

    private itemName(type: AnnotationType): string {
        if (type === 'signature') return i18n.t('presetBaseSignature');
        if (type === 'initials') return i18n.t('presetBaseInitials');
        if (type === 'stamp') return i18n.t('addStamp');
        return type === 'identity' ? i18n.t('addIdentity') : i18n.t('addText');
    }

    private renderItemsSheet() {
        if (!this.showItemsSheet) return '';
        return html`
            <owq-modal .open=${true} .sheet=${true}
                       data-testid="items-sheet"
                       ariaLabelledby="items-title"
                       @modal-close=${() => { this.showItemsSheet = false; }}>
                <div class="items-head">
                    <h3 id="items-title" class="modal-title">${i18n.t('annotations')}</h3>
                    <button class="btn" data-testid="btn-close-items" aria-label="${i18n.t('close')}"
                            @click=${() => { this.showItemsSheet = false; }}>×</button>
                </div>
                ${this.annotations.length === 0 ? html`<div class="annotations-empty">${i18n.t('noAnnotations')}</div>` : ''}
                <div class="annotations-list">${this.annotations.map((ann) => this.renderAnnotationSidebarRow(ann))}</div>
            </owq-modal>
        `;
    }

    private renderAnnotationSidebarRow(ann: Annotation) {
        return html`
            <div class="annotation-row ${this.selectedIds.includes(ann.id) ? 'is-selected' : ''}"
                 role="button" tabindex="0" data-testid="item-row"
                 @keydown=${(e: KeyboardEvent) => {
                     if (e.key !== 'Enter' && e.key !== ' ') return;
                     e.preventDefault();
                     (e.currentTarget as HTMLElement).click();
                 }}
                 @click=${() => {
                     if (this.currentPage !== ann.page + 1) this.gotoPage(ann.page + 1);
                     this.selectedIds = [ann.id];
                     this.showItemsSheet = false;
                 }}>
                <div class="annotation-row-main">
                    <div class="annotation-row-icon">
                        ${ann.type === 'signature' ? ICONS.sign : ann.type === 'initials' ? ICONS.initials : ann.type === 'stamp' ? ICONS.stamp : ICONS.text}
                    </div>
                    <div class="annotation-row-label">
                        ${ann.type === 'date' || ann.type === 'identity' ? html`<bdi>${ann.data}</bdi>` : this.itemName(ann.type)}
                    </div>
                </div>
                <div class="annotation-row-meta">
                    <span class="annotation-page-pill">${i18n.t('pageLabel')} ${ann.page + 1}</span>
                </div>
            </div>
        `;
    }

    private renderWorkspaceSidebar() {
        if (this.activeSidebar === 'thumbnails' && this.totalPages > 0) {
            const windowed = this.getThumbVirtualWindow();
            const pages = Array.from(
                {length: Math.max(0, windowed.endPage - windowed.startPage + 1)},
                (_, i) => windowed.startPage + i
            );
            return html`
                <div class="thumb-panel" @scroll=${this.onThumbPanelScroll}>
                    ${windowed.topSpacer > 0 ? html`<div class="thumb-spacer" style="height:${windowed.topSpacer}px"></div>` : ''}
                    ${pages.map((page) => {
                        const url = this.thumbnailURLs[page - 1];
                        const i = page - 1;
                        return html`
                        <div class="thumb-item ${this.currentPage === i + 1 ? 'active' : ''}"
                             data-page="${page}"
                             data-testid="thumb-page-${i + 1}"
                             aria-label="${i18n.t('pageLabel')} ${i + 1}"
                             @click=${() => this.gotoPage(i + 1)}>
                            ${url
                                ? html`<img src="${url}" alt="${i18n.t('pageLabel')} ${i + 1}" class="thumb-image">`
                                : html`<div class="thumb-placeholder" aria-hidden="true"></div>`}
                            <div class="thumb-index">${i + 1}</div>
                            ${this.annotations.some(a => a.page === i) ? html`<div class="thumb-has-annotations"></div>` : ''}
                        </div>
                    `;
                    })}
                    ${windowed.bottomSpacer > 0 ? html`<div class="thumb-spacer" style="height:${windowed.bottomSpacer}px"></div>` : ''}
                </div>
            `;
        }

        if (this.activeSidebar === 'annotations' && !this.phoneLayout) {
            return html`
                <div class="thumb-panel annotations-panel">
                    <h4 class="annotations-title">${i18n.t('annotations')}</h4>
                    ${this.annotations.length === 0 ? html`<div class="annotations-empty">${i18n.t('noAnnotations')}</div>` : ''}
                    <div class="annotations-list">${this.annotations.map((ann) => this.renderAnnotationSidebarRow(ann))}</div>
                </div>
            `;
        }

        return '';
    }

    private renderWorkspaceTopControls() {
        return html`
            <div class="workspace-top-controls">
                ${this.totalPages > 1 ? html`
                <button data-testid="btn-prev-page" class="btn pager-btn"
                        aria-label="${i18n.t('prevPage')}"
                        @click=${() => this.changePage(-1)}
                        ?disabled=${this.currentPage === 1}>‹
                </button>
                <span data-testid="page-indicator" aria-live="polite" class="page-indicator">${this.currentPage} ${i18n.t('of')} ${this.totalPages}</span>
                <button data-testid="btn-next-page" class="btn pager-btn"
                        aria-label="${i18n.t('nextPage')}"
                        @click=${() => this.changePage(1)} ?disabled=${this.currentPage === this.totalPages}>›
                </button>
                <div class="workspace-control-divider"></div>
                ` : ''}
                <button data-testid="btn-toggle-thumbs"
                        class="btn toggle panel-toggle panel-toggle-btn ${this.activeSidebar === 'thumbnails' ? 'active' : ''}"
                        aria-label="${i18n.t('toggleThumbs')}"
                        aria-pressed="${this.activeSidebar === 'thumbnails'}"
                        @click=${() => this.toggleSidebar('thumbnails')}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                         stroke-width="2.5">
                        <rect x="3" y="3" width="7" height="7"/>
                        <rect x="14" y="3" width="7" height="7"/>
                        <rect x="3" y="14" width="7" height="7"/>
                        <rect x="14" y="14" width="7" height="7"/>
                    </svg>
                </button>
                <button data-testid="btn-toggle-annotations"
                        class="btn toggle panel-toggle panel-toggle-btn ${this.activeSidebar === 'annotations' ? 'active' : ''}"
                        aria-label="${i18n.t('annotations')}"
                        aria-pressed="${this.phoneLayout ? this.showItemsSheet : this.activeSidebar === 'annotations'}"
                        @click=${() => this.toggleSidebar('annotations')}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                        <line x1="8" y1="6" x2="21" y2="6"></line>
                        <line x1="8" y1="12" x2="21" y2="12"></line>
                        <line x1="8" y1="18" x2="21" y2="18"></line>
                        <line x1="3" y1="6" x2="3.01" y2="6"></line>
                        <line x1="3" y1="12" x2="3.01" y2="12"></line>
                        <line x1="3" y1="18" x2="3.01" y2="18"></line>
                    </svg>
                </button>
                ${this.phoneLayout ? html`
                    <div class="workspace-control-divider"></div>
                    <button data-testid="m-btn-zoom-out" class="btn panel-toggle-btn"
                            aria-label="${i18n.t('zoomOut')}" @click=${() => this.zoom(-0.2)}>－</button>
                    <button data-testid="m-btn-zoom-in" class="btn panel-toggle-btn"
                            aria-label="${i18n.t('zoomIn')}" @click=${() => this.zoom(0.2)}>＋</button>
                ` : ''}
            </div>
        `;
    }

    render() {
        const saveDisabled = !this.pdfName || !this.hasEdits || this.isSaving;
        const finishButton = (testId: string, extraClass: string) => html`
            <button id=${testId} data-testid=${testId} class="btn btn-primary btn-finish ${extraClass}"
                    @click=${() => this.finish()}
                    ?disabled=${saveDisabled}>
                ${ICONS.check}<span>${i18n.t('finish')}</span>
            </button>
        `;

        return html`
            <header>
                <div class="brand">
                    <button id="btn-exit" data-testid="btn-exit" class="btn icon-only-btn"
                            aria-label="${i18n.t('exitBtn')}"
                            @click=${this.requestExit}>
                        <svg class="exit-icon ${this.dir === 'rtl' ? 'exit-icon-rtl' : ''}" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor"
                             stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <line x1="19" y1="12" x2="5" y2="12"/>
                            <polyline points="12 19 5 12 12 5"/>
                        </svg>
                    </button>

                    <img src="/icons/icon-192.webp" alt="${i18n.t('appTitle')}" @error=${this.handleImageError}/>
                    <span class="brand-title">${i18n.t('appTitle')}</span>
                </div>
                <select id="select-lang" data-testid="select-lang" class="lang-select"
                        aria-label="${i18n.t('language')}" @change=${this.handleLangChange}>
                    ${LANGUAGES.map(l => html`
                        <option value="${l.code}" ?selected=${i18n.lang === l.code}>${l.label}</option>
                    `)}
                </select>
            </header>

            <div class="toolbar-top" role="toolbar" aria-label="${i18n.t('ariaToolbar')}">
                <div class="toolbar-row primary-tools">
                    <button data-testid="btn-add-sig" class="btn" aria-label="${i18n.t('addSig')}"
                            @click=${this.openSignModal}>
                        ${ICONS.sign}<span class="btn-label">${i18n.t('addSig')}</span>
                    </button>
                    <button data-testid="btn-add-date" class="btn" aria-label="${i18n.t('addDate')}"
                            @click=${this.addDateStamp}>
                        ${ICONS.date}<span class="btn-label">${i18n.t('addDate')}</span>
                    </button>
                    <!-- In the basic tools: in Morocco and the region a company stamp is part of signing. -->
                    <button data-testid="btn-add-stamp" class="btn" aria-label="${i18n.t('addStamp')}"
                            @click=${this.openStampLibrary}>
                        ${ICONS.stamp}<span class="btn-label">${i18n.t('addStamp')}</span>
                    </button>
                        <button data-testid="btn-toggle-advanced" class="btn"
                                aria-label="${this.isBasicMode ? i18n.t('moreTools') : i18n.t('lessTools')}"
                                @click=${this.toggleUIMode}>
                            ${ICONS.cog}<span class="btn-label">${this.isBasicMode ? i18n.t('moreTools') : i18n.t('lessTools')}</span>
                        </button>
                        ${!this.isBasicMode ? html`
                        <button data-testid="btn-add-initials" class="btn" aria-label="${i18n.t('addInitials')}"
                                @click=${this.openInitialsModal}>
                            ${ICONS.initials}<span class="btn-label">${i18n.t('addInitials')}</span>
                        </button>
                        <button data-testid="btn-add-text" class="btn" aria-label="${i18n.t('addText')}"
                                @click=${this.addTextAnnotation}>
                            ${ICONS.text}<span class="btn-label">${i18n.t('addText')}</span>
                        </button>
                        <button data-testid="btn-add-identity" class="btn"
                                aria-label="${i18n.t('addIdentity')}" @click=${this.addIdentity}>
                            ${ICONS.identity}<span class="btn-label">${i18n.t('addIdentity')}</span>
                        </button>
                        <button data-testid="btn-cert-sign"
                                class="btn ${this.certificateReady ? 'toggle active' : ''}"
                                aria-label="${i18n.t('signWithCertificate')}"
                                @click=${this.openCertificatePicker}>
                            ${ICONS.certificate}<span class="btn-label">${i18n.t('certShort')}</span>
                        </button>
                    ` : ''}
                </div>

                <div class="toolbar-row secondary-tools">
                    <div class="toolbar-group">
                        <button data-testid="btn-undo" class="btn toolbar-btn-compact"
                                aria-label="${i18n.t('undo')}" @click=${this.undo}
                                ?disabled=${!this.historyManager.canUndo}
                                title="${i18n.t('undo')}">${ICONS.undo}
                        </button>
                        <button data-testid="btn-redo" class="btn toolbar-btn-compact"
                                aria-label="${i18n.t('redo')}" @click=${this.redo} ?disabled=${!this.historyManager.canRedo}
                                title="${i18n.t('redo')}">${ICONS.redo}
                        </button>
                        ${this.phoneLayout ? '' : html`
                        <div class="toolbar-divider"></div>
                        <button data-testid="btn-zoom-out" class="btn toolbar-btn-compact"
                                aria-label="${i18n.t('zoomOut')}" title="${i18n.t('zoomOut')}"
                                @click=${() => this.zoom(-0.2)}>－
                        </button>
                        <button data-testid="btn-zoom-in" class="btn toolbar-btn-compact"
                                aria-label="${i18n.t('zoomIn')}" title="${i18n.t('zoomIn')}"
                                @click=${() => this.zoom(0.2)}>＋
                        </button>
                        `}
                    </div>
                    ${this.sideways ? this.renderWorkspaceTopControls() : ''}
                    ${finishButton('m-btn-finish', 'finish-phone')}

                    <div class="toolbar-group option-toggles">
                        ${!this.isBasicMode ? html`
                            <button data-testid="btn-toggle-footer" class="btn toggle toolbar-btn-compact labelled-toggle ${this.includeFooter ? 'active' : ''}"
                                    aria-label="${i18n.t('addPageFooter')}"
                                    aria-pressed="${this.includeFooter}"
                                    @click=${() => {
                                        this.includeFooter = !this.includeFooter;
                                        this.isDirty = true;
                                    }} title="${i18n.t('addPageFooter')}">
                                ${ICONS.footer}<span class="toggle-label">${i18n.t('footerShort')}</span>
                            </button>
                        ` : ''}
                        ${(!this.isBasicMode || this.includeAudit) ? html`
                            <button data-testid="btn-toggle-audit" class="btn toggle toolbar-btn-compact labelled-toggle ${this.includeAudit ? 'active' : ''}"
                                    aria-label="${i18n.t('addAuditPage')}"
                                    aria-pressed="${this.includeAudit}"
                                    @click=${() => {
                                        this.includeAudit = !this.includeAudit;
                                        this.isDirty = true;
                                    }} title="${i18n.t('addAuditPage')}">
                                ${ICONS.audit}<span class="toggle-label">${i18n.t('auditShort')}</span>
                            </button>
                        ` : ''}
                        ${finishButton('btn-save', 'toolbar-btn-compact finish-top')}
                    </div>
                </div>
            </div>

            <div class="toolbar-bottom" role="toolbar" aria-label="${i18n.t('ariaToolbar')}">
                <div class="bottom-tools ${this.isBasicMode && !this.includeAudit ? '' : 'five'}">
                <button id="m-btn-add-sig" data-testid="m-btn-add-sig" class="btn btn-tool" aria-label="${i18n.t('signMode')}"
                        @click=${this.openSignModal}>
                    ${ICONS.sign} <span>${i18n.t('signMode')}</span>
                </button>
                <button id="m-btn-add-date" data-testid="m-btn-add-date" class="btn btn-tool" aria-label="${i18n.t('addDate')}"
                        @click=${this.addDateStamp}>
                    ${ICONS.date} <span>${i18n.t('addDate')}</span>
                </button>
                <button id="m-btn-add-stamp" data-testid="m-btn-add-stamp" class="btn btn-tool" aria-label="${i18n.t('addStamp')}"
                        @click=${this.openStampLibrary}>
                    ${ICONS.stamp} <span>${i18n.t('addStamp')}</span>
                </button>
                <button data-testid="m-btn-toggle-advanced" class="btn btn-tool"
                        aria-label="${this.isBasicMode ? i18n.t('moreTools') : i18n.t('lessTools')}"
                        @click=${this.toggleUIMode}>
                    ${ICONS.cog} <span>${this.isBasicMode ? i18n.t('moreTools') : i18n.t('lessTools')}</span>
                </button>
                ${!this.isBasicMode ? html`
                    <button data-testid="m-btn-add-initials" class="btn btn-tool" aria-label="${i18n.t('addInitials')}"
                            @click=${this.openInitialsModal}>
                        ${ICONS.initials} <span>${i18n.t('addInitials')}</span>
                    </button>
                    <button data-testid="m-btn-add-text" class="btn btn-tool" aria-label="${i18n.t('addText')}"
                            @click=${this.addTextAnnotation}>
                        ${ICONS.text} <span>${i18n.t('addText')}</span>
                    </button>
                    <button data-testid="m-btn-add-identity" class="btn btn-tool"
                            aria-label="${i18n.t('addIdentity')}" @click=${this.addIdentity}>
                        ${ICONS.identity} <span>${i18n.t('addIdentity')}</span>
                    </button>
                    <button data-testid="m-btn-cert-sign"
                            class="btn btn-tool ${this.certificateReady ? 'active' : ''}"
                            aria-label="${i18n.t('signWithCertificate')}"
                            @click=${this.openCertificatePicker}>
                        ${ICONS.certificate} <span>${i18n.t('certShort')}</span>
                    </button>
                ` : ''}
                ${!this.isBasicMode ? html`
                    <button data-testid="m-btn-toggle-footer" class="btn btn-tool ${this.includeFooter ? 'active' : ''}"
                            aria-pressed="${this.includeFooter}" aria-label="${i18n.t('addPageFooter')}"
                            @click=${() => { this.includeFooter = !this.includeFooter; this.isDirty = true; }}>
                        ${ICONS.footer} <span class="toggle-label">${i18n.t('footerShort')}</span>
                    </button>
                ` : ''}
                ${(!this.isBasicMode || this.includeAudit) ? html`
                    <button data-testid="m-btn-toggle-audit" class="btn btn-tool ${this.includeAudit ? 'active' : ''}"
                            aria-pressed="${this.includeAudit}" aria-label="${i18n.t('addAuditPage')}"
                            @click=${() => { this.includeAudit = !this.includeAudit; this.isDirty = true; }}>
                        ${ICONS.audit} <span class="toggle-label">${i18n.t('auditShort')}</span>
                    </button>
                ` : ''}
                </div>
            </div>

            <div class="workspace-area">
                ${this.renderWorkspaceSidebar()}

                <div class="viewport ${this.interactionManager.isDragging ? 'drag-active' : ''}" @mousedown=${this.onContainerClick} @touchstart=${this.onContainerClick}>
                    ${this.renderCertificateWarning()}
                    ${this.renderHandoverBanner()}
                    ${this.sideways ? '' : this.renderWorkspaceTopControls()}
                    <div class="page-container" data-testid="page-container" @mousedown=${this.startMarqueeSelection}>
                        ${this.interactionManager.guideLines.map(guide => guide.axis === 'x' ? html`
                            <div class="guide-line-x" style="${`inset-inline-start: ${guide.pos * 100}%`}"></div>
                        ` : html`
                            <div class="guide-line-y" style="${`top: ${guide.pos * 100}%`}"></div>
                        `)}
                        ${this.interactionManager.marqueeBox ? html`
                            <div class="marquee-box" data-testid="marquee-box" style=${styleMap({
                                'inset-inline-start': `${this.interactionManager.marqueeBox.left}px`,
                                top: `${this.interactionManager.marqueeBox.top}px`,
                                width: `${this.interactionManager.marqueeBox.width}px`,
                                height: `${this.interactionManager.marqueeBox.height}px`,
                            })}></div>
                        ` : ''}
                        ${this.isRendering ? html`<div class="canvas-skeleton"></div>` : ''}
                        <canvas id="pdf-canvas"></canvas>
                        ${this.annotations.filter(ann => ann.page === this.currentPage - 1).map(ann => {
                            const isSelected = this.selectedIds.includes(ann.id);
                            const isText = ann.type === 'date' || ann.type === 'identity';
                            const isLocked = !!ann.lockedByChain;
                            return html`
                                <div class="draggable ${isText ? 'text-item' : ''} ${isSelected ? 'selected' : ''} ${isLocked ? 'locked' : ''}"
                                     data-testid="annotation-${ann.id}"
                                     data-ann-id=${ann.id}
                                     data-locked="${isLocked ? 'true' : 'false'}"
                                     role="group"
                                     aria-label="${this.itemLabel(ann)}"
                                     style=${styleMap(this.annotationStyle(ann, isText))}
                                     @mousedown=${(e: any) => !isLocked && this.startDrag(e, ann.id)}
                                     @touchstart=${(e: any) => !isLocked && this.startDrag(e, ann.id)}>
                                    ${isSelected && isText && !isLocked ? html`
                                        <div class="style-popup" data-testid="style-popup" role="toolbar"
                                             aria-label="${i18n.t('styleToolbar')}">
                                            <button data-testid="btn-edit-text"
                                                    aria-label="${i18n.t('editText')}"
                                                    class="style-tool-btn"
                                                    @click=${(e: Event) => {
                                                        e.stopPropagation();
                                                        this.handleTextEdit(ann.id, ann.data);
                                                    }}>✎
                                            </button>
                                            ${ann.dateFormat && ann.dateIso ? html`
                                                <select id="select-date-format" data-testid="select-date-format"
                                                        dir=${i18n.lang === 'ar' ? 'rtl' : 'ltr'}
                                                        aria-label="${i18n.t('dateFormat')}"
                                                        class="style-tool-select"
                                                        @click=${(e: Event) => e.stopPropagation()}
                                                        @change=${(e: Event) => {
                                                            e.stopPropagation();
                                                            const value = (e.target as HTMLSelectElement).value;
                                                            if (isDateFormat(value)) this.changeDateFormat(ann.id, value);
                                                        }}>
                                                    ${DATE_FORMATS.map((format) => html`
                                                        <option value=${format} ?selected=${ann.dateFormat === format}>
                                                            ${formatSigningDate(new Date(ann.dateIso!), i18n.lang, format).replace(/\u200E/g, '')}
                                                        </option>
                                                    `)}
                                                </select>
                                            ` : ''}
                                            <button data-testid="btn-font-down"
                                                    aria-label="${i18n.t('decreaseFont')}"
                                                    class="style-tool-btn"
                                                    @click=${(e: Event) => {
                                                        e.stopPropagation();
                                                        this.updateStyle(ann.id, {fontSize: Math.max(8, (ann.fontSize || 12) - 2)});
                                                    }}>A-
                                            </button>
                                            <button data-testid="btn-font-up"
                                                    aria-label="${i18n.t('increaseFont')}"
                                                    class="style-tool-btn"
                                                    @click=${(e: Event) => {
                                                        e.stopPropagation();
                                                        this.updateStyle(ann.id, {fontSize: Math.min(60, (ann.fontSize || 12) + 2)});
                                                    }}>A+
                                            </button>
                                            ${this.styleBarExpanded ? html`
                                            <select data-testid="select-font"
                                                    aria-label="${i18n.t('fontFamily')}"
                                                    class="style-tool-select"
                                                    @click=${(e: Event) => e.stopPropagation()}
                                                    @change=${(e: Event) => {
                                                        e.stopPropagation();
                                                        this.updateStyle(ann.id, {fontFamily: (e.target as HTMLSelectElement).value});
                                                    }}>
                                                <option value="Amiri" ?selected=${ann.fontFamily === 'Amiri' || !ann.fontFamily}>Amiri</option>
                                                <option value="Roboto" ?selected=${ann.fontFamily === 'Roboto'}>Roboto</option>
                                                <option value="Noto Sans" ?selected=${ann.fontFamily === 'Noto Sans'}>Noto Sans</option>
                                            </select>
                                            <input type="color" data-testid="input-color"
                                                   aria-label="${i18n.t('textColor')}"
                                                   value="${ann.color || '#000000'}"
                                                   class="style-tool-color"
                                                   @click=${(e: Event) => e.stopPropagation()}
                                                   @input=${(e: Event) => {
                                                       e.stopPropagation();
                                                       this.updateStyle(ann.id, {color: (e.target as HTMLInputElement).value});
                                                   }}>
                                            <button data-testid="btn-toggle-bold"
                                                    aria-label="${i18n.t('bold')}"
                                                    class="style-tool-btn style-tool-btn-bold ${ann.fontWeight === 'bold' ? 'is-active' : ''}"
                                                    @click=${(e: Event) => {
                                                        e.stopPropagation();
                                                        this.updateStyle(ann.id, {fontWeight: ann.fontWeight === 'bold' ? 'normal' : 'bold'});
                                                    }}>B
                                            </button>
                                            <button data-testid="btn-apply-all"
                                                    aria-label="${i18n.t('applyAll')}"
                                                    class="style-tool-btn style-tool-words"
                                                    @click=${(e: Event) => {
                                                        e.stopPropagation();
                                                        this.applyToAllPages(ann.id);
                                                    }}>${ICONS.pages} <span>${i18n.t('allPages')}</span>
                                            </button>
                                            ` : ''}
                                            <button data-testid="btn-style-more"
                                                    aria-label="${i18n.t('moreTools')}"
                                                    aria-expanded="${this.styleBarExpanded}"
                                                    class="style-tool-btn"
                                                    @click=${(e: Event) => {
                                                        e.stopPropagation();
                                                        this.styleBarExpanded = !this.styleBarExpanded;
                                                    }}>${this.styleBarExpanded ? '‹' : '⋯'}
                                            </button>
                                            ${this.renderDeleteButton(ann)}
                                        </div>
                                    ` : isSelected && !isText && !isLocked ? html`
                                        <div class="style-popup" data-testid="style-popup" role="toolbar"
                                             aria-label="${i18n.t('styleToolbar')}">
                                            <button data-testid="btn-apply-all"
                                                    aria-label="${i18n.t('applyAll')}"
                                                    class="style-tool-btn style-tool-words"
                                                    @click=${(e: Event) => {
                                                        e.stopPropagation();
                                                        this.applyToAllPages(ann.id);
                                                    }}>${ICONS.pages} <span>${i18n.t('allPages')}</span>
                                            </button>
                                            ${this.renderDeleteButton(ann)}
                                        </div>
                                    ` : ''}
                                    ${!isText ? html`
                                        <div class="resize-handle" aria-label="${i18n.t('resize')}"
                                             ?hidden=${!(isSelected && !isLocked)}
                                             @mousedown=${(e: any) => this.startResize(e, ann.id)}
                                             @touchstart=${(e: any) => this.startResize(e, ann.id)}></div>
                                        <img src="${ann.data}" alt="${this.itemName(ann.type)}"
                                             class="draggable-stamp"/>
                                    ` : html`
                                        <span class="text-content" dir="auto"
                                              style=${styleMap(this.textStyle(ann))}
                                              @dblclick=${(e: Event) => {
                                                  e.stopPropagation();
                                                  this.handleTextEdit(ann.id, ann.data);
                                              }}>${ann.data}</span>
                                    `}
                                </div>
                            `;
                        })}
                    </div>
                </div>
            </div>
            <input id="stamp-input" type="file" accept="image/png,image/jpeg,image/webp" style="display:none"
                   @change=${this.handleStampUpload}>
            <input id="cert-input" data-testid="input-cert-file" type="file"
                   accept=".p12,.pfx,application/x-pkcs12"
                   style="display:none"
                   @change=${this.handleCertificateUpload}>

            ${this.renderHandoverModal()}
            ${this.renderProofModal()}
            ${this.renderCustomPromptModal()}
            ${this.renderStampLibraryModal()}
            ${this.renderItemsSheet()}
            ${this.renderCertificateModal()}
        `;
    }
}
