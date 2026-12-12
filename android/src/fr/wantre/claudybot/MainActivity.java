package fr.wantre.claudybot;

import android.graphics.drawable.Icon;
import android.content.ComponentName;
import android.app.StatusBarManager;
import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipDescription;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputConnectionWrapper;
import android.view.inputmethod.InputContentInfo;
import android.content.ClipboardManager;
import android.content.ContentValues;
import android.app.DownloadManager;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import java.io.OutputStream;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PersistableBundle;
import android.provider.Settings;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.media.AudioManager;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import java.util.Locale;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.webkit.*;
import android.widget.*;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.ConnectException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.net.URL;
import java.text.SimpleDateFormat;
import java.util.*;
import java.util.concurrent.*;

/**
 * ClaudyBot : coque WebView vers un serveur ClaudyBot Remote, sur le réseau Tailscale uniquement.
 * Zéro saisie : détecte Tailscale, essaie les adresses connues (IP d'abord, puis noms via 100.100.100.100),
 * garde celle qui répond, et liste les serveurs trouvés (via /api/devices du serveur joint).
 */
public class MainActivity extends Activity {
    static volatile String pendingStart;   // « copilot » ou « note », demandé par la tuile ou un raccourci
    volatile boolean fromOutside;          // la dernière capture a été demandée depuis une autre application
    static volatile MainActivity me;   // la barre d'appel parle à la page
    Shell shell;   // copie de l'application gardée sur le téléphone (ouverture immédiate, même hors ligne)
    static final int[] PORTS = {8792, 8791};
    FrameLayout root; WebView web; LinearLayout gate; SharedPreferences sp;
    final Handler ui = new Handler(Looper.getMainLooper());
    final ExecutorService pool = Executors.newFixedThreadPool(8);
    String base, lastFailUrl; long lastFailAt; volatile int scanId = 0; boolean scanning = false;
    ValueCallback<Uri[]> chooser; PermissionRequest pendingPerm; Uri cameraUri;
    static final int REQ_FILE = 11, REQ_MIC = 12, REQ_SPEECH = 13, REQ_NOTIF = 14, REQ_LOC = 15, REQ_REC = 16, REQ_ASK = 17;
    String pendingLoc;   // identifiant JS d'une position demandée pendant la question d'autorisation
    SpeechRecognizer sr; boolean srWant = false, srLong = false; int srFails = 0; String srLang = "fr-FR"; String pendingOpen;
    final List<String[]> attempts = new ArrayList<>();   // {adresse, résultat}
    final List<JSONObject> found = new ArrayList<>();    // serveurs ayant répondu : {url, pc, v}

