package com.joshcough.roundhouse;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

// Keeps the app's process (and so the board's page) running while it is in the background, so it still hears Claude's
// notes through the relay and can show them (android/web/shell.js). Android freezes a background app within seconds
// otherwise. One quiet, low-priority notification says so; it never makes a sound. The iPhone gets the same notes from
// Apple's push service, which Android has no twin of without a Google (Firebase) project.
public class ListenService extends Service {
    static final String CHANNEL = "listening";
    static final int ID = 7001;
    static volatile boolean running = false;

    @Override
    public void onCreate() {
        super.onCreate();
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel c = new NotificationChannel(CHANNEL, "Listening for Claude", NotificationManager.IMPORTANCE_MIN);
            c.setDescription("Shown while the app keeps listening for Claude's notes in the background");
            c.setSound(null, null);
            c.setShowBadge(false);
            getSystemService(NotificationManager.class).createNotificationChannel(c);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent tap = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_roundhouse)
            .setColor(0xFFE4C36A) // the notes' tint (capacitor.config.json): one colour for the app in the shade
            .setContentTitle("Listening for Claude")
            .setContentText("Notes from your Mac arrive as notifications")
            .setContentIntent(tap)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .build();
        int type = Build.VERSION.SDK_INT >= 34 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING : 0;
        ServiceCompat.startForeground(this, ID, n, type);
        running = true;
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
