package fr.wantre.claudybot;

import android.content.Context;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;

/**
 * Copie de l'application (pages, scripts, polices) gardée sur le téléphone : elle s'ouvre tout de suite, même si le PC est
 * éteint ou Tailscale coupé. Elle n'est servie que si le PC annonce la même version, ou ne répond pas.
 * Les données (/api/…) ne passent jamais par ici.
 */
final class Shell {
    private final File root;
    private volatile boolean serve, copying;
    private volatile String csp = "";

    private final Context ctx;

    Shell(Context c) { ctx = c.getApplicationContext(); root = new File(c.getFilesDir(), "shell"); }

    private File dir(String base) { return new File(root, base.replaceAll("[^a-zA-Z0-9]", "_")); }

    boolean has(String base) { return base != null && (new File(dir(base), "shell.json").isFile() || seed(base)); }

    /**
     * 2.31 : l'APK contient l'application (assets/shell.zip, même version que l'APK). Quand le téléphone n'a encore rien gardé pour ce PC,
     * on part de cette copie : l'application s'ouvre sans PC, puis se met à jour toute seule si le PC annonce une autre version.
     */
    private synchronized boolean seed(String base) {
        File dest = dir(base), tmp = new File(root, "seed-tmp");
        if (new File(dest, "shell.json").isFile()) return true;
        delete(tmp);
        try (InputStream raw = ctx.getAssets().open("shell.zip"); java.util.zip.ZipInputStream z = new java.util.zip.ZipInputStream(raw)) {
            File top = tmp.getCanonicalFile();
            java.util.zip.ZipEntry e;
            long total = 0;
            while ((e = z.getNextEntry()) != null) {
                if (e.isDirectory()) continue;
                File f = new File(top, e.getName()).getCanonicalFile();
                if (!f.getPath().startsWith(top.getPath() + File.separator)) throw new Exception("chemin refusé");
                f.getParentFile().mkdirs();
                try (OutputStream out = new FileOutputStream(f)) {
                    byte[] b = new byte[16384];
                    int n;
                    while ((n = z.read(b)) > 0) { total += n; if (total > 40000000) throw new Exception("copie trop grosse"); out.write(b, 0, n); }
                }
            }
            if (!new File(tmp, "shell.json").isFile() || !new File(tmp, "files/index.html").isFile()) throw new Exception("copie incomplète");
            root.mkdirs();
            delete(dest);
            return tmp.renameTo(dest);
        } catch (Exception e) {
            delete(tmp);
            return false;
        }
    }

    private JSONObject manifest(String base) {
        try (InputStream in = new FileInputStream(new File(dir(base), "shell.json"))) {
            return new JSONObject(new String(bytes(in, 400000), "UTF-8"));
        } catch (Exception e) { return null; }
    }

    private static byte[] bytes(InputStream in, int max) throws Exception {
        java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
        byte[] b = new byte[8192];
        int n;
        while ((n = in.read(b)) > 0) {
            bo.write(b, 0, n);
            if (bo.size() > max) throw new Exception("fichier trop gros");
        }
        return bo.toByteArray();
    }

    /** Au chargement d'une page : le PC a-t-il la même version que la copie ? (appelé hors du fil d'affichage) */
    private void decide(String base) {
        if (!new File(dir(base), "shell.json").isFile()) seed(base);
        JSONObject m = manifest(base);
        String mine = m == null ? "" : m.optString("v");
        csp = m == null ? "" : m.optString("csp");
        try {
            String now = new JSONObject(MainActivity.get(base + "api/hello", 1500, false)).optString("v");
            serve = m != null && now.equals(mine);
            if (!serve) refresh(base);
        } catch (Exception e) {
            serve = m != null;
        }
    }

    private static String mime(String path) {
        if (path.endsWith(".js") || path.endsWith(".mjs")) return "text/javascript";
        if (path.endsWith(".css")) return "text/css";
        if (path.endsWith(".html")) return "text/html";
        if (path.endsWith(".svg")) return "image/svg+xml";
        if (path.endsWith(".png")) return "image/png";
        if (path.endsWith(".woff2")) return "font/woff2";
        if (path.endsWith(".webmanifest")) return "application/manifest+json";
        return "application/json";
    }

    WebResourceResponse intercept(String base, WebResourceRequest r) {
        if (base == null || !"GET".equals(r.getMethod())) return null;
        Uri u = r.getUrl(), b = Uri.parse(base);
        if (u.getHost() == null || !u.getHost().equals(b.getHost()) || u.getPort() != b.getPort()) return null;
        String path = u.getPath();
        if (path == null || path.isEmpty() || path.equals("/")) path = "/index.html";
        if (r.isForMainFrame()) {
            if (!path.equals("/index.html")) return null;
            decide(base);
        }
        if (!serve) return null;
        try {
            File top = new File(dir(base), "files").getCanonicalFile();
            File f = new File(top, path.substring(1)).getCanonicalFile();
            if (!f.getPath().startsWith(top.getPath() + File.separator) || !f.isFile()) return null;
            Map<String, String> h = new HashMap<>();
            h.put("Cache-Control", "no-cache");
            h.put("X-Content-Type-Options", "nosniff");
            if (path.endsWith(".html") && !csp.isEmpty()) h.put("Content-Security-Policy", csp);
            return new WebResourceResponse(mime(path), "utf-8", 200, "OK", h, new FileInputStream(f));
        } catch (Exception e) {
            return null;
        }
    }

    /** Recopie l'application du PC en arrière-plan ; l'ancienne copie reste jusqu'à ce que la nouvelle soit entière. */
    private void refresh(final String base) {
        if (copying) return;
        copying = true;
        new Thread(() -> {
            File tmp = new File(root, "tmp");
            try {
                delete(tmp);
                JSONObject m = new JSONObject(new String(fetch(base + "shell.json", 400000), "UTF-8"));
                JSONArray list = m.getJSONArray("files");
                if (list.length() > 600) throw new Exception("liste trop longue");
                File top = new File(tmp, "files").getCanonicalFile();
                long total = 0;
                for (int i = 0; i < list.length(); i++) {
                    String path = list.getString(i);
                    File f = new File(top, path.substring(1)).getCanonicalFile();
                    if (!f.getPath().startsWith(top.getPath() + File.separator)) throw new Exception("chemin refusé");
                    byte[] data = fetch(base + path.substring(1), 8000000);
                    total += data.length;
                    if (total > 40000000) throw new Exception("application trop grosse");
                    f.getParentFile().mkdirs();
                    try (OutputStream out = new FileOutputStream(f)) { out.write(data); }
                }
                try (OutputStream out = new FileOutputStream(new File(tmp, "shell.json"))) { out.write(m.toString().getBytes("UTF-8")); }
                File dest = dir(base);
                delete(dest);
                if (!tmp.renameTo(dest)) throw new Exception("copie non rangée");
            } catch (Exception e) {
                delete(tmp);
            } finally {
                copying = false;
            }
        }).start();
    }

    private static byte[] fetch(String url, int max) throws Exception {
        HttpURLConnection cn = (HttpURLConnection) new URL(url).openConnection();
        cn.setConnectTimeout(4000);
        cn.setReadTimeout(15000);
        cn.setRequestProperty("X-CBR", "1");
        try {
            if (cn.getResponseCode() != 200) throw new Exception("HTTP " + cn.getResponseCode());
            try (InputStream in = cn.getInputStream()) { return bytes(in, max); }
        } finally {
            cn.disconnect();
        }
    }

    private static void delete(File f) {
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) delete(k);
        f.delete();
    }
}
