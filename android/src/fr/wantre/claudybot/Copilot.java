package fr.wantre.claudybot;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.app.KeyguardManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Rect;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.view.Display;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * « ClaudyBot Copilote » : le service d'accessibilité que Monsieur active lui-même dans les réglages d'Android.
 * Il photographie l'écran (partage et notes) et, seulement pendant un prêt ouvert avec le PIN, fait les gestes
 * demandés. Les protections sont ici, sur le téléphone : le serveur ne peut pas les lever.
 * Jamais : écran verrouillé, champs de mot de passe ou de paiement, banques, mots de passe, réglages, ClaudyBot.
 */
public class Copilot extends AccessibilityService {
    interface Done { void reply(JSONObject o); }

    static volatile Copilot live;
    static volatile long armedUntil;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private volatile float scale = 1f;   // pixels réels par pixel de la dernière image envoyée

    private static final String[] NEVER = {"fr.wantre.claudybot", "com.tailscale.ipn", "com.android.systemui", "com.android.vending"};
    private static final String[] NEVER_PARTS = {"bank", "banque", "banking", "password", "passwd", "keepass", "bitwarden", "lastpass", "1password", "onepassword",
            "dashlane", "nordpass", "proton.android.pass", "authenticator", "authy", "wallet", "settings", "permissioncontroller", "packageinstaller", "keychain",
            "securefolder", "knox", "paypal", "revolut", "lydia", "wise.android", "n26", "creditagricole", "bnpparibas", "societegenerale", "boursorama",
            "caisseepargne", "creditmutuel", "cm_prod", "cic_prod", "fortuneo", "hellobank", "fr.lcl", "binance", "coinbase", "crypto"};
    private static final String[] SECRET_FIELDS = {"password", "passwd", "mot de passe", "motdepasse", "passcode", "code secret", "code pin", "cvv", "cvc",
            "card number", "cardnumber", "numéro de carte", "iban"};

    static boolean never(CharSequence pkg) {
        if (pkg == null) return true;
        String p = pkg.toString().toLowerCase(Locale.ROOT);
        for (String s : NEVER) if (p.equals(s)) return true;
        for (String s : NEVER_PARTS) if (p.contains(s)) return true;
        return false;
    }

    static boolean armed() { return System.currentTimeMillis() < armedUntil; }
    static void arm(boolean on) { armedUntil = on ? System.currentTimeMillis() + 31 * 60_000L : 0; }

    @Override protected void onServiceConnected() { live = this; }
    @Override public void onAccessibilityEvent(AccessibilityEvent e) { }
    @Override public void onInterrupt() { }
    @Override public boolean onUnbind(android.content.Intent i) { live = null; arm(false); return super.onUnbind(i); }
    @Override public void onDestroy() { live = null; arm(false); super.onDestroy(); }

    private boolean locked() {
        KeyguardManager k = getSystemService(KeyguardManager.class);
        return k != null && k.isKeyguardLocked();
    }

    private String activeApp() {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        CharSequence p = root == null ? null : root.getPackageName();
        return p == null ? null : p.toString();
    }

    /** Les zones d'applications protégées visibles (écran partagé en deux, fenêtre flottante…). */
    private List<Rect> protectedZones() {
        List<Rect> zones = new ArrayList<>();
        for (AccessibilityWindowInfo w : getWindows()) {
            if (w.getType() != AccessibilityWindowInfo.TYPE_APPLICATION) continue;
            AccessibilityNodeInfo root = w.getRoot();
            if (root == null || never(root.getPackageName())) {
                Rect r = new Rect();
                w.getBoundsInScreen(r);
                zones.add(r);
            }
        }
        return zones;
    }

    private static JSONObject say(String key, Object value) {
        JSONObject o = new JSONObject();
        try { o.put(key, value); } catch (Exception e) { /* valeurs simples */ }
        return o;
    }
    static JSONObject error(String text) { return say("error", text); }

    // ------------------------------------------------------------------ voir
    void shot(Done done) { shot(done, true); }

    private void shot(Done done, boolean retry) {
        if (Build.VERSION.SDK_INT < 30) { done.reply(error("La capture demande Android 11 ou plus récent.")); return; }
        if (locked()) { done.reply(error("Écran verrouillé.")); return; }
        CallService.cloak(() -> takeScreenshot(Display.DEFAULT_DISPLAY, getMainExecutor(), new TakeScreenshotCallback() {
            @Override public void onSuccess(ScreenshotResult r) {
                CallService.uncloak();
                try {
                    Bitmap hardware = Bitmap.wrapHardwareBuffer(r.getHardwareBuffer(), r.getColorSpace());
                    Bitmap full = hardware.copy(Bitmap.Config.ARGB_8888, true);
                    r.getHardwareBuffer().close();
                    done.reply(encode(full));
                } catch (Exception e) { done.reply(error("Capture illisible.")); }
            }
            @Override public void onFailure(int code) {
                CallService.uncloak();
                if (retry && code == ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT) ui.postDelayed(() -> shot(done, false), 600);
                else done.reply(error("Android a refusé la capture (" + code + ")."));
            }
        }));
    }

