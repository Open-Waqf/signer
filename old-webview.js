// Old Android phones: a page that says what to update, in place of a blank screen.
//
// Plain old JavaScript on purpose: no build step touches this file, and an old WebView must be
// able to read it. pdf.js needs Promise.withResolvers, which came with version 119 of the
// WebView (docs/DEPENDENCIES.md says how that was measured). Only in the Android app: a
// website visitor has a browser, not a WebView, to update.
(function () {
    if (!window.androidBridge || 'withResolvers' in Promise) return;

    // On Android 7, 8 and 9 the WebView is a part of Chrome, so Chrome is what to update.
    var android = /Android (\d+)/.exec(navigator.userAgent);
    var inChrome = android && +android[1] >= 7 && +android[1] <= 9;
    var name = inChrome ? 'Google Chrome' : 'Android System WebView';
    var id = inChrome ? 'com.android.chrome' : 'com.google.android.webview';

    var texts = {
        en: ['This phone needs an update to use Open Signer',
            'Update the app "{app}" in the Play Store, then start Open Signer again. Your files are not affected.',
            'Open the Play Store'],
        ar: ['يحتاج هذا الهاتف إلى تحديث لفتح الموقّع المفتوح',
            'حدّث تطبيق "{app}" من متجر Play، ثم افتح الموقّع المفتوح من جديد. ملفاتك لا تتأثر.',
            'فتح متجر Play'],
        fr: ['Ce téléphone a besoin d\'une mise à jour pour ouvrir Open Signer',
            'Mettez à jour l\'application «\u00a0{app}\u00a0» dans le Play Store, puis rouvrez Open Signer. Vos fichiers ne sont pas touchés.',
            'Ouvrir le Play Store'],
        es: ['Este teléfono necesita una actualización para abrir Open Signer',
            'Actualiza la aplicación «{app}» en Play Store y vuelve a abrir Open Signer. Tus archivos no se ven afectados.',
            'Abrir Play Store'],
        it: ['Questo telefono ha bisogno di un aggiornamento per aprire Open Signer',
            'Aggiorna l\'app «{app}» nel Play Store, poi riapri Open Signer. I tuoi file non vengono toccati.',
            'Apri il Play Store']
    };

    var saved = null;
    try { saved = localStorage.getItem('signer_lang'); } catch (e) { /* storage blocked: use the phone's language */ }
    var lang = texts[saved] ? saved : String(navigator.language || 'en').slice(0, 2).toLowerCase();
    var text = texts[lang] || texts.en;

    document.documentElement.lang = texts[lang] ? lang : 'en';
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';

    // Without <app-root> the app itself does not start.
    var app = document.querySelector('app-root');
    if (app) app.parentNode.removeChild(app);

    function add(parent, tag, css, content) {
        var el = document.createElement(tag);
        el.style.cssText = css;
        if (content) el.textContent = content;
        parent.appendChild(el);
        return el;
    }

    var page = add(document.body, 'main', 'max-width:420px;margin:0 auto;padding:72px 24px;text-align:center;' +
        'font-family:sans-serif;font-size:17px;line-height:1.6;color:#1f2937');
    page.id = 'old-webview';
    var logo = add(page, 'img', 'width:80px;height:80px');
    logo.src = './icons/icon-192.webp';
    logo.alt = '';
    add(page, 'h1', 'font-size:22px;line-height:1.35;margin:24px 0 12px', text[0]);
    add(page, 'p', 'margin:0 0 28px', text[1].replace('{app}', name));
    var link = add(page, 'a', 'display:inline-block;padding:14px 24px;border-radius:12px;background:#1d4ed8;' +
        'color:#fff;font-weight:bold;text-decoration:none', text[2]);
    link.href = 'https://play.google.com/store/apps/details?id=' + id;
})();
