package local.gnuradioworld;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;

/**
 * DESIGN.md section 3 / 8.2: "a foreground service that owns LocalServer
 * while Chrome shows a flowgraph, with a notification and a Stop action.
 * Stops itself after 30 minutes without a request." Shared by both apps
 * (DESIGN.md section 8.3): its notification text says nothing app-specific,
 * since it runs inside whichever app's process owns it (the standalone app's
 * normal process, or the ":radio" process of an app that embeds the library).
 */
public class ServeService extends Service {
    private static final String TAG = "GRW-SERVER";
    private static final String CHANNEL_ID = "grw-serve";
    private static final int NOTIF_ID = 1;
    private static final long IDLE_TIMEOUT_MS = 30 * 60 * 1000;
    private static final long IDLE_CHECK_PERIOD_MS = 60 * 1000;
    static final String ACTION_STOP = "local.gnuradioworld.STOP_SERVE";

    private static LocalServer server; // survives across start/stop of the service object itself
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable idleCheck = this::checkIdle;

    // startForegroundService() returns before onStartCommand() runs -- it only
    // queues the start on the main looper -- so RadioActivity cannot read the
    // port back synchronously. It instead hands a callback here, run once the
    // port is actually known.
    static volatile Runnable pendingReady;

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            Log.i(TAG, "stop requested from notification");
            stopSelf();
            return START_NOT_STICKY;
        }
        try {
            if (server == null) server = new LocalServer(this);
            int port = server.start();
            startForeground(NOTIF_ID, notification(port));
            handler.removeCallbacks(idleCheck);
            if (pendingReady != null) {
                Runnable r = pendingReady;
                pendingReady = null;
                r.run();
            }
            handler.postDelayed(idleCheck, IDLE_CHECK_PERIOD_MS);
            Log.i(TAG, "ServeService foreground, port " + port);
        } catch (java.io.IOException e) {
            Log.e(TAG, "could not start LocalServer: " + e);
            stopSelf();
        }
        return START_NOT_STICKY; // not meant to restart itself after being killed; the activity re-requests it
    }

    private void checkIdle() {
        if (server == null) return;
        long idleFor = System.currentTimeMillis() - server.lastRequestAt.get();
        if (idleFor >= IDLE_TIMEOUT_MS) {
            Log.i(TAG, "idle " + idleFor + "ms, stopping");
            stopSelf();
        } else {
            handler.postDelayed(idleCheck, IDLE_CHECK_PERIOD_MS);
        }
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacks(idleCheck);
        if (server != null) { server.stop(); server = null; }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    static Integer currentPort() { return server != null ? server.port() : null; }

    private void createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "Local flowgraph server", NotificationManager.IMPORTANCE_LOW);
            getSystemService(NotificationManager.class).createNotificationChannel(ch);
        }
    }

    private Notification notification(int port) {
        Intent stopIntent = new Intent(this, ServeService.class).setAction(ACTION_STOP);
        PendingIntent stopPending = PendingIntent.getService(this, 0, stopIntent,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Builder(this, CHANNEL_ID)
                .setContentTitle("Flowgraph server")
                .setContentText("Serving a flowgraph to Chrome on 127.0.0.1:" + port)
                .setSmallIcon(android.R.drawable.ic_menu_compass)
                .setOngoing(true)
                .addAction(new Notification.Action.Builder(null, "Stop", stopPending).build())
                .build();
    }
}
