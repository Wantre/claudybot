package fr.wantre.claudybot;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ComponentName;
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
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;
import android.service.quicksettings.TileService;
import android.text.TextUtils;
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
 * l'autorisation « Afficher par-dessus les autres applications », une barre flottante qu'on peut déplacer. Elle montre
 * la réponse de Claude, le passage noté ou l'erreur, et se réduit en pastille pour les jeux (1.14.0).
 * Une réunion ou une dictée (2.33) passe par le même service : la page donne ses mots et ses boutons dans « l ».
 */
public class CallService extends Service {
    private static final String CHANNEL = "cb-call";
    private static final int ID = 9;
    private static volatile CallService live;
    private static volatile JSONObject state;
    private static volatile boolean inCall;

    private static final int WIDE = 280;   // largeur de la barre, en dp : tient sur un écran de 320

    private final Handler ui = new Handler(Looper.getMainLooper());
    private LinearLayout root, bar, row, asking;
    private TextView title, status, card, question;
    private Chronometer clock;
    private View dot;
    private ImageView mute, notes, shot, screen, done, bubble;
    private PowerManager.WakeLock awake;
    private WindowManager.LayoutParams place;
    private boolean micType, cloaked, small, placedSmall;
    private long cardN = -1, cardUntil;

    static boolean active() { return inCall; }

    /** L'état de l'appel envoyé par la page : {on, name, muted, notes, share, t0, state, text, ask, card:{n,k,t}}.
     *  Réunion ou dictée : kind et l:{title, mute, mid, end} (mid absent : pas de bouton du milieu). */
    static void update(Context c, String json) {
        try {
            JSONObject o = new JSONObject(json);
            if (!o.optBoolean("on")) { end(); return; }
            state = o;
            if (!inCall) { inCall = true; tile(c); }
            if (live == null) c.startForegroundService(new Intent(c, CallService.class));
            else live.refresh();
        } catch (Exception e) { /* état illisible : on garde le précédent */ }
    }

    static void end() {
        inCall = false;
        state = null;
        Copilot.arm(false);
        CallService s = live;
        if (s != null) { live = null; s.rest(); s.hide(); s.stopForeground(true); s.stopSelf(); tile(s); }
    }

    /** La tuile des réglages rapides suit l'appel. */
    private static void tile(Context c) {
        try { TileService.requestListeningState(c, new ComponentName(c, CopilotTile.class)); } catch (Exception e) { /* tuile non ajoutée */ }
    }

    /** L'application revient devant ou s'en va : la barre disparaît ou apparaît. */
    static void visibility() { CallService s = live; if (s != null) s.paint(); }

