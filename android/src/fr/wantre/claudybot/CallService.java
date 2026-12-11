package fr.wantre.claudybot;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.Chronometer;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

/**
 * L'appel hors de l'application : garde le micro et la page actifs, affiche la notification d'appel et, avec
 * l'autorisation « Afficher par-dessus les autres applications », une barre flottante qu'on peut déplacer.
 */
public class CallService extends Service {
    private static final String CHANNEL = "cb-call";
    private static final int ID = 9;
    private static volatile CallService live;
    private static volatile JSONObject state;
    private static volatile boolean inCall;

    private final Handler ui = new Handler(Looper.getMainLooper());
    private LinearLayout bar, row, asking;
    private TextView title, line, question;
    private Chronometer clock;
    private ImageView mute, notes, screen;
    private WindowManager.LayoutParams place;
    private boolean micType, cloaked;

    static boolean active() { return inCall; }

    /** L'état de l'appel envoyé par la page : {on, name, muted, notes, share, t0, state, text, ask}. */
    static void update(Context c, String json) {
        try {
            JSONObject o = new JSONObject(json);
            if (!o.optBoolean("on")) { end(); return; }
            state = o;
            inCall = true;
            if (live == null) c.startForegroundService(new Intent(c, CallService.class));
            else live.refresh();
        } catch (Exception e) { /* état illisible : on garde le précédent */ }
    }

    static void end() {
        inCall = false;
        state = null;
        Copilot.arm(false);
        CallService s = live;
        if (s != null) { live = null; s.hide(); s.stopForeground(true); s.stopSelf(); }
    }

    /** L'application revient devant ou s'en va : la barre disparaît ou apparaît. */
    static void visibility() { CallService s = live; if (s != null) s.paint(); }

