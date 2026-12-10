package fr.wantre.claudybot;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.webkit.CookieManager;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Veille ClaudyBot : interroge le flux de notifications du serveur (tous les PC) toutes les 20 s et affiche
 * des notifications natives (le WebView n'a pas le Web Push). Tourne même app fermée ; relancée au démarrage si activée.
 */
public class WatchService extends Service {
    static final String CH_WATCH = "cb-watch", CH_MSG = "cb-msg";
    static volatile boolean appVisible = false;
    volatile boolean run = true; Thread th;

    static void channels(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm.getNotificationChannel(CH_MSG) == null) {
            NotificationChannel m = new NotificationChannel(CH_MSG, "Messages de ClaudyBot", NotificationManager.IMPORTANCE_HIGH);
            m.setDescription("Tours terminés, autorisations, questions des agents, limites"); nm.createNotificationChannel(m);
        }
        if (nm.getNotificationChannel(CH_WATCH) == null) {
            NotificationChannel w = new NotificationChannel(CH_WATCH, "Veille", NotificationManager.IMPORTANCE_MIN);
            w.setDescription("Indique que ClaudyBot surveille vos PC en arrière-plan"); w.setShowBadge(false); nm.createNotificationChannel(w);
        }
    }

    static void show(Context c, String title, String body, String url, int id) { show(c, title, body, url, id, null, null); }

    static void show(Context c, String title, String body, String url, int id, JSONObject perm, String pc) {
        channels(c);
        Intent i = new Intent(c, MainActivity.class).setAction("fr.wantre.claudybot.OPEN").putExtra("url", url == null ? "/" : url)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(c, id, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = new Notification.Builder(c, CH_MSG).setSmallIcon(R.drawable.ic_notif).setContentTitle(title)
                .setContentText(body).setStyle(new Notification.BigTextStyle().bigText(body)).setAutoCancel(true).setContentIntent(pi)
                .setColor(0xFFC8552B);
        // boutons à partir d'Android 12 : « Autoriser » exige alors le téléphone déverrouillé
        if (perm != null && Build.VERSION.SDK_INT >= 31) {
            if (perm.optBoolean("allow", false)) b.addAction(answer(c, "Autoriser", "allow", perm.optString("id"), pc, id, true));
            b.addAction(answer(c, "Refuser", "deny", perm.optString("id"), pc, id, false));
        }
        c.getSystemService(NotificationManager.class).notify(id, b.build());
    }

    static Notification.Action answer(Context c, String label, String decision, String perm, String pc, int nid, boolean locked) {
        Intent i = new Intent(c, PermReceiver.class).setAction("fr.wantre.claudybot.PERM." + decision + "." + perm)
                .putExtra("id", perm).putExtra("pc", pc).putExtra("decision", decision).putExtra("nid", nid);
        PendingIntent p = PendingIntent.getBroadcast(c, nid, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Action.Builder a = new Notification.Action.Builder(null, label, p);
        if (locked && Build.VERSION.SDK_INT >= 31) a.setAuthenticationRequired(true);
        return a.build();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        channels(this);
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent pi = PendingIntent.getActivity(this, 1, open, PendingIntent.FLAG_IMMUTABLE);
        Notification n = new Notification.Builder(this, CH_WATCH).setSmallIcon(R.drawable.ic_notif).setContentTitle("ClaudyBot veille")
                .setContentText("Vous serez prévenu dès qu'un PC a besoin de vous.").setContentIntent(pi).setOngoing(true).build();
        if (Build.VERSION.SDK_INT >= 34) startForeground(7, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE); else startForeground(7, n);
        if (th == null) { th = new Thread(this::loop, "cb-watch"); th.start(); }
        return START_STICKY;
    }

    void loop() {
        SharedPreferences sp = getSharedPreferences("cb", MODE_PRIVATE);
        while (run) {
            try {
                String base = sp.getString("url", null);
                if (base != null && sp.getBoolean("watch", false)) {
                    double since = Double.longBitsToDouble(sp.getLong("feed_since", Double.doubleToLongBits(0)));
                    String u = base.replaceAll("/+$", "") + "/api/notify/feed?all=1&since=" + since;
                    HttpURLConnection c = (HttpURLConnection) new URL(u).openConnection();
                    String ck = CookieManager.getInstance().getCookie(base); if (ck != null) c.setRequestProperty("Cookie", ck);
                    c.setRequestProperty("X-CBR", "1"); c.setConnectTimeout(8000); c.setReadTimeout(15000);
                    if (c.getResponseCode() == 200) {
                        ByteArrayOutputStream bo = new ByteArrayOutputStream();
                        try (InputStream in = c.getInputStream()) { byte[] b = new byte[8192]; int k; while ((k = in.read(b)) > 0) bo.write(b, 0, k); }
                        JSONObject o = new JSONObject(bo.toString("UTF-8")); JSONArray a = o.optJSONArray("items");
                        double max = since;
                        if (since == 0) max = o.optDouble("now", 0);   // premier passage : rien d'ancien n'est notifié
                        else if (a != null) for (int i = 0; i < a.length(); i++) {
                            JSONObject x = a.getJSONObject(i); double ts = x.optDouble("ts", 0); if (ts <= since) continue;
                            max = Math.max(max, ts);
                            if (appVisible) continue;   // l'app est à l'écran : elle affiche déjà tout
                            String pc = x.optString("pc", ""); String title = x.optString("title") + (pc.isEmpty() || x.optString("title").contains(pc) ? "" : " · " + pc);
                            show(this, title, x.optString("body"), x.optString("url", "/"), (int) (ts * 10 % Integer.MAX_VALUE), x.optJSONObject("perm"), pc);
                        }
                        sp.edit().putLong("feed_since", Double.doubleToLongBits(max)).apply();
                    }
                    c.disconnect();
                }
            } catch (Exception e) { /* réseau absent : on réessaie */ }
            try { Thread.sleep(20000); } catch (InterruptedException e) { return; }
        }
    }

    @Override public void onDestroy() { run = false; if (th != null) th.interrupt(); super.onDestroy(); }
    @Override public IBinder onBind(Intent i) { return null; }
}