    /** La barre s'efface le temps d'une capture ou d'un geste : Claude ne peut ni la voir ni la toucher. */
    static void cloak(Runnable then) {
        CallService s = live;
        if (s == null || s.root == null) { then.run(); return; }
        s.cloaked = true;
        s.root.setVisibility(View.GONE);
        s.ui.postDelayed(then, 140);
    }
    static void uncloak() { CallService s = live; if (s != null) { s.cloaked = false; s.paint(); } }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        live = this;
        String action = intent == null ? null : intent.getAction();
        if (action != null && action.startsWith("bar:") && state != null) { press(action.substring(4)); return START_NOT_STICKY; }
        channel();
        foreground();   // obligatoire avant tout arrêt
        stayAwake();
        if (state == null) { stopForeground(true); stopSelf(); return START_NOT_STICKY; }
        paint();
        return START_NOT_STICKY;
    }

    /** Écran éteint, le processeur reste éveillé tant qu'on écoute (4 h au plus). */
    private void stayAwake() {
        if (awake != null || state == null) return;
        try {
            awake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "claudybot:ecoute");
            awake.setReferenceCounted(false);
            awake.acquire(4 * 3600 * 1000L);
        } catch (Exception e) { awake = null; }
    }
    private void rest() { try { if (awake != null && awake.isHeld()) awake.release(); } catch (Exception e) { /* déjà rendu */ } awake = null; }

    /** Les mots de la page (réunion, dictée) ; null pour un appel. */
    private static JSONObject words() { JSONObject s = state; return s == null || s.optString("kind").isEmpty() ? null : s.optJSONObject("l"); }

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
        NotificationChannel c = new NotificationChannel(CHANNEL, "Appel, réunion, dictée", NotificationManager.IMPORTANCE_LOW);   // déjà créé : seul son nom change
        c.setDescription("Les commandes de l'appel, de la réunion ou de la dictée quand vous quittez ClaudyBot");
        c.setShowBadge(false);
        nm.createNotificationChannel(c);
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
        JSONObject l = words();
        PendingIntent open = PendingIntent.getActivity(this, 20, openApp(), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = new Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_notif).setColor(0xFFC8552B)
                .setContentTitle(l != null ? l.optString("title") : "Appel avec " + s.optString("name", "Claude")).setContentText(ask.isEmpty() ? said(s) : ask)
                .setContentIntent(open).setOngoing(true).setOnlyAlertOnce(true).setUsesChronometer(true).setWhen(s.optLong("t0", System.currentTimeMillis()));
        if (l != null) {   // réunion, dictée : pause, repère, terminer ; en pause le compteur s'arrête
            b.setStyle(new Notification.BigTextStyle().bigText(said(s))).setUsesChronometer(!s.optBoolean("muted")).setShowWhen(!s.optBoolean("muted"));
            b.addAction(action(l.optString("mute"), "mute", 23, false));
            if (l.has("mid")) b.addAction(action(l.optString("mid"), "mark", 26, false));
            b.addAction(action(l.optString("end"), "end", 25, false));
            return b.build();
        }
        if (!ask.isEmpty()) {
            b.setStyle(new Notification.BigTextStyle().bigText(ask));
            b.addAction(action("Autoriser", "allow", 21, true)).addAction(action("Refuser", "deny", 22, false));
        } else {
            b.setStyle(new Notification.BigTextStyle().bigText(said(s)));   // sans la barre, la réponse se lit ici
            b.addAction(action(s.optBoolean("muted") ? "Rouvrir le micro" : "Couper le micro", "mute", 23, false));
            b.addAction(action(s.optBoolean("notes") ? "Fin des notes" : "Notes", "notes", 24, false));
        }
        b.addAction(action("Raccrocher", "end", 25, false));
        return b.build();
    }

    /** La dernière réponse, le dernier passage noté ou l'erreur ; sinon l'état de l'appel. */
    private static String said(JSONObject s) {
        JSONObject c = s.optJSONObject("card");
        if (c == null || c.optString("t").isEmpty()) return s.optString("text");
        String k = c.optString("k");
        if (!s.optString("kind").isEmpty()) return s.optBoolean("muted") ? s.optString("text") : c.optString("t");
        return (k.equals("note") ? "Noté : " : k.equals("me") ? "Vous : " : "") + c.optString("t");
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
        v.setPadding(dp(11), dp(11), dp(11), dp(11));
        v.setBackground(round(fill, dp(22)));
        v.setOnClickListener(x -> press(a));
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(dp(44), dp(44));
        p.leftMargin = dp(1);
        p.rightMargin = dp(1);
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

    private TextView small(int color, float size) {
        TextView v = new TextView(this);
        v.setTextColor(color);
        v.setTextSize(size);
        v.setSingleLine();
        v.setEllipsize(TextUtils.TruncateAt.END);
        return v;
    }

    /** Un bloc de texte sous les boutons, à la largeur de la barre. */
    private TextView block(int lines) {
        TextView v = new TextView(this);
        v.setTextColor(0xFFF4EBE4);
        v.setTextSize(13);
        v.setMaxLines(lines);
        v.setEllipsize(TextUtils.TruncateAt.END);
        v.setPadding(dp(12), dp(8), dp(12), dp(8));
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(dp(WIDE), LinearLayout.LayoutParams.WRAP_CONTENT);
        p.topMargin = dp(6);
        bar.addView(v, p);
        return v;
    }

    /** Déplacer à la main ; un simple appui fait tap. */
    private void draggable(View handle, Runnable tap) {
        handle.setOnTouchListener(new View.OnTouchListener() {
            float sx, sy;
            int ox, oy;
            boolean moved;
            @Override public boolean onTouch(View v, MotionEvent e) {
                if (e.getActionMasked() == MotionEvent.ACTION_DOWN) { sx = e.getRawX(); sy = e.getRawY(); ox = place.x; oy = place.y; moved = false; return true; }
                if (e.getActionMasked() == MotionEvent.ACTION_MOVE) {
                    if (!moved && Math.hypot(e.getRawX() - sx, e.getRawY() - sy) < dp(8)) return true;
                    moved = true;
                    place.x = ox + Math.round(e.getRawX() - sx);
                    place.y = Math.max(0, oy + Math.round(e.getRawY() - sy));
                    if (root != null) getSystemService(WindowManager.class).updateViewLayout(root, place);
                    return true;
                }
                if (e.getActionMasked() == MotionEvent.ACTION_UP) {
                    if (!moved && tap != null) { v.performClick(); tap.run(); }
                    else getSharedPreferences("cb", MODE_PRIVATE).edit().putInt(small ? "bub_x" : "bar_x", place.x).putInt(small ? "bub_y" : "bar_y", place.y).apply();
                }
                return true;
            }
        });
    }

    private void build() {
        SharedPreferences sp = getSharedPreferences("cb", MODE_PRIVATE);
        small = sp.getBoolean("bar_min", false);
        root = new LinearLayout(this);

        bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.VERTICAL);
        bar.setGravity(Gravity.CENTER_HORIZONTAL);
        bar.setBackground(round(0xF21F1612, dp(26)));
        bar.setPadding(dp(6), dp(4), dp(6), dp(6));
        root.addView(bar);

        LinearLayout head = new LinearLayout(this);
        head.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout who = new LinearLayout(this);
        who.setGravity(Gravity.CENTER_VERTICAL);
        who.setPadding(dp(12), 0, 0, 0);
        dot = new View(this);
        who.addView(dot, new LinearLayout.LayoutParams(dp(9), dp(9)));
        title = small(0xFFF4EBE4, 13);
        title.setMaxWidth(dp(92));
        title.setPadding(dp(8), 0, dp(8), 0);
        who.addView(title);
        status = small(0xFFB9A89E, 12);
        who.addView(status, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        clock = new Chronometer(this);
        clock.setTextColor(0xFFB9A89E);
        clock.setTextSize(12);
        clock.setPadding(dp(6), 0, dp(4), 0);
        who.addView(clock);
        head.addView(who, new LinearLayout.LayoutParams(0, dp(36), 1));
        ImageView fold = new ImageView(this);
        fold.setImageResource(R.drawable.ic_cb_min);
        fold.setContentDescription("Réduire en pastille");
        fold.setPadding(dp(8), dp(8), dp(8), dp(8));
        fold.setOnClickListener(x -> fold(true));
        head.addView(fold, new LinearLayout.LayoutParams(dp(36), dp(36)));
        bar.addView(head, new LinearLayout.LayoutParams(dp(WIDE), LinearLayout.LayoutParams.WRAP_CONTENT));
        draggable(who, null);   // on déplace la barre par son en-tête

        row = new LinearLayout(this);
        mute = button(row, R.drawable.ic_cb_mic, "Couper le micro", 0x00000000, "mute");
        notes = button(row, R.drawable.ic_cb_note, "Mode Notes", 0x00000000, "notes");
        notes.setOnClickListener(x -> press(words() != null ? "mark" : "notes"));
        shot = button(row, R.drawable.ic_cb_shot, "Capture d'écran", 0x00000000, "shot");
        screen = button(row, R.drawable.ic_cb_screen, "Partager l'écran", 0x00000000, "screen");
        button(row, R.drawable.ic_cb_app, "Ouvrir ClaudyBot", 0x00000000, "app");
        done = button(row, R.drawable.ic_cb_end, "Raccrocher", 0xFFC8492F, "end");
        bar.addView(row);

        card = block(6);
        card.setBackground(round(0xFF33251E, dp(16)));
        card.setOnClickListener(x -> { cardUntil = 0; paint(); });
        question = block(4);
        asking = new LinearLayout(this);
        word("Refuser", 0xFF4A3A32, "deny");
        word("Autoriser", 0xFF4F7A4A, "allow");
        bar.addView(asking, new LinearLayout.LayoutParams(dp(WIDE), LinearLayout.LayoutParams.WRAP_CONTENT));

        bubble = new ImageView(this);
        bubble.setContentDescription("Copilote : ouvrir la barre");
        bubble.setPadding(dp(14), dp(14), dp(14), dp(14));
        root.addView(bubble, new LinearLayout.LayoutParams(dp(52), dp(52)));
        draggable(bubble, () -> fold(false));

        place = new WindowManager.LayoutParams(WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT);
        seat(false);
        getSystemService(WindowManager.class).addView(root, place);
    }

    /** La barre et la pastille ont chacune leur place. */
    private void seat(boolean mini) {
        SharedPreferences sp = getSharedPreferences("cb", MODE_PRIVATE);
        placedSmall = mini;
        place.gravity = Gravity.TOP | (mini ? Gravity.START : Gravity.CENTER_HORIZONTAL);
        place.x = sp.getInt(mini ? "bub_x" : "bar_x", mini ? dp(8) : 0);
        place.y = sp.getInt(mini ? "bub_y" : "bar_y", dp(mini ? 140 : 40));
    }

    private void fold(boolean mini) {
        small = mini;
        getSharedPreferences("cb", MODE_PRIVATE).edit().putBoolean("bar_min", mini).apply();
        paint();
    }

    private void paint() {
        ui.post(() -> {
            JSONObject s = state;
            if (s == null || WatchService.appVisible || !Settings.canDrawOverlays(this)) { hide(); return; }
            try {
                if (root == null) build();
            } catch (Exception e) { root = null; return; }
            root.setVisibility(cloaked ? View.GONE : View.VISIBLE);
            String ask = s.optString("ask");
            boolean mini = small && ask.isEmpty();   // une demande d'accord rouvre la barre
            if (mini != placedSmall) { seat(mini); getSystemService(WindowManager.class).updateViewLayout(root, place); }
            bar.setVisibility(mini ? View.GONE : View.VISIBLE);
            bubble.setVisibility(mini ? View.VISIBLE : View.GONE);

            boolean muted = s.optBoolean("muted");
            String mood = s.optString("state");
            int tint = muted ? 0xFFF08A74 : mood.equals("speak") ? 0xFFF6B27F : mood.equals("think") || mood.equals("work") ? 0xFFE8B25A : 0xFF99AB7B;
            dot.setBackground(round(tint, dp(5)));
            GradientDrawable halo = round(0xF21F1612, dp(26));
            halo.setStroke(dp(3), tint);
            bubble.setBackground(halo);
            bubble.setImageResource(muted ? R.drawable.ic_cb_mic_off : s.optBoolean("notes") ? R.drawable.ic_cb_note : R.drawable.ic_cb_mic);

            JSONObject l = words();
            notes.setImageResource(l != null ? R.drawable.ic_cb_mark : R.drawable.ic_cb_note);
            notes.setContentDescription(l != null ? l.optString("mid") : "Mode Notes");
            notes.setVisibility(l != null && !l.has("mid") ? View.GONE : View.VISIBLE);
            done.setImageResource(l != null ? R.drawable.ic_cb_done : R.drawable.ic_cb_end);
            done.setContentDescription(l != null ? l.optString("end") : "Raccrocher");
            shot.setVisibility(l != null ? View.GONE : View.VISIBLE);
            screen.setVisibility(l != null ? View.GONE : View.VISIBLE);
            title.setText(l != null ? s.optString("name") : s.optBoolean("notes") ? "Notes" : s.optString("name", "Claude"));
            status.setText(s.optString("text"));
            clock.setBase(SystemClock.elapsedRealtime() - Math.max(0, System.currentTimeMillis() - s.optLong("t0", System.currentTimeMillis())));
            clock.start();
            mute.setImageResource(muted ? R.drawable.ic_cb_mic_off : R.drawable.ic_cb_mic);
            mute.setContentDescription(l != null ? l.optString("mute") : muted ? "Rouvrir le micro" : "Couper le micro");
            mute.setBackground(round(muted ? 0xFF5A2A20 : 0x00000000, dp(22)));
            notes.setBackground(round(l == null && s.optBoolean("notes") ? 0xFF6B5347 : 0x00000000, dp(22)));
            screen.setBackground(round(s.optBoolean("share") ? 0xFF6B5347 : 0x00000000, dp(22)));

            JSONObject c = s.optJSONObject("card");
            long now = SystemClock.elapsedRealtime();
            if (c != null && c.optLong("n") != cardN) {
                cardN = c.optLong("n");
                long stay = c.optString("k").equals("reply") ? Math.min(45000, 8000 + c.optString("t").length() * 70L) : 7000;
                cardUntil = now + stay;
                card.setText(said(s));
                card.setTextColor(c.optString("k").equals("err") ? 0xFFF7B4A4 : 0xFFF4EBE4);
                ui.postDelayed(this::paint, stay + 50);
            }
            card.setVisibility(now < cardUntil && ask.isEmpty() ? View.VISIBLE : View.GONE);
            question.setText(ask);
            question.setVisibility(ask.isEmpty() ? View.GONE : View.VISIBLE);
            asking.setVisibility(ask.isEmpty() ? View.GONE : View.VISIBLE);
        });
    }

    private void hide() {
        if (root == null) return;
        try { getSystemService(WindowManager.class).removeView(root); } catch (Exception e) { /* déjà retirée */ }
        root = null;
        cardN = -1;
    }

    @Override public void onTaskRemoved(Intent i) { end(); }
    @Override public void onDestroy() { rest(); hide(); if (live == this) live = null; super.onDestroy(); }
    @Override public IBinder onBind(Intent i) { return null; }
}