    int c(int id) { return getResources().getColor(id, getTheme()); }
    int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }

    // ------------------------------------------------------------------ journal (coque)
    synchronized void alog(String level, String msg) {
        try {
            JSONArray a = new JSONArray(sp.getString("log", "[]")); JSONObject o = new JSONObject();
            SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US); f.setTimeZone(TimeZone.getTimeZone("UTC"));
            o.put("ts", f.format(new Date())); o.put("level", level); o.put("msg", msg.length() > 300 ? msg.substring(0, 300) : msg); a.put(o);
            JSONArray n = new JSONArray(); for (int i = Math.max(0, a.length() - 150); i < a.length(); i++) n.put(a.get(i));
            sp.edit().putString("log", n.toString()).apply();
        } catch (Exception e) { /* journal best effort */ }
    }
    // ---- coller une image : depuis le clavier (presse-papiers, GIF) ou l'image copiée ; la page la reçoit par takePaste()
    volatile String pasted;
    void pasteImage(Uri uri, String mime, Runnable after) {
        pool.execute(() -> {
            JSONObject o = new JSONObject();
            try {
                if (uri == null || !"content".equals(uri.getScheme())) throw new Exception("source refusée");
                String type = getContentResolver().getType(uri);
                if (type == null || !type.startsWith("image/")) type = mime != null && mime.startsWith("image/") && !mime.endsWith("*") ? mime : "image/png";
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                try (InputStream in = getContentResolver().openInputStream(uri)) {
                    byte[] buf = new byte[65536]; int n;
                    while ((n = in.read(buf)) > 0) { out.write(buf, 0, n); if (out.size() > 15_000_000) throw new Exception("Image trop volumineuse (15 Mo max)."); }
                }
                String ext = type.substring(6).replace("jpeg", "jpg").replaceAll("[^a-z0-9]", "");
                o.put("name", "image." + ext).put("mime", type).put("data", android.util.Base64.encodeToString(out.toByteArray(), android.util.Base64.NO_WRAP));
            } catch (Exception e) {
                try { o.put("error", "Image illisible."); } catch (Exception ignored) { /* ignore */ }
                alog("warn", "collage : " + e.getClass().getSimpleName());
            }
            if (after != null) after.run();
            pasted = o.toString();
            ui.post(() -> { if (web != null) web.evaluateJavascript("window.__cbPaste&&window.__cbPaste()", null); });
        });
    }
    /** WebView qui annonce au clavier qu'elle accepte les images (sinon : « Cette application ne permet pas de coller des images ici »). */
    class PasteWeb extends WebView {
        PasteWeb(Context context) { super(context); }
        /** Pendant un appel, la page reste « visible » : sinon elle s'endort dès qu'on sort de ClaudyBot. */
        @Override protected void onWindowVisibilityChanged(int v) { super.onWindowVisibilityChanged(CallService.active() ? View.VISIBLE : v); }
        @Override public InputConnection onCreateInputConnection(EditorInfo info) {
            InputConnection base = super.onCreateInputConnection(info);
            if (base == null) return null;
            info.contentMimeTypes = new String[]{"image/*"};
            return new InputConnectionWrapper(base, false) {
                @Override public boolean commitContent(InputContentInfo content, int flags, Bundle opts) {
                    if ((flags & InputConnection.INPUT_CONTENT_GRANT_READ_URI_PERMISSION) != 0) {
                        try { content.requestPermission(); } catch (Exception e) { return false; }
                    }
                    pasteImage(content.getContentUri(), content.getDescription().getMimeType(0), () -> { try { content.releasePermission(); } catch (Exception e) { /* ignore */ } });
                    return true;
                }
            };
        }
    }
    class Bridge {
        // Valeur du coffre (1.14.0) : marquée « sensible », Android masque alors son aperçu du presse-papiers.
        @JavascriptInterface public void copySecret(String text) {
            ui.post(() -> {
                ClipData c = ClipData.newPlainText("ClaudyBot", text);
                PersistableBundle x = new PersistableBundle();
                x.putBoolean("android.content.extra.IS_SENSITIVE", true);
                c.getDescription().setExtras(x);
                ((ClipboardManager) getSystemService(CLIPBOARD_SERVICE)).setPrimaryClip(c);
            });
        }
        // ---- Copilote (1.13.0) : écran, barre d'appel, gestes pendant un prêt
        @JavascriptInterface public String screenState() { return Build.VERSION.SDK_INT < 30 ? "none" : Copilot.live != null ? "ready" : "off"; }
        @JavascriptInterface public void screenshot(String id, boolean explicit) {
            if (id == null || !id.matches("[a-zA-Z0-9-]{1,40}")) return;
            ui.post(() -> {
                if (explicit) fromOutside = !WatchService.appVisible;
                if (Copilot.live == null) { shotReply(id, Copilot.error("Service « ClaudyBot Copilote » coupé.")); return; }
                if (!WatchService.appVisible) { Copilot.live.shot(o -> shotReply(id, o)); return; }
                if (!explicit) { JSONObject o = new JSONObject(); try { o.put("skip", true); } catch (Exception e) { /* simple */ } shotReply(id, o); return; }
                moveTaskToBack(true);   // on photographie ce qui était sous ClaudyBot
                ui.postDelayed(() -> { if (Copilot.live != null) Copilot.live.shot(o -> shotReply(id, o)); else shotReply(id, Copilot.error("Service coupé.")); }, 700);
            });
        }
        @JavascriptInterface public void callBar(String json) { ui.post(() -> CallService.update(MainActivity.this, json)); }
        @JavascriptInterface public void toFront() {
            ui.post(() -> { try { startActivity(new Intent(MainActivity.this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP)); } catch (Exception e) { /* la notification reste */ } });
        }
        // ---- Copilote partout (1.14.0)
        @JavascriptInterface public void leave() { ui.post(() -> moveTaskToBack(true)); }
        @JavascriptInterface public void goBack() { ui.post(() -> { if (fromOutside) { fromOutside = false; moveTaskToBack(true); } }); }
        @JavascriptInterface public String takeStart() { String m = pendingStart; pendingStart = null; return m == null ? "" : m; }
        @JavascriptInterface public String copilotState() {
            JSONObject o = new JSONObject();
            try {
                o.put("mic", checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED);
                o.put("overlay", Settings.canDrawOverlays(MainActivity.this));
                o.put("screen", screenState());
                o.put("tile", sp.getBoolean("tile", false));
            } catch (Exception e) { /* simple */ }
            return o.toString();
        }
        @JavascriptInterface public void askMic() {
            ui.post(() -> requestPermissions(Build.VERSION.SDK_INT >= 33 ? new String[]{Manifest.permission.RECORD_AUDIO, "android.permission.POST_NOTIFICATIONS"} : new String[]{Manifest.permission.RECORD_AUDIO}, REQ_ASK));
        }
        @JavascriptInterface public void addTile() { ui.post(MainActivity.this::addTile); }
        @JavascriptInterface public void openAccessibility() {
            ui.post(() -> { try { startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)); } catch (Exception e) { /* ignore */ } });
        }
        @JavascriptInterface public void phoneArmed(boolean on) { Copilot.arm(on); }
        @JavascriptInterface public void phoneDo(String json) {
            ui.post(() -> {
                try {
                    JSONObject c = new JSONObject(json);
                    String id = c.optString("id");
                    if (!id.matches("[a-zA-Z0-9-]{1,40}")) return;
                    Copilot.Done done = o -> { try { o.put("id", id); } catch (Exception e) { /* simple */ } ui.post(() -> js("__cbPhone", o)); };
                    if (Copilot.live == null) { done.reply(Copilot.error("Service « ClaudyBot Copilote » coupé sur le téléphone.")); return; }
                    if (!Copilot.armed()) { done.reply(Copilot.error("Le prêt du téléphone est fermé.")); return; }
                    if (WatchService.appVisible) { moveTaskToBack(true); ui.postDelayed(() -> { if (Copilot.live != null) Copilot.live.perform(c, done); }, 700); }
                    else Copilot.live.perform(c, done);
                } catch (Exception e) { alog("warn", "geste : " + e.getClass().getSimpleName()); }
            });
        }
        @JavascriptInterface public String takePaste() { String x = pasted; pasted = null; return x == null ? "" : x; }
        /** Date de l'image copiée (0 : pas d'image). Seul le type est consulté. */
        @JavascriptInterface public String clipImage() {
            try {
                ClipDescription d = ((ClipboardManager) getSystemService(CLIPBOARD_SERVICE)).getPrimaryClipDescription();
                return d != null && d.hasMimeType("image/*") ? String.valueOf(Math.max(1, d.getTimestamp())) : "0";
            } catch (Exception e) { return "0"; }
        }
        @JavascriptInterface public void clipPaste() {
            ui.post(() -> {
                ClipData c = ((ClipboardManager) getSystemService(CLIPBOARD_SERVICE)).getPrimaryClip();
                if (c != null && c.getItemCount() > 0) pasteImage(c.getItemAt(0).getUri(), c.getDescription().getMimeType(0), null);
            });
        }
        @JavascriptInterface public String getLog() { return sp.getString("log", "[]"); }
        @JavascriptInterface public void clearLog() { sp.edit().putString("log", "[]").apply(); }
        @JavascriptInterface public String version() { return appVersion(); }
        /** 2.31 : met l'application à jour depuis le PC (APK déjà vérifié par le PC, empreinte recontrôlée ici). Comptes rendus : window.__cbInstall({state, text}). */
        @JavascriptInterface public void installApk(String url, String sha256, String version) {
            if (url == null || !okUrl(url) || !"/api/update/apk".equals(Uri.parse(url).getPath())) { ui.post(() -> Toast.makeText(MainActivity.this, "Adresse refusée", Toast.LENGTH_SHORT).show()); return; }
            Installer.listener = (s, t) -> ui.post(() -> { try { js("__cbInstall", new JSONObject().put("state", s).put("text", t)); } catch (Exception e) { /* ignore */ } });
            pool.execute(() -> Installer.run(MainActivity.this, url, sha256, version));
        }
        @JavascriptInterface public boolean canInstall() { return getPackageManager().canRequestPackageInstalls(); }
        // ---- déverrouillage par empreinte (1.10) : réponses dans window.__cbBio({id, signature | error})
        @JavascriptInterface public String bioState() { return Bio.state(MainActivity.this); }
        @JavascriptInterface public String bioCreate() { try { return Bio.create(); } catch (Exception e) { alog("warn", "empreinte : " + e.getClass().getSimpleName()); return ""; } }
        @JavascriptInterface public void bioForget() { Bio.forget(); }
        @JavascriptInterface public void bioSign(String id, String challenge) {
            if (id == null || !id.matches("[a-z0-9]{1,24}") || challenge == null || !challenge.matches("[A-Za-z0-9_-]{20,80}")) return;
            ui.post(() -> Bio.sign(MainActivity.this, id, challenge, o -> ui.post(() -> { if (web != null) web.evaluateJavascript("window.__cbBio&&window.__cbBio(" + o.toString() + ")", null); })));
        }
        @JavascriptInterface public void copy(String t) {
            ui.post(() -> { ((ClipboardManager) getSystemService(CLIPBOARD_SERVICE)).setPrimaryClip(ClipData.newPlainText("ClaudyBot", t)); Toast.makeText(MainActivity.this, "Copié", Toast.LENGTH_SHORT).show(); });
        }
        /** Télécharge un fichier de ClaudyBot (session du WebView) dans Téléchargements. */
        @JavascriptInterface public void download(String url, String name) { ui.post(() -> dl(url, name, null)); }
        /** Partage un fichier (image, PDF…) vers une autre appli : copie dans Téléchargements puis partage. */
        @JavascriptInterface public void shareFile(String url, String name) { pool.execute(() -> shareFileBg(url, name)); }
        @JavascriptInterface public void share(String title, String t) {
            ui.post(() -> { Intent i = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_SUBJECT, title).putExtra(Intent.EXTRA_TEXT, t); startActivity(Intent.createChooser(i, title)); });
        }
        // ---- dictée native (le WebView Android n'a pas de reconnaissance vocale qui marche)
        @JavascriptInterface public boolean hasSpeech() { return SpeechRecognizer.isRecognitionAvailable(MainActivity.this); }
        @JavascriptInterface public void speechStart(String lang) { srLang = lang == null || lang.isEmpty() ? "fr-FR" : lang; ui.post(() -> speechBegin()); }
        /** Réunion ou dictée (2.33) : écoute longue, sans le bip de chaque reprise, et qui se relance seule après un incident. */
        @JavascriptInterface public void speechLong(String lang) { srLang = lang == null || lang.isEmpty() ? "fr-FR" : lang; ui.post(() -> { srLong = true; srFails = 0; hushBeep(true); speechBegin(); }); }
        @JavascriptInterface public void speechStop() { ui.post(() -> speechEnd(true)); }
        // Mode Appel : synthèse vocale native (voix du téléphone), événements dans window.__cbTTS
        @JavascriptInterface public boolean hasTTS() { return ttsReady; }
        @JavascriptInterface public void speak(String text, String lang, String id) { ui.post(() -> ttsSpeak(text, lang, id)); }
        @JavascriptInterface public void stopSpeak() { ui.post(() -> { if (tts != null) tts.stop(); }); }
        // voix par agent (1.7) : voix françaises installées, puis lecture avec voix, débit et hauteur choisis
        @JavascriptInterface public String voices() {
            JSONArray out = new JSONArray();
            try { if (tts != null && ttsReady) { List<String> names = new ArrayList<>(); for (Voice v : tts.getVoices()) if ("fr".equals(v.getLocale().getLanguage()) && !v.isNetworkConnectionRequired()) names.add(v.getName()); Collections.sort(names); for (String n : names) out.put(n); } }
            catch (Exception e) { /* aucune liste : voix par défaut */ }
            return out.toString();
        }
        /** Voix françaises installées (1.8) : celles du téléphone d'abord, puis les voix en ligne, plus naturelles. */
        @JavascriptInterface public String voicesDetail() { return voicesFor("fr"); }
        /** Voix installées pour une langue (1.9) : « fr », « en », « es »... */
        @JavascriptInterface public String voicesFor(String lang) {
            String code = new Locale(lang == null || lang.isEmpty() ? "fr" : lang).getLanguage(), home = code.toUpperCase(Locale.ROOT);
            JSONArray out = new JSONArray();
            try {
                if (tts != null && ttsReady) {
                    List<Voice> list = new ArrayList<>();
                    for (Voice v : tts.getVoices()) if (code.equals(v.getLocale().getLanguage()) && !(v.getFeatures() != null && v.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED))) list.add(v);
                    Collections.sort(list, (a, b) -> a.isNetworkConnectionRequired() != b.isNetworkConnectionRequired() ? (a.isNetworkConnectionRequired() ? 1 : -1)
                            : !a.getLocale().equals(b.getLocale()) ? (home.equals(a.getLocale().getCountry()) ? -1 : home.equals(b.getLocale().getCountry()) ? 1 : a.getLocale().getCountry().compareTo(b.getLocale().getCountry()))
                            : a.getName().compareTo(b.getName()));
                    for (Voice v : list) out.put(new JSONObject().put("name", v.getName()).put("locale", v.getLocale().toLanguageTag()).put("network", v.isNetworkConnectionRequired()).put("quality", v.getQuality()));
                }
            } catch (Exception e) { /* aucune liste : voix par défaut */ }
            return out.toString();
        }
        @JavascriptInterface public void speakAs(String text, String id, String voice, float rate, float pitch) { ui.post(() -> ttsSpeakAs(text, id, voice, rate, pitch, "fr-FR")); }
        @JavascriptInterface public void speakIn(String text, String id, String voice, float rate, float pitch, String lang) { ui.post(() -> ttsSpeakAs(text, id, voice, rate, pitch, lang)); }
        // ---- micro brut (1.9) pour les modèles d'écoute installés sur le PC : en mémoire seulement, événements dans window.__cbRec
        @JavascriptInterface public void recStart(String id) { ui.post(() -> recBegin(id)); }
        @JavascriptInterface public void recStop(String id) { Rec r = rec; if (r != null && r.id.equals(id)) { r.keep = true; r.run = false; } }
        @JavascriptInterface public void recCancel(String id) { Rec r = rec; if (r != null && r.id.equals(id)) { r.keep = false; r.run = false; } }
        @JavascriptInterface public void callAudio(boolean on) { ui.post(() -> { try { AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE); am.setMode(on ? AudioManager.MODE_IN_COMMUNICATION : AudioManager.MODE_NORMAL); am.setSpeakerphoneOn(on); } catch (Exception e) { /* ignore */ } }); }
        // ---- notifications, veille, démarrage automatique
        @JavascriptInterface public void notify(String title, String body, String url) { WatchService.show(MainActivity.this, title, body, url, (int) (System.currentTimeMillis() % 100000)); }
        @JavascriptInterface public boolean notifAllowed() { return Build.VERSION.SDK_INT < 33 || checkSelfPermission("android.permission.POST_NOTIFICATIONS") == PackageManager.PERMISSION_GRANTED; }
        @JavascriptInterface public void askNotif() { if (Build.VERSION.SDK_INT >= 33) ui.post(() -> requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, REQ_NOTIF)); }
        @JavascriptInterface public boolean getWatch() { return sp.getBoolean("watch", false); }
        @JavascriptInterface public void setWatch(boolean on) {
            sp.edit().putBoolean("watch", on).apply();
            ui.post(() -> { Intent i = new Intent(MainActivity.this, WatchService.class); if (on) { askNotif(); startForegroundService(i); } else stopService(i); });
            alog("info", "veille " + (on ? "activée" : "coupée"));
        }
        @JavascriptInterface public boolean getAutostart() { return sp.getBoolean("autostart", false); }
        @JavascriptInterface public void setAutostart(boolean on) { sp.edit().putBoolean("autostart", on).apply(); alog("info", "démarrage auto " + (on ? "activé" : "coupé")); }
        @JavascriptInterface public boolean canOverlay() { return Settings.canDrawOverlays(MainActivity.this); }
        @JavascriptInterface public void openOverlaySettings() {
            ui.post(() -> { try { startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName()))); } catch (Exception e) { /* ignore */ } });
        }
        /** Position du téléphone pour un message (trajets, « près de moi ») : réponse dans window.__cbLoc({id, lat, lon, acc} ou {id, error}). */
        @JavascriptInterface public void location(String id) { ui.post(() -> locate(id)); }
        /** Thème choisi dans l'app (clair / sombre) : barres d'état et de navigation assorties, même si Android est dans l'autre mode. */
        @JavascriptInterface public void bars(String color, boolean light) {
            if (color == null || !color.matches("#[0-9a-fA-F]{6}")) return;
            ui.post(() -> { try {
                int col = Color.parseColor(color);
                getWindow().setStatusBarColor(col); getWindow().setNavigationBarColor(col); root.setBackgroundColor(col); if (web != null) web.setBackgroundColor(col);
                root.setSystemUiVisibility(light ? (View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR) : 0);
            } catch (Exception e) { /* ignore */ } });
        }
        @JavascriptInterface public void openBatterySettings() {
            ui.post(() -> { try { startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)); } catch (Exception e) { /* ignore */ } });
        }
    }
    // ------------------------------------------------------------------ position (pont natif : l'adresse http du tailnet n'a pas accès à la géolocalisation du WebView)
    boolean has(String perm) { return checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED; }
    void locEvent(String id, Location l, String err) {
        try {
            JSONObject o = new JSONObject(); o.put("id", id == null ? "" : id);
            if (l != null) { o.put("lat", l.getLatitude()); o.put("lon", l.getLongitude()); o.put("acc", l.hasAccuracy() ? Math.round(l.getAccuracy()) : 0); }
            else o.put("error", err == null ? "Position introuvable." : err);
            js("__cbLoc", o);
        } catch (Exception e) { /* ignore */ }
    }
    void locate(String id) {
        boolean fine = has(Manifest.permission.ACCESS_FINE_LOCATION), coarse = has(Manifest.permission.ACCESS_COARSE_LOCATION);
        if (!fine && !coarse) {
            pendingLoc = id;
            requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_LOC);
            return;
        }
        final LocationManager lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        if (lm == null) { locEvent(id, null, "Localisation indisponible sur ce téléphone."); return; }
        final List<String> provs = new ArrayList<>();
        try { if (fine && lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) provs.add(LocationManager.GPS_PROVIDER); } catch (Exception e) { /* absent */ }
        try { if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) provs.add(LocationManager.NETWORK_PROVIDER); } catch (Exception e) { /* absent */ }
        if (provs.isEmpty()) { locEvent(id, null, "Localisation désactivée sur le téléphone : activez-la dans les réglages rapides."); return; }
        Location last = null;   // dernière position connue : réponse immédiate si elle est récente et assez précise
        for (String p : provs) { try { Location l = lm.getLastKnownLocation(p); if (l != null && (last == null || l.getTime() > last.getTime())) last = l; } catch (SecurityException e) { /* refusé */ } }
        if (last != null && System.currentTimeMillis() - last.getTime() < 120000 && last.hasAccuracy() && last.getAccuracy() <= 150) { locEvent(id, last, null); return; }
        final Location stale = last; final Location[] best = {null}; final boolean[] done = {false};
        final LocationListener ll = new LocationListener() {
            @Override public void onLocationChanged(Location l) {
                if (done[0] || l == null) return;
                if (best[0] == null || (l.hasAccuracy() && (!best[0].hasAccuracy() || l.getAccuracy() < best[0].getAccuracy()))) best[0] = l;
                if (best[0].hasAccuracy() && best[0].getAccuracy() <= 60) finish();
            }
            @Override public void onStatusChanged(String p, int s, Bundle b) {}
            @Override public void onProviderEnabled(String p) {}
            @Override public void onProviderDisabled(String p) {}
            void finish() {
                if (done[0]) return; done[0] = true;
                try { lm.removeUpdates(this); } catch (Exception e) { /* ignore */ }
                Location r = best[0] != null ? best[0] : stale;
                if (r != null) locEvent(id, r, null); else locEvent(id, null, "Position introuvable : GPS lent ou à l'intérieur. Réessayez près d'une fenêtre.");
            }
        };
        for (String p : provs) { try { lm.requestLocationUpdates(p, 0L, 0f, ll, Looper.getMainLooper()); } catch (SecurityException e) { /* refusé */ } }
        ui.postDelayed(() -> { if (!done[0]) { done[0] = true; try { lm.removeUpdates(ll); } catch (Exception e) { /* ignore */ }
            Location r = best[0] != null ? best[0] : stale;
            if (r != null) locEvent(id, r, null); else locEvent(id, null, "Position introuvable : GPS lent ou à l'intérieur. Réessayez près d'une fenêtre."); } }, 12000);
    }
    // ------------------------------------------------------------------ dictée native
    TextToSpeech tts; boolean ttsReady = false;
    void ttsInit() {
        tts = new TextToSpeech(this, (st) -> {
            ttsReady = st == TextToSpeech.SUCCESS;
            if (!ttsReady) return;
            tts.setLanguage(Locale.FRANCE);
            tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override public void onStart(String id) { ttsEvent("start", id); }
                @Override public void onDone(String id) { ttsEvent("done", id); }
                @Override public void onError(String id) { ttsEvent("error", id); }
                @Override public void onStop(String id, boolean interrupted) { ttsEvent("stop", id); }
            });
        });
    }
    void ttsSpeak(String text, String lang, String id) {
        if (tts == null || !ttsReady || text == null) { ttsEvent("error", id); return; }
        try { tts.setSpeechRate(1f); tts.setPitch(1f); if (lang != null && !lang.isEmpty()) tts.setLanguage(Locale.forLanguageTag(lang)); } catch (Exception e) { /* langue par défaut */ }
        tts.speak(text, TextToSpeech.QUEUE_ADD, null, id == null ? String.valueOf(System.nanoTime()) : id);
    }
    void ttsSpeakAs(String text, String id, String voice, float rate, float pitch, String lang) {
        if (tts == null || !ttsReady || text == null) { ttsEvent("error", id); return; }
        try {
            tts.setLanguage(lang == null || lang.isEmpty() ? Locale.FRANCE : Locale.forLanguageTag(lang));
            if (voice != null && !voice.isEmpty()) for (Voice v : tts.getVoices()) if (v.getName().equals(voice)) { tts.setVoice(v); break; }
            tts.setSpeechRate(Math.max(0.5f, Math.min(2f, rate)));
            tts.setPitch(Math.max(0.5f, Math.min(2f, pitch)));
        } catch (Exception e) { /* voix par défaut */ }
        tts.speak(text, TextToSpeech.QUEUE_ADD, null, id == null ? String.valueOf(System.nanoTime()) : id);
    }
    void ttsEvent(String t, String id) { ui.post(() -> { try { JSONObject o = new JSONObject(); o.put("t", t); o.put("id", id == null ? "" : id); js("__cbTTS", o); } catch (Exception e) { /* ignore */ } }); }
    // mise à jour de l'interface : demande au service worker de vérifier tout de suite, puis recharge une fois quand la nouvelle version prend la main
    static final String UPD_JS = "(function(){if(!navigator.serviceWorker)return;if(!window.__cbUpd){window.__cbUpd=1;var had=!!navigator.serviceWorker.controller,done=false;navigator.serviceWorker.addEventListener('controllerchange',function(){if(had&&!done){done=true;location.reload();}});}navigator.serviceWorker.getRegistrations().then(function(rs){rs.forEach(function(r){r.update().catch(function(){});});});})()";
    void shotReply(String id, JSONObject o) {
        try { o.put("t", "shot"); o.put("id", id); } catch (Exception e) { /* simple */ }
        ui.post(() -> js("__cbHost", o));
    }
    /** Un bouton de la barre d'appel ou de sa notification. */
    static void barAction(String a) {
        MainActivity m = me;
        if (m == null || !a.matches("mute|notes|shot|screen|end|allow|deny|mark")) return;
        m.ui.post(() -> { if (m.web != null) m.web.evaluateJavascript("window.__cbHost&&window.__cbHost({t:'bar',a:'" + a + "'})", null); });
    }
    /** Android 13 propose la tuile d'un geste ; avant, on explique. */
    void addTile() {
        if (Build.VERSION.SDK_INT >= 33) {
            try {
                getSystemService(StatusBarManager.class).requestAddTileService(new ComponentName(this, CopilotTile.class), "Copilote",
                        Icon.createWithResource(this, R.drawable.ic_notif), getMainExecutor(), r -> {
                            if (r == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ADDED || r == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ALREADY_ADDED) sp.edit().putBoolean("tile", true).apply();
                        });
                return;
            } catch (Exception e) { /* on explique */ }
        }
        Toast.makeText(this, "Ouvrez les réglages rapides, touchez le crayon et glissez la tuile « Copilote ».", Toast.LENGTH_LONG).show();
    }
    void checkUpdate() { if (web != null) web.evaluateJavascript(UPD_JS, null); }
    void js(String fn, JSONObject o) { if (web != null) web.evaluateJavascript("window." + fn + "&&window." + fn + "(" + o + ")", null); }
    void speechEvent(String t, String text) { try { JSONObject o = new JSONObject(); o.put("t", t); if (text != null) o.put("text", text); js("__cbSpeech", o); } catch (Exception e) { /* ignore */ } }
    long lastLevel;

    // ------------------------------------------------------------ enregistrement du micro (16 kHz mono)
    static final class Rec { final String id; volatile boolean run = true, keep; Rec(String id) { this.id = id; } }
    volatile Rec rec; String recWanted;
    void recEvent(String id, String t, String key, Object value) {
        ui.post(() -> { try { JSONObject o = new JSONObject(); o.put("id", id); o.put("t", t); if (key != null) o.put(key, value); js("__cbRec", o); } catch (Exception e) { /* ignore */ } });
    }
    void recBegin(String id) {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) { recWanted = id; requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_REC); return; }
        if (srWant) speechEnd(false);   // un seul usage du micro à la fois
        if (rec != null) rec.run = false;
        final Rec r = new Rec(id);
        rec = r;
        new Thread(() -> recRun(r), "cb-rec").start();
    }
    void recRun(Rec r) {
        AudioRecord a = null;
        try {
            int min = AudioRecord.getMinBufferSize(16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            a = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, 16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(min, 6400));
            if (a.getState() != AudioRecord.STATE_INITIALIZED) throw new IllegalStateException("micro indisponible");
            a.startRecording();
            recEvent(r.id, "start", null, null);
            ByteArrayOutputStream pcm = new ByteArrayOutputStream();
            byte[] buf = new byte[3200];   // 100 ms
            while (r.run) {
                int n = a.read(buf, 0, buf.length);
                if (n <= 0) break;
                if (pcm.size() < 16000 * 2 * 90) pcm.write(buf, 0, n);   // 90 s au plus
                double sum = 0;
                for (int i = 0; i + 1 < n; i += 2) { short s = (short) ((buf[i] & 0xff) | (buf[i + 1] << 8)); sum += (double) s * s; }
                double rms = Math.sqrt(sum / Math.max(1, n / 2)) / 32768.0;
                double v = Math.max(0, Math.min(1, (20 * Math.log10(rms + 1e-6) + 60) / 50));
                if (r.run) recEvent(r.id, "level", "v", Math.round(v * 100) / 100.0);
            }
            if (r.keep) recEvent(r.id, "data", "b64", android.util.Base64.encodeToString(wav(pcm.toByteArray()), android.util.Base64.NO_WRAP));
        } catch (Exception e) {
            alog("error", "micro : " + e.getClass().getSimpleName());
            recEvent(r.id, "error", "text", "unavailable");
        } finally {
            if (a != null) { try { a.stop(); } catch (Exception e) { /* déjà arrêté */ } a.release(); }
        }
    }
    static byte[] wav(byte[] pcm) {
        java.nio.ByteBuffer b = java.nio.ByteBuffer.allocate(44 + pcm.length).order(java.nio.ByteOrder.LITTLE_ENDIAN);
        b.put("RIFF".getBytes()).putInt(36 + pcm.length).put("WAVEfmt ".getBytes()).putInt(16).putShort((short) 1).putShort((short) 1)
         .putInt(16000).putInt(32000).putShort((short) 2).putShort((short) 16).put("data".getBytes()).putInt(pcm.length).put(pcm);
        return b.array();
    }
    /** Application mise de côté : le micro est rendu, la page est prévenue. */
    void recDrop() { Rec r = rec; if (r != null && r.run) { r.keep = false; r.run = false; recEvent(r.id, "error", "text", "paused"); } }

    void speechBegin() {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) { requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_SPEECH); return; }
        if (sr == null) {
            sr = SpeechRecognizer.createSpeechRecognizer(this);
            sr.setRecognitionListener(new RecognitionListener() {
                public void onReadyForSpeech(Bundle b) { srFails = 0; speechEvent("start", null); }
                public void onBeginningOfSpeech() {}
                public void onRmsChanged(float v) {   // niveau du micro : l'écran d'appel le dessine (au plus 12 fois par seconde)
                    long now = android.os.SystemClock.uptimeMillis();
                    if (now - lastLevel >= 80) { lastLevel = now; speechEvent("level", String.valueOf(Math.round(v * 10) / 10f)); }
                }
                public void onBufferReceived(byte[] b) {}
                public void onEndOfSpeech() {}
                public void onError(int e) {
                    // silence ou rien compris : on relance tant que Monsieur n'a pas arrêté ; vraie erreur : on s'arrête proprement
                    if (srWant && (e == SpeechRecognizer.ERROR_NO_MATCH || e == SpeechRecognizer.ERROR_SPEECH_TIMEOUT)) { ui.postDelayed(() -> { if (srWant) listen(); }, 150); return; }
                    // écoute longue : réseau coupé ou service occupé, on recrée l'écoute un peu plus tard au lieu de s'arrêter
                    if (srWant && srLong && e != SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS && e < 10 && ++srFails <= 60) {
                        if (sr != null) { try { sr.destroy(); } catch (Exception x) { /* déjà */ } sr = null; }
                        ui.postDelayed(() -> { if (srWant && sr == null) speechBegin(); }, Math.min(5000, 400L * srFails));
                        return;
                    }
                    speechEvent("error", String.valueOf(e)); speechEnd(false);
                }
                public void onResults(Bundle b) {
                    ArrayList<String> r = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (r != null && !r.isEmpty()) speechEvent("final", r.get(0));
                    if (srWant) ui.postDelayed(() -> { if (srWant) listen(); }, 100);   // dictée continue
                }
                public void onPartialResults(Bundle b) {
                    ArrayList<String> r = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (r != null && !r.isEmpty()) speechEvent("partial", r.get(0));
                }
                public void onEvent(int t, Bundle b) {}
            });
        }
        srWant = true; listen();
    }
    void listen() {
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, srLang).putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2500L);
        try { sr.startListening(i); } catch (Exception e) { speechEvent("error", "start"); speechEnd(false); }
    }
    /** Le bip du service vocal passe par le son des médias : coupé le temps d'une écoute longue, sauf si de la musique joue. Rendu à la fin, et au démarrage si l'application a été tuée. */
    void hushBeep(boolean on) {
        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            boolean mine = sp.getBoolean("hushed", false);
            if (on && !mine && !am.isMusicActive() && !am.isStreamMute(AudioManager.STREAM_MUSIC)) { sp.edit().putBoolean("hushed", true).commit(); am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_MUTE, 0); }
            if (!on && mine) { am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_UNMUTE, 0); sp.edit().putBoolean("hushed", false).apply(); }
        } catch (Exception e) { /* son géré par le téléphone : on laisse */ }
    }
    void speechEnd(boolean asked) {
        srWant = false; if (srLong) { srLong = false; hushBeep(false); }
        if (sr != null) { try { sr.cancel(); sr.destroy(); } catch (Exception e) { /* ignore */ } sr = null; }
        speechEvent("end", asked ? "stop" : null);
    }
    /** Ouvre la page d'une notification (chemin relatif au serveur). */
    void openPath(String path) {
        if (path == null) return;
        String b0 = sp.getString("url", null); if (b0 == null) return;
        String u = b0.replaceAll("/+$", "") + (path.startsWith("/") ? path : "/" + path);
        if (web == null) openUrl(u); else { web.loadUrl(u); gate.setVisibility(View.GONE); web.setVisibility(View.VISIBLE); }
    }

    boolean okUrl(String url) { try { return tailnetHost(Uri.parse(url).getHost()); } catch (Exception e) { return false; } }
    String safeName(String n) { n = n == null ? "fichier" : n.replaceAll("[\\\\/:*?\"<>|]", "_"); return n.isEmpty() ? "fichier" : n; }
    void dl(String url, String name, String mime) {
        if (!okUrl(url)) { Toast.makeText(this, "Adresse refusée", Toast.LENGTH_SHORT).show(); return; }
        try {
            DownloadManager.Request r = new DownloadManager.Request(Uri.parse(url));
            String ck = CookieManager.getInstance().getCookie(url); if (ck != null) r.addRequestHeader("Cookie", ck);
            r.addRequestHeader("X-CBR", "1"); if (mime != null) r.setMimeType(mime);
            r.setTitle(safeName(name)); r.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            r.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "ClaudyBot/" + safeName(name));
            ((DownloadManager) getSystemService(DOWNLOAD_SERVICE)).enqueue(r);
            Toast.makeText(this, "Téléchargement : " + safeName(name), Toast.LENGTH_SHORT).show(); alog("info", "téléchargement " + safeName(name));
        } catch (Exception e) { alog("error", "téléchargement impossible : " + e); Toast.makeText(this, "Téléchargement impossible", Toast.LENGTH_SHORT).show(); }
    }
    void shareFileBg(String url, String name) {
        if (!okUrl(url)) return;
        if (Build.VERSION.SDK_INT < 29) { ui.post(() -> dl(url, name, null)); return; }
        try {
            HttpURLConnection c = (HttpURLConnection) new java.net.URL(url).openConnection();
            String ck = CookieManager.getInstance().getCookie(url); if (ck != null) c.setRequestProperty("Cookie", ck);
            c.setRequestProperty("X-CBR", "1"); c.setConnectTimeout(8000); c.setReadTimeout(60000);
            if (c.getResponseCode() != 200) throw new Exception("HTTP " + c.getResponseCode());
            String mime = c.getContentType(); if (mime != null) mime = mime.split(";")[0].trim(); if (mime == null || mime.isEmpty()) mime = "application/octet-stream";
            ContentValues v = new ContentValues(); v.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName(name)); v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/ClaudyBot");
            Uri u = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            try (InputStream in = c.getInputStream(); OutputStream out = getContentResolver().openOutputStream(u)) { byte[] b = new byte[65536]; int n; while ((n = in.read(b)) > 0) out.write(b, 0, n); }
            final String m = mime;
            ui.post(() -> { Intent i = new Intent(Intent.ACTION_SEND).setType(m).putExtra(Intent.EXTRA_STREAM, u).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                startActivity(Intent.createChooser(i, safeName(name))); });
        } catch (Exception e) { alog("error", "partage impossible : " + e); ui.post(() -> Toast.makeText(this, "Partage impossible", Toast.LENGTH_SHORT).show()); }
    }
    /** Le numéro vient du manifeste, seul endroit où il est écrit : l'APK 1.14.1 annonçait encore 1.14.0. */
    String appVersion() {
        try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; }
        catch (PackageManager.NameNotFoundException e) { return ""; }
    }

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b); ttsInit(); me = this;
        sp = getSharedPreferences("cb", MODE_PRIVATE); hushBeep(false);
        shell = new Shell(this);
        root = new FrameLayout(this); root.setBackgroundColor(c(R.color.bg)); setContentView(root);
        boolean night = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        if (!night) root.setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        gate = new LinearLayout(this); gate.setOrientation(LinearLayout.VERTICAL); gate.setBackgroundColor(c(R.color.bg));
        alog("info", "ClaudyBot " + appVersion() + " démarré");
        boolean setup = getIntent() != null && "fr.wantre.claudybot.SETUP".equals(getIntent().getAction());
        if (getIntent() != null && "fr.wantre.claudybot.OPEN".equals(getIntent().getAction()) && sp.getString("url", null) != null) {
            openPath(getIntent().getStringExtra("url"));   // ouverture depuis une notification
        } else start(setup);
        if (sp.getBoolean("watch", false)) { try { startForegroundService(new Intent(this, WatchService.class)); } catch (Exception e) { alog("error", "veille : " + e); } }
    }
    @Override protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        if ("fr.wantre.claudybot.SETUP".equals(i.getAction())) start(true);
        else if ("fr.wantre.claudybot.OPEN".equals(i.getAction())) openPath(i.getStringExtra("url"));
    }
    @Override protected void onDestroy() { super.onDestroy(); CallService.end(); if (me == this) me = null; pool.shutdownNow(); if (tts != null) tts.shutdown(); }

    // ------------------------------------------------------------------ Tailscale
    /** Interface VPN/tun portant une adresse 100.64.0.0/10 (CGNAT Tailscale). */
    static boolean hasTailnetAddress() {
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces()))
                if (ni.isUp()) for (InetAddress a : Collections.list(ni.getInetAddresses())) if (a instanceof Inet4Address && tailnetHost(a.getHostAddress())) return true;
        } catch (Exception e) { /* restreint */ }
        return false;
    }
    boolean vpnActive() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            for (Network n : cm.getAllNetworks()) { NetworkCapabilities nc = cm.getNetworkCapabilities(n); if (nc != null && nc.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) return true; }
        } catch (Exception e) { /* ignore */ }
        return false;
    }
    void openTailscale() {
        Intent i = getPackageManager().getLaunchIntentForPackage("com.tailscale.ipn");
        if (i == null) i = new Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=com.tailscale.ipn"));
        try { startActivity(i); } catch (Exception e) { alog("error", "ouverture Tailscale : " + e); }
    }

    // ------------------------------------------------------------------ adresses
    static boolean tailnetHost(String h) {
        if (h == null) return false; h = h.toLowerCase();
        if (h.endsWith(".ts.net")) return true;
        String[] p = h.split("\\.");
        if (p.length == 4) try { int a = Integer.parseInt(p[0]), b = Integer.parseInt(p[1]); return a == 100 && b >= 64 && b <= 127; } catch (Exception e) { return false; }
        return false;
    }
    static String normalize(String s) {
        s = s == null ? "" : s.trim();
        if (s.isEmpty()) return null;
        if (!s.contains("://")) s = (s.matches("^[0-9.]+(:[0-9]+)?(/.*)?$") || s.contains(":")) ? "http://" + s : "https://" + s;
        Uri u = Uri.parse(s);
        if (u.getHost() == null || !tailnetHost(u.getHost())) return null;
        if (!"https".equals(u.getScheme()) && !"http".equals(u.getScheme())) return null;
        return s.endsWith("/") ? s : s + "/";
    }
    List<String> candidates() {
        LinkedHashSet<String> out = new LinkedHashSet<>();
        String saved = sp.getString("url", null); if (saved != null) out.add(saved);
        try {   // adresses du serveur déjà joint (cache /api/devices)
            JSONArray a = new JSONArray(sp.getString("known", "[]")); for (int i = 0; i < a.length(); i++) out.add(a.getString(i));
        } catch (Exception e) { /* ignore */ }
        try (InputStream in = getResources().openRawResource(R.raw.defaults)) {
            ByteArrayOutputStream bo = new ByteArrayOutputStream(); byte[] buf = new byte[1024]; int n; while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
            JSONObject d = new JSONObject(bo.toString("UTF-8"));
            JSONArray s = d.optJSONArray("servers"); if (s != null) for (int i = 0; i < s.length(); i++) out.add(s.getString(i));
            JSONArray nm = d.optJSONArray("names"); if (nm != null) for (int i = 0; i < nm.length(); i++) out.add(nm.getString(i));
        } catch (Exception e) { alog("warn", "defaults.json illisible : " + e); }
        return new ArrayList<>(out);
    }

    // ------------------------------------------------------------------ DNS MagicDNS direct (UDP 100.100.100.100:53)
    static String dnsA(String name) {
        try (DatagramSocket so = new DatagramSocket()) {
            so.setSoTimeout(1500);
            ByteArrayOutputStream q = new ByteArrayOutputStream();
            q.write(new byte[]{0x42, 0x42, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0});
            for (String l : name.split("\\.")) { q.write(l.length()); q.write(l.getBytes("US-ASCII")); }
            q.write(new byte[]{0, 0, 1, 0, 1});
            byte[] qb = q.toByteArray();
            so.send(new DatagramPacket(qb, qb.length, InetAddress.getByName("100.100.100.100"), 53));
            byte[] r = new byte[512]; DatagramPacket p = new DatagramPacket(r, r.length); so.receive(p);
            int an = ((r[6] & 255) << 8) | (r[7] & 255); int i = qb.length;
            for (int k = 0; k < an && i + 12 <= p.getLength(); k++) {
                while (i < p.getLength() && (r[i] & 0xC0) != 0xC0 && r[i] != 0) i += (r[i] & 255) + 1;
                i += ((r[i] & 0xC0) == 0xC0) ? 2 : 1;
                int type = ((r[i] & 255) << 8) | (r[i + 1] & 255); int len = ((r[i + 8] & 255) << 8) | (r[i + 9] & 255); i += 10;
                if (type == 1 && len == 4) return (r[i] & 255) + "." + (r[i + 1] & 255) + "." + (r[i + 2] & 255) + "." + (r[i + 3] & 255);
                i += len;
            }
        } catch (Exception e) { /* pas de réponse */ }
        return null;
    }
    /** Pour un nom MagicDNS en http : version IP (le DNS Android peut ne pas résoudre). */
    String viaDns(String url) {
        Uri u = Uri.parse(url); String h = u.getHost();
        if (h == null || !h.endsWith(".ts.net") || !"http".equals(u.getScheme())) return null;
        String ip = dnsA(h); if (ip == null) return null;
        return "http://" + ip + (u.getPort() > 0 ? ":" + u.getPort() : "") + "/";
    }

    // ------------------------------------------------------------------ sondes
    static String get(String url, int ms, boolean devices) throws Exception {
        HttpURLConnection cn = (HttpURLConnection) new URL(url).openConnection();
        cn.setConnectTimeout(ms); cn.setReadTimeout(ms); cn.setRequestProperty("X-CBR", "1");
        try {
            int code = cn.getResponseCode(); if (code != 200) throw new Exception("HTTP " + code);
            try (InputStream in = cn.getInputStream()) { ByteArrayOutputStream bo = new ByteArrayOutputStream(); byte[] b = new byte[2048]; int n; while ((n = in.read(b)) > 0 && bo.size() < 200000) bo.write(b, 0, n); return bo.toString("UTF-8"); }
        } finally { cn.disconnect(); }
    }
    /** Sonde une adresse : renvoie {url,pc,v} ou lève l'erreur lisible. */
    JSONObject probe(String url) throws Exception {
        String target = url;
        try { JSONObject o = new JSONObject(get(target + "api/hello", 3000, false)); String app = o.optString("app"); if (!"claudybot-remote".equals(app) && !"claudebot-remote".equals(app)) throw new Exception("pas un serveur ClaudyBot"); o.put("url", url); return o; }
        catch (UnknownHostException e) {
            String alt = viaDns(url); if (alt == null) throw new Exception("nom non résolu (MagicDNS désactivé ?)");
            JSONObject o = new JSONObject(get(alt + "api/hello", 3000, false)); o.put("url", alt); return o;
        } catch (SocketTimeoutException e) { throw new Exception("délai dépassé"); }
        catch (ConnectException e) { throw new Exception("refusé / injoignable"); }
        catch (org.json.JSONException e) { throw new Exception("réponse inattendue"); }
    }

    // ------------------------------------------------------------------ démarrage / recherche
    void start(boolean forceGate) {
        base = sp.getString("url", null);
        if (!hasTailnetAddress() && !vpnActive()) {
            alog("warn", "Tailscale inactif (aucune interface 100.64/10 ni VPN)");
            if (!forceGate && shell.has(base)) { offline(base, "Tailscale est coupé : voici ce que le téléphone a gardé."); return; }
            showOff(); return;
        }
        if (base != null && !forceGate) { openUrl(base); scan(false); return; }
        scan(true);
    }
    void scan(boolean interactive) {
        final int id = ++scanId; scanning = true; synchronized (attempts) { attempts.clear(); } found.clear();
        if (interactive) renderGate("Recherche de vos serveurs…", true);
        final List<String> cands = candidates();
        alog("info", "recherche : " + cands.size() + " adresses");
        final String saved = sp.getString("url", null);
        final List<Future<JSONObject>> fs = new ArrayList<>();
        for (final String u : cands) fs.add(pool.submit(() -> {
            try { JSONObject o = probe(u); synchronized (attempts) { attempts.add(new String[]{u, "ok · " + o.optString("pc") + " v" + o.optString("v")}); } alog("info", "OK " + u); return o; }
            catch (Exception e) { synchronized (attempts) { attempts.add(new String[]{u, "✗ " + e.getMessage()}); } alog("warn", "échec " + u + " : " + e.getMessage()); return null; }
        }));
        pool.submit(() -> {
            List<JSONObject> ok = new ArrayList<>();
            for (Future<JSONObject> f : fs) { try { JSONObject o = f.get(); if (o != null) ok.add(o); } catch (Exception e) { /* annulé */ } }
            if (id != scanId) return;
            // un seul serveur par PC (la première adresse qui répond, dans l'ordre de priorité)
            LinkedHashMap<String, JSONObject> byPc = new LinkedHashMap<>(); for (JSONObject o : ok) if (!byPc.containsKey(o.optString("pc"))) byPc.put(o.optString("pc"), o);
            List<JSONObject> list = new ArrayList<>(byPc.values());
            if (!list.isEmpty()) { try { mergeDevices(list.get(0).optString("url"), list); } catch (Exception e) { alog("warn", "devices : " + e.getMessage()); } }
            ui.post(() -> onScanDone(id, list, interactive, saved));
        });
    }
    /** Interroge /api/devices du serveur joint : ajoute les autres PC ClaudyBot du tailnet et mémorise leurs adresses. */
    void mergeDevices(String url, List<JSONObject> list) throws Exception {
        JSONObject d = new JSONObject(get(url + "api/devices", 6000, true));
        JSONArray ds = d.optJSONArray("devices"); if (ds == null) return;
        JSONArray known = new JSONArray(sp.getString("known", "[]")); Set<String> have = new HashSet<>(); for (int i = 0; i < known.length(); i++) have.add(known.getString(i));
        Set<String> pcs = new HashSet<>(); for (JSONObject o : list) pcs.add(o.optString("pc"));
        for (int i = 0; i < ds.length(); i++) {
            JSONObject dv = ds.getJSONObject(i), sv = dv.optJSONObject("server"); if (sv == null) continue;
            String su = "http://" + dv.optString("ip4") + ":" + sv.optInt("port") + "/";
            if (!tailnetHost(dv.optString("ip4"))) continue;
            have.add(su);
            if (pcs.add(sv.optString("pc"))) { JSONObject o = new JSONObject(); o.put("url", su); o.put("pc", sv.optString("pc")); o.put("v", sv.optString("version")); list.add(o); }
        }
        JSONArray n = new JSONArray(); for (String s : have) if (n.length() < 20) n.put(s); sp.edit().putString("known", n.toString()).apply();
    }
    void onScanDone(int id, List<JSONObject> list, boolean interactive, String saved) {
        if (id != scanId) return; scanning = false;
        found.clear(); found.addAll(list);
        if (list.isEmpty()) {
            alog("error", "aucun serveur ne répond");
            if (interactive && shell.has(saved)) { offline(saved, "Le PC ne répond pas : voici ce que le téléphone a gardé."); return; }
            if (interactive || web == null || web.getVisibility() != View.VISIBLE)
                renderGate("Aucun serveur ne répond. Vérifiez que Tailscale est connecté et que ClaudyBot Remote tourne sur le PC.", false);
            return;
        }
        if (!interactive) return;   // la page est déjà ouverte : la recherche ne sert qu'à mettre le cache à jour
        JSONObject pick = null;
        if (saved != null) for (JSONObject o : list) if (saved.equals(o.optString("url"))) pick = o;
        if (pick == null && list.size() == 1) pick = list.get(0);
        if (pick == null && saved == null) { renderGate(list.size() + " serveurs trouvés. Choisissez celui à utiliser.", false); return; }
        if (pick == null) pick = list.get(0);
        choose(pick.optString("url"));
    }
    void choose(String url) { alog("info", "serveur choisi : " + url); sp.edit().putString("url", url).apply(); openUrl(url); }

    // ------------------------------------------------------------------ écrans natifs
    TextView text(String t, int sp_, int color, int face) {
        TextView v = new TextView(this); v.setText(t); v.setTextSize(sp_); v.setTextColor(color); if (face >= 0) v.setTypeface(Typeface.defaultFromStyle(face)); return v;
    }
    GradientDrawable box(int fill, int radius, boolean stroke) {
        GradientDrawable d = new GradientDrawable(); d.setColor(fill); d.setCornerRadius(dp(radius)); if (stroke) d.setStroke(dp(1), Color.parseColor("#33000000")); return d;
    }
    Button button(String label, boolean primary, View.OnClickListener l) {
        Button b = new Button(this); b.setText(label); b.setAllCaps(false); b.setTextSize(16); b.setTextColor(primary ? c(R.color.bg) : c(R.color.ink));
        b.setStateListAnimator(null); b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setBackground(box(primary ? c(R.color.ink) : c(R.color.card), 26, !primary)); b.setOnClickListener(l);   // pilule d'encre, comme l'app
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, dp(52)); lp.topMargin = dp(10); b.setLayoutParams(lp); return b;
    }
    LinearLayout page(String title, String sub) {
        gate.removeAllViews();
        ScrollView sv = new ScrollView(this); sv.setFillViewport(true);
        LinearLayout col = new LinearLayout(this); col.setOrientation(LinearLayout.VERTICAL); col.setPadding(dp(24), dp(64), dp(24), dp(28));
        TextView t = text("ClaudyBot", 34, c(R.color.ink), -1); t.setTypeface(Typeface.SERIF); col.addView(t);
        TextView s = text(sub, 14, c(R.color.ink2), -1); s.setPadding(0, dp(6), 0, dp(18)); col.addView(s);
        sv.addView(col); gate.addView(sv, new LinearLayout.LayoutParams(-1, -1));
        if (web != null) web.setVisibility(View.GONE);
        if (gate.getParent() == null) root.addView(gate, new FrameLayout.LayoutParams(-1, -1));
        gate.setVisibility(View.VISIBLE);
        return col;
    }
    void showOff() {
        LinearLayout col = page("ClaudyBot", "Votre serveur n'est joignable que par Tailscale.");
        col.addView(text("Activez Tailscale", 22, c(R.color.ink), Typeface.BOLD));
        TextView p = text("Tailscale n'est pas connecté sur ce téléphone. Ouvrez l'application, activez le bouton, puis revenez ici : la recherche se relance toute seule.", 14, c(R.color.ink2), -1); p.setPadding(0, dp(8), 0, dp(12)); col.addView(p);
        col.addView(button("Ouvrir Tailscale", true, v -> openTailscale()));
        col.addView(button("Réessayer", false, v -> start(false)));
        TextView k = text("Continuer quand même", 13, c(R.color.ink2), -1); k.setPadding(0, dp(18), 0, dp(8)); k.setGravity(Gravity.CENTER);
        k.setOnClickListener(v -> { if (sp.getString("url", null) != null) openUrl(sp.getString("url", null)); scan(true); }); col.addView(k, new LinearLayout.LayoutParams(-1, -2));
    }
    void renderGate(String status, boolean busy) {
        LinearLayout col = page("ClaudyBot", "Recherche automatique sur votre réseau Tailscale");
        TextView st = text(status, 15, busy || !found.isEmpty() ? c(R.color.ink) : Color.parseColor("#b5432a"), -1); st.setPadding(0, 0, 0, dp(12)); col.addView(st);
        if (busy) { ProgressBar pb = new ProgressBar(this); col.addView(pb, new LinearLayout.LayoutParams(dp(32), dp(32))); }
        for (final JSONObject o : found) {
            LinearLayout card = new LinearLayout(this); card.setOrientation(LinearLayout.VERTICAL); card.setPadding(dp(16), dp(14), dp(16), dp(14)); card.setBackground(box(c(R.color.card), 16, true));
            card.addView(text(o.optString("pc"), 17, c(R.color.ink), Typeface.BOLD));
            TextView a = text(o.optString("url") + " · v" + o.optString("v"), 12, c(R.color.ink2), -1); a.setTypeface(Typeface.MONOSPACE); card.addView(a);
            card.setOnClickListener(v -> choose(o.optString("url")));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2); lp.topMargin = dp(10); col.addView(card, lp);
        }
        if (!busy) {
            col.addView(button("Tester", true, v -> scan(true)));
            synchronized (attempts) {
                if (!attempts.isEmpty()) {
                    TextView h = text("Adresses essayées", 12, c(R.color.ink2), Typeface.BOLD); h.setPadding(0, dp(20), 0, dp(4)); col.addView(h);
                    for (String[] a : attempts) { TextView l = text(a[0] + "\n   " + a[1], 12, a[1].startsWith("ok") ? Color.parseColor("#4f6b3a") : c(R.color.ink2), -1); l.setTypeface(Typeface.MONOSPACE); l.setPadding(0, dp(3), 0, dp(3)); col.addView(l); }
                }
            }
            final LinearLayout adv = new LinearLayout(this); adv.setOrientation(LinearLayout.VERTICAL); adv.setVisibility(View.GONE);
            final EditText field = new EditText(this); field.setSingleLine(true); field.setHint("100.x.y.z:8791 ou nom.ts.net"); field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
            field.setTypeface(Typeface.MONOSPACE); field.setTextSize(14); field.setTextColor(c(R.color.ink)); field.setPadding(dp(14), dp(14), dp(14), dp(14)); field.setBackground(box(c(R.color.card), 14, true));
            final TextView err = text("", 13, Color.parseColor("#b5432a"), -1);
            adv.addView(field, new LinearLayout.LayoutParams(-1, -2)); adv.addView(err);
            adv.addView(button("Ouvrir cette adresse", false, v -> {
                String u = normalize(field.getText().toString());
                if (u == null) { err.setText("Adresse refusée : seuls les hôtes Tailscale (*.ts.net ou 100.x.y.z) sont acceptés."); return; }
                choose(u);
            }));
            TextView tg = text("Avancé : saisir une adresse", 13, c(R.color.ink2), -1); tg.setPadding(0, dp(22), 0, dp(8)); tg.setOnClickListener(v -> adv.setVisibility(adv.getVisibility() == View.VISIBLE ? View.GONE : View.VISIBLE));
            col.addView(tg); col.addView(adv);
            TextView lg = text("Copier le journal de l'application", 13, c(R.color.ink2), -1); lg.setPadding(0, dp(14), 0, dp(8));
            lg.setOnClickListener(v -> { new Bridge().copy(sp.getString("log", "[]")); }); col.addView(lg);
            TextView ver = text("ClaudyBot " + appVersion(), 11, c(R.color.ink2), -1); ver.setPadding(0, dp(16), 0, 0); col.addView(ver);
        }
    }
    /** Erreur de la page principale : dit quelle adresse a échoué, relance la recherche (repli automatique). */
    void failed(String why) {
        String u = base == null ? "?" : base;
        alog("error", "page " + u + " : " + why);
        long now = System.currentTimeMillis(); boolean again = u.equals(lastFailUrl) && now - lastFailAt < 15000; lastFailUrl = u; lastFailAt = now;
        synchronized (attempts) { attempts.clear(); attempts.add(new String[]{u, "✗ " + why}); }
        if (again) { scanId++; scanning = false; renderGate("Le serveur répond mais la page ne s'ouvre pas : " + why + ". Adresse : " + u, false); return; }   // pas de boucle
        renderGate("Impossible d'ouvrir " + u + " (" + why + "). Recherche d'une autre adresse…", true);
        scan(true);
    }

    // ------------------------------------------------------------------ WebView
    void offline(String url, String why) {
        openUrl(url);
        android.widget.Toast.makeText(this, why, android.widget.Toast.LENGTH_LONG).show();
    }
    void openUrl(String url) {
        base = url; gate.setVisibility(View.GONE);
        if (web == null) initWeb();
        web.setVisibility(View.VISIBLE); web.loadUrl(url);
    }
    void initWeb() {
        web = new PasteWeb(this); web.setBackgroundColor(c(R.color.bg));
        root.addView(web, 0, new FrameLayout.LayoutParams(-1, -1));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true); s.setDomStorageEnabled(true); s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false); s.setAllowContentAccess(false); s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setUserAgentString(s.getUserAgentString() + " ClaudyBotApp/" + appVersion());
        web.addJavascriptInterface(new Bridge(), "CBNative");
        CookieManager cm = CookieManager.getInstance(); cm.setAcceptCookie(true); cm.setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (tailnetHost(u.getHost())) return false;   // reste dans l'app : tout hôte du tailnet
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception e) { /* aucune appli */ }
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) { return shell.intercept(base, r); }
            @Override public void onPageStarted(WebView v, String url, android.graphics.Bitmap icon) { CallService.end(); }   // page rechargée : plus d'appel
            @Override public void onPageFinished(WebView v, String url) { checkUpdate(); }
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) { if (r.isForMainFrame()) failed(String.valueOf(e.getDescription())); }
            @Override public void onReceivedHttpError(WebView v, WebResourceRequest r, WebResourceResponse e) {
                if (r.isForMainFrame() && e.getStatusCode() >= 400) failed(e.getStatusCode() == 403 ? "accès refusé : ce téléphone n'est pas reconnu (compte Tailscale ?)" : "le serveur répond " + e.getStatusCode());
            }
            @Override public void onReceivedSslError(WebView v, SslErrorHandler h, android.net.http.SslError e) { h.cancel(); failed("certificat HTTPS invalide"); }
        });
        web.setDownloadListener((url, ua, cd, mime, len) -> dl(url, URLUtil.guessFileName(url, cd, mime), mime));
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView w, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (chooser != null) chooser.onReceiveValue(null); chooser = cb; cameraUri = null;
                try {
                    boolean many = p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
                    String[] acc = p.getAcceptTypes();
                    boolean images = acc != null && acc.length > 0;
                    if (images) for (String a : acc) images &= a.startsWith("image/");
                    Intent go;
                    if (p.isCaptureEnabled() && Build.VERSION.SDK_INT >= 29) {   // appareil photo : la photo va dans Images/ClaudyBot (aucune permission requise)
                        ContentValues v = new ContentValues(); v.put(MediaStore.MediaColumns.DISPLAY_NAME, "claudybot-" + System.currentTimeMillis() + ".jpg");
                        v.put(MediaStore.MediaColumns.MIME_TYPE, "image/jpeg"); v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/ClaudyBot");
                        cameraUri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v);
                        go = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, cameraUri).addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                    } else if (images && Build.VERSION.SDK_INT >= 33) {   // galerie d'Android, directement
                        go = new Intent(MediaStore.ACTION_PICK_IMAGES).setType("image/*");
                        if (many) go.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, Math.min(10, MediaStore.getPickImagesMaxLimit()));
                    } else {
                        go = p.createIntent();
                        if (images) go.setType("image/*");
                        else if (go.getType() == null || go.getType().indexOf('/') < 0) go.setType("*/*");
                        if (many) go.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    }
                    startActivityForResult(go, REQ_FILE);
                } catch (Exception e) { dropPhoto(); chooser = null; return false; }
                return true;
            }
            @Override public void onPermissionRequest(PermissionRequest r) {
                runOnUiThread(() -> {
                    String h = r.getOrigin().getHost(); boolean mic = false;
                    for (String x : r.getResources()) if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(x)) mic = true;
                    if (!mic || !tailnetHost(h)) { r.deny(); return; }
                    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) r.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                    else { pendingPerm = r; requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC); }
                });
            }
        });
    }
    @Override public void onRequestPermissionsResult(int code, String[] p, int[] g) {
        if (code == REQ_LOC) {
            String id = pendingLoc; pendingLoc = null; boolean ok = false;
            for (int r : g) ok |= r == PackageManager.PERMISSION_GRANTED;
            if (ok) locate(id); else locEvent(id, null, "Accès à la position refusé. Autorisez-le dans les réglages d'Android pour ClaudyBot.");
            return;
        }
        if (code == REQ_ASK) {   // refusé pour de bon : Android ne redemandera plus, on ouvre la fiche de l'application
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED && !shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO))
                try { startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()))); } catch (Exception e) { /* ignore */ }
            return;
        }
        if (code == REQ_REC) {
            String id = recWanted; recWanted = null;
            if (id == null) return;
            if (g.length > 0 && g[0] == PackageManager.PERMISSION_GRANTED) recBegin(id); else recEvent(id, "error", "text", "not-allowed");
            return;
        }
        if (code == REQ_SPEECH) { if (g.length > 0 && g[0] == PackageManager.PERMISSION_GRANTED) speechBegin(); else { speechEvent("error", "not-allowed"); speechEnd(false); } return; }
        if (code == REQ_MIC && pendingPerm != null) {
            if (g.length > 0 && g[0] == PackageManager.PERMISSION_GRANTED) pendingPerm.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE}); else pendingPerm.deny();
            pendingPerm = null;
        }
    }
    @Override protected void onActivityResult(int code, int res, Intent d) {
        if (code == REQ_FILE && chooser != null) {
            Uri[] r = null;
            if (res == RESULT_OK) r = cameraUri != null && hasBytes(cameraUri) ? new Uri[]{cameraUri} : picked(d);
            if (r == null || !photoAmong(r)) dropPhoto();
            chooser.onReceiveValue(r); chooser = null; cameraUri = null;
        }
    }
    /** Tout ce qui a été choisi. FileChooserParams.parseResult ne lisait que getData() : à plusieurs, rien ne passait. */
    static Uri[] picked(Intent d) {
        if (d == null) return null;
        java.util.ArrayList<Uri> out = new java.util.ArrayList<>();
        ClipData c = d.getClipData();
        if (c != null) for (int i = 0; i < c.getItemCount(); i++) keep(out, c.getItemAt(i).getUri());
        if (out.isEmpty()) keep(out, d.getData());
        return out.isEmpty() ? null : out.toArray(new Uri[0]);
    }
    private static void keep(java.util.ArrayList<Uri> out, Uri u) {
        if (u != null && "content".equals(u.getScheme()) && !out.contains(u)) out.add(u);   // jamais un chemin direct vers un fichier
    }
    private boolean hasBytes(Uri u) {
        try (java.io.InputStream in = getContentResolver().openInputStream(u)) { return in != null && in.read() >= 0; }
        catch (Exception e) { return false; }
    }
    private boolean photoAmong(Uri[] r) { for (Uri u : r) if (u.equals(cameraUri)) return true; return false; }
    /** Retire la photo préparée mais jamais prise (elle serait vide). */
    private void dropPhoto() {
        if (cameraUri != null) try { getContentResolver().delete(cameraUri, null, null); } catch (Exception e) { /* ignore */ }
        cameraUri = null;
    }
    @Override public void onBackPressed() {
        if (web != null && web.getVisibility() == View.VISIBLE && web.canGoBack()) web.goBack(); else moveTaskToBack(true);
    }
    @Override protected void onPause() {
        super.onPause(); WatchService.appVisible = false; CookieManager.getInstance().flush();
        if (CallService.active()) { CallService.visibility(); return; }   // en appel : micro et page continuent
        if (srWant) speechEnd(false);
        recDrop(); if (web != null) web.onPause();
    }
    @Override protected void onResume() {
        super.onResume(); WatchService.appVisible = true; CallService.visibility(); Installer.resume(this); if (web != null) { web.onResume(); if (!CallService.active()) checkUpdate(); }
        if (pendingStart != null && web != null) web.evaluateJavascript("window.__cbHost&&window.__cbHost({t:'start'})", null);   // sinon la page la reprend en démarrant
        // retour de l'appli Tailscale : relance la recherche si l'écran « Activez Tailscale » est affiché
        if (gate.getVisibility() == View.VISIBLE && !scanning && (hasTailnetAddress() || vpnActive()) && found.isEmpty() && sp.getString("url", null) == null) start(false);
    }
}
