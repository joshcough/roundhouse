package com.joshcough.roundhouse;

import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// Keeps the page hearing Claude's notes in the background (android/web/shell.js). Two parts:
//   - ListenService, a foreground service, so Android does not freeze the app's process;
//   - a "tick" event every 5 s: a web view in the background runs its own timers about once a minute, so the page's
//     check for new notes is driven from here instead (an event runs its listener at once; the relay's answers come on
//     the page's WebSocket, which is not slowed down).
// The page starts it while a profile is in use.
@CapacitorPlugin(name = "Listen")
public class ListenPlugin extends Plugin {
    static final long EVERY_MS = 5000;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean ticking = false;
    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            if (!ticking) return;
            notifyListeners("tick", null);
            handler.postDelayed(this, EVERY_MS);
        }
    };

    @PluginMethod
    public void start(PluginCall call) {
        if (!ticking) { ticking = true; handler.postDelayed(tick, EVERY_MS); }
        Intent i = new Intent(getContext(), ListenService.class);
        try {
            if (Build.VERSION.SDK_INT >= 26) getContext().startForegroundService(i); else getContext().startService(i);
            call.resolve();
        } catch (Exception e) {
            call.reject("could not start: " + e.getMessage()); // Android refuses one started from the background
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        ticking = false;
        handler.removeCallbacks(tick);
        getContext().stopService(new Intent(getContext(), ListenService.class));
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        ticking = false;
        handler.removeCallbacks(tick);
        getContext().stopService(new Intent(getContext(), ListenService.class));
    }
}
