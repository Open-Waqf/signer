package org.openwaqf.signer;

import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.OpenableColumns;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    // "Share to Signer" from another app arrives as ACTION_SEND with the PDF in EXTRA_STREAM.
    // Capacitor only reports ACTION_VIEW links ("Open with") to the web app, so a shared PDF
    // used to open an empty home screen. Turn the share into an "Open with" first; the
    // read permission Android granted for the shared file still applies.
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        shareToView(getIntent());
        addFileName(getIntent());
        super.onCreate(savedInstanceState);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        shareToView(intent);
        addFileName(intent);
        super.onNewIntent(intent);
    }

    private static void shareToView(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return;
        Uri stream = Build.VERSION.SDK_INT >= 33
                ? intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class)
                : intent.getParcelableExtra(Intent.EXTRA_STREAM);
        if (stream == null) return;
        intent.setAction(Intent.ACTION_VIEW);
        intent.setDataAndType(stream, intent.getType() != null ? intent.getType() : "application/pdf");
    }

    // The address of a file from another app rarely holds its name (WhatsApp, Gmail:
    // content://…/item/4f2c), so every such PDF was called "Shared_Document". Ask Android for
    // the real name and pass it to the web app after "#owq-name=" (src/domain/file-name.ts,
    // which removes it again before reading the file).
    private void addFileName(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return;
        Uri uri = intent.getData();
        if (uri == null || !"content".equals(uri.getScheme()) || uri.getFragment() != null) return;
        String[] columns = {OpenableColumns.DISPLAY_NAME};
        try (Cursor cursor = getContentResolver().query(uri, columns, null, null, null)) {
            if (cursor == null || !cursor.moveToFirst() || cursor.isNull(0)) return;
            Uri named = uri.buildUpon().encodedFragment("owq-name=" + Uri.encode(cursor.getString(0))).build();
            intent.setDataAndType(named, intent.getType());
        } catch (RuntimeException e) {
            // The other app does not answer: the web app falls back to the address.
        }
    }
}
