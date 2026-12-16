package com.siteforge.app;

import android.content.pm.ApplicationInfo;
import android.os.Build;
import android.os.Bundle;
import android.webkit.WebSettings;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;

/**
 * SITE-FORGE Android shell.
 *
 * - Extends {@link BridgeActivity} and bundles the complete web builder in
 *   {@code app/src/main/assets/public}, so the app launches and edits offline.
 * - Registers {@link SiteSharePlugin} for sharing ZIP/JSON exports.
 * - Disables WebView debugging in release builds.
 * - Does not keep the screen awake permanently.
 */
public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Register the local share plugin before the bridge initialises.
        registerPlugin(SiteSharePlugin.class);
        super.onCreate(savedInstanceState);

        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            WebSettings settings = webView.getSettings();
            boolean debuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
            // WebView remote debugging only in debuggable builds; never in release.
            WebView.setWebContentsDebuggingEnabled(debuggable);
            // Local, offline-first app: disable file-system and mixed-content access.
            settings.setAllowFileAccess(false);
            settings.setAllowContentAccess(false);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            }
            settings.setDomStorageEnabled(true);
            settings.setDatabaseEnabled(true);
            settings.setJavaScriptEnabled(true);
            // SITE-FORGE never calls navigator.vibrate; keep haptics off.
            settings.setGeolocationEnabled(false);
            // Never keep the screen awake outside explicit wake-lock sessions
            // requested by the user in the Hardware Gatekeeper.
            webView.setKeepScreenOn(false);
        }
    }

    @Override
    public void onPause() {
        super.onPause();
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            // Release any requested wake lock when the activity is backgrounded.
            webView.setKeepScreenOn(false);
        }
    }
}
