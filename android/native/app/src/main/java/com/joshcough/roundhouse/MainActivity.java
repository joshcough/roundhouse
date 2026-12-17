package com.joshcough.roundhouse;

import android.content.res.Configuration;
import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

// Roundhouse on Android (story #250, docs/android.md): the web board in a Capacitor shell, like the iPhone app is the
// board in a native shell. The board pairs and talks to the bridge itself (board/src/Bridge/Link.js, the same sealed and
// signed relay wire as the iPhone app); this side adds what a page cannot do: the camera for the pairing QR code
// (ScannerPlugin) and a foreground service that keeps the page hearing Claude's notes in the background (ListenPlugin).
public class MainActivity extends BridgeActivity {

    // The system back button closes the board's open sheet or Settings first (the Escape the page already handles);
    // with nothing open it sends the app to the background, instead of Capacitor's default of doing nothing.
    private static final String CLOSE_TOP_JS =
        "(function(){var q='.profile-sheet-back,.settings-back,.overlay.on,[role=dialog]';var n=function(){return document.querySelectorAll(q).length};"
        + "var b=n();if(!b)return false;document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));"
        + "var t=document.activeElement;if(t&&t.dispatchEvent)t.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));return n()<b;})()";

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ScannerPlugin.class);
        registerPlugin(ListenPlugin.class);
        super.onCreate(savedInstanceState);
        // The page runs in the web view's own renderer process, which Android lowers and freezes once the view is out of
        // sight, whatever the app's own foreground service: kept at the app's priority, it still hears Claude's notes in
        // the background (ListenPlugin). Only while the service runs does the app itself stay up.
        WebView view = bridge == null ? null : bridge.getWebView();
        if (view != null && android.os.Build.VERSION.SDK_INT >= 26) view.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView wv = bridge == null ? null : bridge.getWebView();
                if (wv == null) { moveTaskToBack(true); return; }
                wv.evaluateJavascript(CLOSE_TOP_JS, closed -> {
                    if ("true".equals(closed)) return;
                    moveTaskToBack(true);
                });
            }
        });
    }

    // Out of sight, Chromium freezes a hidden page after about 5 minutes: no timer, no network answer, so no note from
    // Claude ever came (found on the emulator, story #250). While ListenService runs, the web view is told its window is
    // still visible, so the page keeps hearing the relay. It draws nothing meanwhile (the activity has no surface); the
    // page asks the App plugin, not document.hidden, whether the app is in front (android/web/shell.js).
    @Override
    public void onStop() {
        super.onStop();
        WebView wv = bridge == null ? null : bridge.getWebView();
        if (wv != null && ListenService.running) wv.dispatchWindowVisibilityChanged(android.view.View.VISIBLE);
    }

    // A font-size change in Android's settings reaches the page without restarting the activity (fontScale is in the
    // manifest's configChanges): the web view reads the size only when it is made, so it is handed over here.
    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        WebView wv = bridge == null ? null : bridge.getWebView();
        if (wv != null) wv.getSettings().setTextZoom(Math.round(newConfig.fontScale * 100));
    }
}