    private JSONObject encode(Bitmap full) {
        Canvas canvas = new Canvas(full);
        Paint black = new Paint();
        black.setColor(Color.BLACK);
        boolean masked = false;
        String app = activeApp();
        // un écran protégé est noirci en entier ; l'écran d'accueil et la barre de notifications restent visibles
        if (app != null && never(app) && !app.equals("com.android.systemui")) { canvas.drawRect(0, 0, full.getWidth(), full.getHeight(), black); masked = true; }
        else for (Rect z : protectedZones()) { canvas.drawRect(z, black); masked = true; }
        float f = Math.min(1f, 1400f / Math.max(full.getWidth(), full.getHeight()));
        Bitmap small = f < 1 ? Bitmap.createScaledBitmap(full, Math.round(full.getWidth() * f), Math.round(full.getHeight() * f), true) : full;
        scale = full.getWidth() / (float) small.getWidth();
        String data;
        int quality = 72;
        do {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            small.compress(Bitmap.CompressFormat.JPEG, quality, out);
            data = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
            quality -= 12;
        } while (data.length() > 330_000 && quality > 20);
        JSONObject o = say("data", data);
        try {
            o.put("mime", "image/jpeg").put("masked", masked).put("width", small.getWidth()).put("height", small.getHeight()).put("app", app == null ? "" : app);
        } catch (Exception e) { /* valeurs simples */ }
        return o;
    }

    // ------------------------------------------------------------------ agir (prêt ouvert seulement)
    void perform(JSONObject c, Done done) {
        if (!armed()) { done.reply(error("Le prêt du téléphone est fermé.")); return; }
        if (locked()) { done.reply(error("Écran verrouillé : demandez à Monsieur de le déverrouiller.")); return; }
        String what = c.optString("do");
        if (what.equals("look")) {
            shot(o -> {
                if (o.has("data")) { try { o.put("image", o.remove("data")); o.remove("mime"); o.remove("masked"); } catch (Exception e) { /* simple */ } }
                done.reply(o);
            });
            return;
        }
        String key = c.optString("key");
        if (what.equals("key") && !key.equals("enter")) {   // quitter une application protégée reste permis
            int action = key.equals("back") ? GLOBAL_ACTION_BACK : key.equals("home") ? GLOBAL_ACTION_HOME : key.equals("recents") ? GLOBAL_ACTION_RECENTS
                    : key.equals("notifications") ? GLOBAL_ACTION_NOTIFICATIONS : -1;
            done.reply(action >= 0 && performGlobalAction(action) ? say("ok", true) : error("Bouton impossible."));
            return;
        }
        String app = activeApp();
        if (app == null || never(app) || !protectedZones().isEmpty()) {
            done.reply(error("Application protégée à l'écran" + (app == null ? "" : " (" + app + ")") + " : Claude ne peut pas y agir. Revenez à l'accueil."));
            return;
        }
        if (what.equals("type") || what.equals("key")) { write(c, what, done); return; }
        float x = (float) c.optDouble("x") * scale, y = (float) c.optDouble("y") * scale;
        Path path = new Path();
        path.moveTo(x, y);
        long time = c.optBoolean("long") ? 700 : 60;
        if (what.equals("swipe")) {
            path.lineTo((float) c.optDouble("x2") * scale, (float) c.optDouble("y2") * scale);
            time = 320;
        } else if (!what.equals("tap")) { done.reply(error("Geste inconnu.")); return; }
        final long duration = time;
        CallService.cloak(() -> {
            try {
                GestureDescription g = new GestureDescription.Builder().addStroke(new GestureDescription.StrokeDescription(path, 0, duration)).build();
                boolean sent = dispatchGesture(g, new GestureResultCallback() {
                    @Override public void onCompleted(GestureDescription d) { ui.postDelayed(CallService::uncloak, 80); done.reply(say("ok", true)); }
                    @Override public void onCancelled(GestureDescription d) { CallService.uncloak(); done.reply(error("Geste interrompu.")); }
                }, ui);
                if (!sent) { CallService.uncloak(); done.reply(error("Android a refusé le geste.")); }
            } catch (Exception e) { CallService.uncloak(); done.reply(error("Point hors de l'écran.")); }
        });
    }

    private void write(JSONObject c, String what, Done done) {
        AccessibilityNodeInfo field = findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
        if (field == null || !field.isEditable()) { done.reply(error("Aucun champ de saisie actif : touchez-le d'abord.")); return; }
        if (secret(field)) { done.reply(error("Champ de mot de passe ou de paiement : jamais rempli par Claude.")); return; }
        boolean ok;
        if (what.equals("key")) {
            ok = Build.VERSION.SDK_INT >= 30 && field.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId());
        } else {
            Bundle args = new Bundle();
            args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, c.optString("text"));
            ok = field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
        }
        done.reply(ok ? say("ok", true) : error("Ce champ n'accepte pas la saisie."));
    }

    private static boolean secret(AccessibilityNodeInfo n) {
        if (n.isPassword()) return true;
        String about = (String.valueOf(n.getHintText()) + " " + n.getViewIdResourceName() + " " + n.getContentDescription()).toLowerCase(Locale.ROOT);
        for (String s : SECRET_FIELDS) if (about.contains(s)) return true;
        return false;
    }
}
