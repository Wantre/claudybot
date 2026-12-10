package fr.wantre.claudybot;

import android.app.Notification;
import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.webkit.CookieManager;

import java.io.OutputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Boutons « Autoriser » / « Refuser » d'une notification : la réponse part au PC qui l'a demandée. */
public class PermReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        final Context c = context.getApplicationContext();
        final String id = intent.getStringExtra("id"), pc = intent.getStringExtra("pc"), decision = intent.getStringExtra("decision");
        final int nid = intent.getIntExtra("nid", 0);
        if (id == null || !id.matches("[0-9a-f]{6,32}") || !("allow".equals(decision) || "deny".equals(decision))) return;
        final PendingResult pending = goAsync();
        new Thread(() -> {
            String title;
            try {
                SharedPreferences sp = c.getSharedPreferences("cb", Context.MODE_PRIVATE);
                String base = sp.getString("url", null);
                String u = base.replaceAll("/+$", "") + "/api/permissions/" + id + (pc == null || pc.isEmpty() ? "" : "?pc=" + Uri.encode(pc));
                HttpURLConnection h = (HttpURLConnection) new URL(u).openConnection();
                h.setRequestMethod("POST"); h.setDoOutput(true); h.setConnectTimeout(6000); h.setReadTimeout(9000);
                String ck = CookieManager.getInstance().getCookie(base); if (ck != null) h.setRequestProperty("Cookie", ck);
                h.setRequestProperty("X-CBR", "1"); h.setRequestProperty("Content-Type", "application/json");
                try (OutputStream o = h.getOutputStream()) { o.write(("{\"decision\":\"" + decision + "\"}").getBytes("UTF-8")); }
                int code = h.getResponseCode();
                if (code == 200) {
                    ByteArrayOutputStream bo = new ByteArrayOutputStream();
                    try (InputStream in = h.getInputStream()) { byte[] b = new byte[1024]; int k; while ((k = in.read(b)) > 0) bo.write(b, 0, k); }
                    boolean ok = new org.json.JSONObject(bo.toString("UTF-8")).optBoolean("ok", false);
                    title = !ok ? "Demande déjà traitée ou expirée" : "allow".equals(decision) ? "Autorisé" : "Refusé";
                } else title = code == 401 ? "Session fermée : ouvrez ClaudyBot" : "Réponse non transmise : ouvrez ClaudyBot";
                h.disconnect();
            } catch (Exception e) { title = "PC injoignable : ouvrez ClaudyBot"; }
            try {
                WatchService.channels(c);
                Intent open = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                Notification n = new Notification.Builder(c, WatchService.CH_MSG).setSmallIcon(R.drawable.ic_notif).setContentTitle(title)
                        .setAutoCancel(true).setOnlyAlertOnce(true).setTimeoutAfter(8000)
                        .setContentIntent(android.app.PendingIntent.getActivity(c, nid, open, android.app.PendingIntent.FLAG_IMMUTABLE)).build();
                c.getSystemService(NotificationManager.class).notify(nid, n);
            } finally { pending.finish(); }
        }, "cb-perm").start();
    }
}