    /** La barre s'efface le temps d'une capture ou d'un geste : Claude ne peut ni la voir ni la toucher. */
    static void cloak(Runnable then) {
        CallService s = live;
        if (s == null || s.bar == null) { then.run(); return; }
        s.cloaked = true;
        s.bar.setVisibility(View.GONE);
        s.ui.postDelayed(then, 140);
    }
    static void uncloak() { CallService s = live; if (s != null) { s.cloaked = false; s.paint(); } }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        live = this;
        String action = intent == null ? null : intent.getAction();
        if (action != null && action.startsWith("bar:") && state != null) { press(action.substring(4)); return START_NOT_STICKY; }
        channel();
        foreground();   // obligatoire avant tout arrêt
        if (state == null) { stopForeground(true); stopSelf(); return START_NOT_STICKY; }
        paint();
        return START_NOT_STICKY;
    }

    private void refresh() {
        ui.post(() -> {
            if (state == null) return;
            if (!micType && mayUseMic() && WatchService.appVisible) foreground();
            else getSystemService(NotificationManager.class).notify(ID, notification());
            paint();
        });
    }

    private boolean mayUseMic() { return checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED; }

    private void foreground() {
        Notification n = notification();
        try {
            if (Build.VERSION.SDK_INT >= 30 && mayUseMic()) { startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE); micType = true; return; }
        } catch (Exception e) { /* micro refusé hors écran : on continue sans */ }
        if (Build.VERSION.SDK_INT >= 34) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(ID, n);
    }

    private void channel() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel c = new NotificationChannel(CHANNEL, "Appel en cours", NotificationManager.IMPORTANCE_LOW);
            c.setDescription("Les commandes de l'appel quand vous quittez ClaudyBot");
            c.setShowBadge(false);
            nm.createNotificationChannel(c);
        }
    }

    private PendingIntent intentFor(String a, int code) {
        return PendingIntent.getService(this, code, new Intent(this, CallService.class).setAction("bar:" + a), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private Notification.Action action(String label, String a, int code, boolean unlock) {
        Notification.Action.Builder b = new Notification.Action.Builder(null, label, intentFor(a, code));
        if (unlock && Build.VERSION.SDK_INT >= 31) b.setAuthenticationRequired(true);
        return b.build();
    }

    private Notification notification() {
        JSONObject s = state == null ? new JSONObject() : state;
        String ask = s.optString("ask");
        PendingIntent open = PendingIntent.getActivity(this, 20, openApp(), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = new Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_notif).setColor(0xFFC8552B)
                .setContentTitle("Appel avec " + s.optString("name", "Claude")).setContentText(ask.isEmpty() ? s.optString("text") : ask)
                .setContentIntent(open).setOngoing(true).setOnlyAlertOnce(true).setUsesChronometer(true).setWhen(s.optLong("t0", System.currentTimeMillis()));
        if (!ask.isEmpty()) {
            b.setStyle(new Notification.BigTextStyle().bigText(ask));
            b.addAction(action("Autoriser", "allow", 21, true)).addAction(action("Refuser", "deny", 22, false));
        } else {
            b.addAction(action(s.optBoolean("muted") ? "Rouvrir le micro" : "Couper le micro", "mute", 23, false));
            b.addAction(action(s.optBoolean("notes") ? "Fin des notes" : "Notes", "notes", 24, false));
        }
        b.addAction(action("Raccrocher", "end", 25, false));
        return b.build();
    }

    private Intent openApp() {
        return new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    }

    private void press(String a) {
        if (a.equals("app")) { try { startActivity(openApp()); } catch (Exception e) { /* sans l'autorisation, la notification l'ouvre */ } return; }
        MainActivity.barAction(a);
    }

    // ------------------------------------------------------------------ la barre flottante
    private int dp(float v) { return Math.round(v * getResources().getDisplayMetrics().density); }

    private static GradientDrawable round(int color, float radius) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(color);
        d.setCornerRadius(radius);
        return d;
    }

    private ImageView button(LinearLayout into, int icon, String label, int fill, String a) {
        ImageView v = new ImageView(this);
        v.setImageResource(icon);
        v.setContentDescription(label);
        v.setPadding(dp(10), dp(10), dp(10), dp(10));
        v.setBackground(round(fill, dp(22)));
        v.setOnClickListener(x -> press(a));
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(dp(44), dp(44));
        p.leftMargin = dp(2);
        into.addView(v, p);
        return v;
    }

    private TextView word(String text, int fill, String a) {
        TextView v = new TextView(this);
        v.setText(text);
        v.setTextColor(Color.WHITE);
        v.setTextSize(14);
        v.setGravity(Gravity.CENTER);
        v.setBackground(round(fill, dp(20)));
        v.setOnClickListener(x -> press(a));
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, dp(40), 1);
        p.leftMargin = dp(4);
        p.rightMargin = dp(4);
        asking.addView(v, p);
        return v;
    }

    private void build() {
        bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.VERTICAL);
        bar.setBackground(round(0xF21F1612, dp(26)));
        bar.setPadding(dp(6), dp(6), dp(6), dp(6));

        row = new LinearLayout(this);
        row.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout who = new LinearLayout(this);
        who.setOrientation(LinearLayout.VERTICAL);
        who.setPadding(dp(10), 0, dp(6), 0);
        title = new TextView(this);
        title.setTextColor(0xFFF4EBE4);
        title.setTextSize(13);
        title.setMaxWidth(dp(86));
        title.setSingleLine();
        clock = new Chronometer(this);
        clock.setTextColor(0xFFB9A89E);
        clock.setTextSize(12);
        line = title;
        who.addView(title);
        who.addView(clock);
        row.addView(who);
        mute = button(row, R.drawable.ic_cb_mic, "Couper le micro", 0x00000000, "mute");
        notes = button(row, R.drawable.ic_cb_note, "Mode Notes", 0x00000000, "notes");
        button(row, R.drawable.ic_cb_shot, "Capture d'écran", 0x00000000, "shot");
        screen = button(row, R.drawable.ic_cb_screen, "Partager l'écran", 0x00000000, "screen");
        button(row, R.drawable.ic_cb_app, "Ouvrir ClaudyBot", 0x00000000, "app");
        button(row, R.drawable.ic_cb_end, "Raccrocher", 0xFFC8492F, "end");
        bar.addView(row);

        question = new TextView(this);
        question.setTextColor(0xFFF4EBE4);
        question.setTextSize(13);
        question.setMaxLines(4);
        question.setMaxWidth(dp(330));
        question.setPadding(dp(12), dp(8), dp(12), dp(8));
        bar.addView(question);
        asking = new LinearLayout(this);
        word("Refuser", 0xFF4A3A32, "deny");
        word("Autoriser", 0xFF4F7A4A, "allow");
        bar.addView(asking);

        SharedPreferences sp = getSharedPreferences("cb", MODE_PRIVATE);
        place = new WindowManager.LayoutParams(WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT);
        place.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
        place.x = sp.getInt("bar_x", 0);
        place.y = sp.getInt("bar_y", dp(40));
        who.setOnTouchListener(new View.OnTouchListener() {   // on déplace la barre par le nom
            float sx, sy;
            int ox, oy;
            @Override public boolean onTouch(View v, MotionEvent e) {
                if (e.getActionMasked() == MotionEvent.ACTION_DOWN) { sx = e.getRawX(); sy = e.getRawY(); ox = place.x; oy = place.y; return true; }
                if (e.getActionMasked() == MotionEvent.ACTION_MOVE) {
                    place.x = ox + Math.round(e.getRawX() - sx);
                    place.y = Math.max(0, oy + Math.round(e.getRawY() - sy));
                    if (bar != null) getSystemService(WindowManager.class).updateViewLayout(bar, place);
                    return true;
                }
                if (e.getActionMasked() == MotionEvent.ACTION_UP) sp.edit().putInt("bar_x", place.x).putInt("bar_y", place.y).apply();
                return true;
            }
        });
        getSystemService(WindowManager.class).addView(bar, place);
    }

    private void paint() {
        ui.post(() -> {
            JSONObject s = state;
            if (s == null || WatchService.appVisible || !Settings.canDrawOverlays(this)) { hide(); return; }
            try {
                if (bar == null) build();
            } catch (Exception e) { bar = null; return; }
            bar.setVisibility(cloaked ? View.GONE : View.VISIBLE);
            line.setText(s.optBoolean("notes") ? "Notes" : s.optString("name", "Claude"));
            clock.setBase(SystemClock.elapsedRealtime() - Math.max(0, System.currentTimeMillis() - s.optLong("t0", System.currentTimeMillis())));
            clock.start();
            boolean muted = s.optBoolean("muted");
            mute.setImageResource(muted ? R.drawable.ic_cb_mic_off : R.drawable.ic_cb_mic);
            mute.setContentDescription(muted ? "Rouvrir le micro" : "Couper le micro");
            mute.setBackground(round(muted ? 0xFF5A2A20 : 0x00000000, dp(22)));
            notes.setBackground(round(s.optBoolean("notes") ? 0xFF6B5347 : 0x00000000, dp(22)));
            screen.setBackground(round(s.optBoolean("share") ? 0xFF6B5347 : 0x00000000, dp(22)));
            String ask = s.optString("ask");
            question.setText(ask);
            question.setVisibility(ask.isEmpty() ? View.GONE : View.VISIBLE);
            asking.setVisibility(ask.isEmpty() ? View.GONE : View.VISIBLE);
        });
    }

    private void hide() {
        if (bar == null) return;
        try { getSystemService(WindowManager.class).removeView(bar); } catch (Exception e) { /* déjà retirée */ }
        bar = null;
    }

    @Override public void onTaskRemoved(Intent i) { end(); }
    @Override public void onDestroy() { hide(); if (live == this) live = null; super.onDestroy(); }
    @Override public IBinder onBind(Intent i) { return null; }
}
