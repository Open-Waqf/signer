// date-format.ts: the signing date in three formats (step 5).
// Uses the calendars built into the browser and phone (Intl), so no extra library.

export type DateFormat = 'numeric' | 'long' | 'hijri';

export const DATE_FORMATS: DateFormat[] = ['numeric', 'long', 'hijri'];

export const isDateFormat = (value: unknown): value is DateFormat =>
    value === 'numeric' || value === 'long' || value === 'hijri';

// English uses the day-first British order ("3 November 2026"), like the numeric date.
const locale = (lang: string) => (lang === 'en' ? 'en-GB' : lang);

// Hijri month names, our own: Android's WebView has none for these languages and prints a
// Gregorian name and era instead ("15 July 1448 BC", seen on a moto g75, Dec 2026).
// Usual spellings per language; ar uses the common Moroccan/Levantine forms.
const HIJRI_MONTHS: Record<string, string[]> = {
    en: ['Muharram', 'Safar', 'Rabi I', 'Rabi II', 'Jumada I', 'Jumada II', 'Rajab', 'Shaban', 'Ramadan', 'Shawwal', 'Dhul-Qadah', 'Dhul-Hijjah'],
    ar: ['محرم', 'صفر', 'ربيع الأول', 'ربيع الآخر', 'جمادى الأولى', 'جمادى الآخرة', 'رجب', 'شعبان', 'رمضان', 'شوال', 'ذو القعدة', 'ذو الحجة'],
    fr: ['Mouharram', 'Safar', 'Rabia al-Awal', 'Rabia ath-Thani', 'Joumada al-Oula', 'Joumada ath-Thania', 'Rajab', 'Chaabane', 'Ramadan', 'Chawwal', 'Dhou al-Qiʿda', 'Dhou al-Hijja'],
    es: ['Muharram', 'Safar', 'Rabi al-Awwal', 'Rabi al-Thani', 'Yumada al-Ula', 'Yumada al-Thania', 'Rayab', 'Shaabán', 'Ramadán', 'Shawwal', 'Du al-Qada', 'Du al-Hiyya'],
    it: ['Muharram', 'Safar', 'Rabi al-Awwal', 'Rabi al-Thani', 'Jumada al-Ula', 'Jumada al-Thania', 'Rajab', 'Shaban', 'Ramadan', 'Shawwal', 'Dhu al-Qada', 'Dhu al-Hijja'],
};

/** Day, month and year in the Umm al-Qura calendar, as numbers; null when unsupported. */
function hijriParts(date: Date): {day: number; month: number; year: number} | null {
    try {
        const fmt = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', {day: 'numeric', month: 'numeric', year: 'numeric'});
        if (fmt.resolvedOptions().calendar !== 'islamic-umalqura') return null;
        const get = (type: string) => Number.parseInt(fmt.formatToParts(date).find((p) => p.type === type)?.value ?? '', 10);
        const [day, month, year] = [get('day'), get('month'), get('year')];
        return day >= 1 && month >= 1 && month <= 12 && year > 1000 ? {day, month, year} : null;
    } catch {
        return null;
    }
}

/**
 * numeric: 03/11/2026 (day first, Latin digits, kept left-to-right in Arabic text)
 * long:    3 November 2026 / 3 novembre 2026 / 3 نوفمبر 2026
 * hijri:   23 Jumada I 1448 AH / 23 جمادى الأولى 1448 هـ (our own month names, see above)
 *          Umm al-Qura calendar: it can differ by a day from a local moon sighting
 *          (Morocco), so the text stays editable.
 */
export function formatSigningDate(date: Date, lang: string, format: DateFormat): string {
    if (format === 'hijri') {
        const h = hijriParts(date);
        if (h) {
            const month = (HIJRI_MONTHS[lang] ?? HIJRI_MONTHS.en)[h.month - 1];
            if (lang === 'ar') return `${h.day} ${month} ${h.year} هـ`;
            if (lang === 'es') return `${h.day} de ${month} de ${h.year} AH`;
            return `${h.day} ${month} ${h.year} AH`;
        }
        // A browser without this calendar: fall back to the numeric date.
    }
    if (format === 'long') {
        try {
            return new Intl.DateTimeFormat(locale(lang), {
                day: 'numeric', month: 'long', year: 'numeric', numberingSystem: 'latn',
            }).format(date);
        } catch {
            // Fall back to the numeric date.
        }
    }
    const parts = new Intl.DateTimeFormat(lang, {
        day: '2-digit', month: '2-digit', year: 'numeric', numberingSystem: 'latn',
    }).formatToParts(date);
    const day = parts.find((p) => p.type === 'day')?.value ?? '';
    const month = parts.find((p) => p.type === 'month')?.value ?? '';
    const year = parts.find((p) => p.type === 'year')?.value ?? '';
    const lrm = '‎';
    return day && month && year
        ? `${lrm}${day}/${month}/${year}${lrm}`
        : new Intl.DateTimeFormat('en-GB', {day: '2-digit', month: '2-digit', year: 'numeric'}).format(date);
}
