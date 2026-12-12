package fr.wantre.claudybot;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.webkit.CookieManager;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/**
 * 2.31 : l'application se met à jour depuis elle-même. Le PC sert l'APK déjà vérifié (/api/update/apk) ; ici on le télécharge avec la
 * session du WebView, on contrôle son empreinte SHA-256 (annoncée par le PC), son identifiant et son numéro, puis on l'installe par
 * PackageInstaller. Android demande une confirmation la première fois (l'APK vient d'ailleurs) et, ensuite, peut installer sans question.
 */
final class Installer {
    static final String DONE = "fr.wantre.claudybot.INSTALL_DONE";
    static final long MAX = 80L * 1024 * 1024;

    /** Compte rendu à l'écran : state = download | verify | permission | ask | working | ok | error. */
    interface Report { void on(String state, String text); }

    /** Rempli par l'écran ouvert ; le récepteur d'installation s'en sert aussi. */
    static volatile Report listener;
    private static volatile boolean busy;

    static void report(String state, String text) { Report r = listener; if (r != null) r.on(state, text); }

    static File file(Context c) { return new File(new File(c.getCacheDir(), "update"), "ClaudyBot.apk"); }

    /** Télécharge, vérifie, installe. À appeler hors du fil d'affichage. */
    static void run(Context c, String url, String sha, String want) {
        if (busy) { report("working", "Une mise à jour est déjà en cours."); return; }
        busy = true;
        try {
            if (sha == null || !sha.matches("[0-9a-fA-F]{64}")) throw new Exception("empreinte de l'application absente : mise à jour refusée");
            File f = file(c);
            f.getParentFile().mkdirs();
            download(url, f, sha.toLowerCase(), c);
            c.getSharedPreferences("cb", Context.MODE_PRIVATE).edit().putString("install_want", want == null ? "" : want).apply();
            install(c, f);
        } catch (Exception e) {
            report("error", e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
        } finally {
            busy = false;
        }
    }

    private static void download(String url, File dest, String sha, Context c) throws Exception {
        report("download", "Téléchargement…");
        HttpURLConnection cn = (HttpURLConnection) new URL(url).openConnection();
        String ck = CookieManager.getInstance().getCookie(url);
        if (ck != null) cn.setRequestProperty("Cookie", ck);
        cn.setRequestProperty("X-CBR", "1");
        cn.setConnectTimeout(8000);
        cn.setReadTimeout(60000);
        try {
            if (cn.getResponseCode() != 200) throw new Exception("le PC répond " + cn.getResponseCode());
            long total = cn.getContentLengthLong(), got = 0, lastTick = 0;
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            File part = new File(dest.getPath() + ".part");
            try (InputStream in = cn.getInputStream(); OutputStream out = new FileOutputStream(part)) {
                byte[] b = new byte[65536];
                int n;
                while ((n = in.read(b)) > 0) {
                    got += n;
                    if (got > MAX) throw new Exception("fichier trop gros");
                    md.update(b, 0, n);
                    out.write(b, 0, n);
                    if (total > 0 && System.currentTimeMillis() - lastTick > 400) { lastTick = System.currentTimeMillis(); report("download", "Téléchargement… " + (got * 100 / total) + " %"); }
                }
            }
            report("verify", "Vérification…");
            StringBuilder hex = new StringBuilder();
            for (byte x : md.digest()) hex.append(String.format("%02x", x));
            if (!hex.toString().equals(sha)) { part.delete(); throw new Exception("empreinte différente de celle annoncée : fichier refusé"); }
            dest.delete();
            if (!part.renameTo(dest)) throw new Exception("fichier non rangé");
        } finally {
            cn.disconnect();
        }
    }

    /** Contrôle l'APK téléchargé puis demande l'installation. Reprend ici quand l'autorisation « sources inconnues » vient d'être donnée. */
    static void install(Context c, File f) throws Exception {
        PackageInfo info = c.getPackageManager().getPackageArchiveInfo(f.getPath(), 0);
        if (info == null) throw new Exception("fichier illisible");
        if (!c.getPackageName().equals(info.packageName)) throw new Exception("ce n'est pas l'application ClaudyBot");
        PackageInfo me = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
        if (info.getLongVersionCode() <= me.getLongVersionCode()) { f.delete(); report("ok", "ClaudyBot est déjà à jour (" + me.versionName + ")."); return; }
        SharedPreferences sp = c.getSharedPreferences("cb", Context.MODE_PRIVATE);
        if (!c.getPackageManager().canRequestPackageInstalls()) {
            sp.edit().putBoolean("install_wait", true).apply();
            report("permission", "Autorisez ClaudyBot à installer sa mise à jour, puis revenez.");
            c.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + c.getPackageName())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            return;
        }
        sp.edit().remove("install_wait").putBoolean("install_notify", true).apply();
        PackageInstaller pi = c.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams p = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        p.setAppPackageName(c.getPackageName());
        if (Build.VERSION.SDK_INT >= 31) p.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        int id = pi.createSession(p);
        try (PackageInstaller.Session s = pi.openSession(id)) {
            try (InputStream in = new FileInputStream(f); OutputStream out = s.openWrite("ClaudyBot.apk", 0, f.length())) {
                byte[] b = new byte[65536];
                int n;
                while ((n = in.read(b)) > 0) out.write(b, 0, n);
                s.fsync(out);
            }
            Intent i = new Intent(c, InstallReceiver.class).setAction(DONE).setPackage(c.getPackageName());
            PendingIntent pend = PendingIntent.getBroadcast(c, id, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);
            report("working", "Installation…");
            s.commit(pend.getIntentSender());
        }
    }

    /** Retour d'« Installer des applications inconnues » : reprendre l'installation commencée. */
    static void resume(final Context c) {
        SharedPreferences sp = c.getSharedPreferences("cb", Context.MODE_PRIVATE);
        if (!sp.getBoolean("install_wait", false) || busy) return;
        final File f = file(c);
        if (!f.isFile()) { sp.edit().remove("install_wait").apply(); return; }
        if (!c.getPackageManager().canRequestPackageInstalls()) return;
        new Thread(() -> {
            busy = true;
            try { install(c, f); } catch (Exception e) { report("error", e.getMessage() == null ? "installation impossible" : e.getMessage()); } finally { busy = false; }
        }).start();
    }
}
