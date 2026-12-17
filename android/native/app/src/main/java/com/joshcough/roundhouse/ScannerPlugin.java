package com.joshcough.roundhouse;

import android.content.Intent;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.journeyapps.barcodescanner.ScanIntentResult;
import com.journeyapps.barcodescanner.ScanOptions;

// Reads the pairing QR code on the Mac's board (Settings, Connection, Pair a device) with the camera, like the iPhone
// app's scanner. Answers {text} ("" when he backs out); the board's Bridge/Link.js checks it is a pairing text.
@CapacitorPlugin(name = "Scanner")
public class ScannerPlugin extends Plugin {

    @PluginMethod
    public void scan(PluginCall call) {
        ScanOptions o = new ScanOptions()
            .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
            .setPrompt("Point the camera at the QR code on your Mac's board")
            .setBeepEnabled(false) // never a sound
            .setOrientationLocked(false);
        Intent intent = o.createScanIntent(getActivity());
        startActivityForResult(call, intent, "scanned");
    }

    @ActivityCallback
    private void scanned(PluginCall call, ActivityResult result) {
        if (call == null) return;
        ScanIntentResult r = ScanIntentResult.parseActivityResult(result.getResultCode(), result.getData());
        JSObject ret = new JSObject();
        ret.put("text", r.getContents() == null ? "" : r.getContents());
        call.resolve(ret);
    }
}
