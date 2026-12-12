package fr.wantre.claudybot;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.provider.Settings;

/** Au démarrage du téléphone : relance la veille (notifications) et, si demandé, ouvre ClaudyBot. */
public class BootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        String a = i.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(a) && !"android.intent.action.MY_PACKAGE_REPLACED".equals(a)) return;
        SharedPreferences sp = c.getSharedPreferences("cb", Context.MODE_PRIVATE);
        if ("android.intent.action.MY_PACKAGE_REPLACED".equals(a) && sp.getBoolean("install_notify", false)) {   // mise à jour faite depuis l'application : le dire
            sp.edit().remove("install_notify").remove("install_wait").apply();
            WatchService.show(c, "ClaudyBot est à jour", "Touchez pour ouvrir la nouvelle version.", "/", 4);
        }
        if (sp.getBoolean("watch", false)) {
            try { c.startForegroundService(new Intent(c, WatchService.class)); } catch (Exception e) { /* refusé par le système */ }
        }
        if (Intent.ACTION_BOOT_COMPLETED.equals(a) && sp.getBoolean("autostart", false)) {
            // Android n'autorise l'ouverture d'une appli au démarrage qu'avec « Afficher par-dessus les autres applis ».
            if (Settings.canDrawOverlays(c)) {
                try { c.startActivity(new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (Exception e) { /* ignore */ }
            } else {
                WatchService.show(c, "ClaudyBot est prêt", "Touchez pour ouvrir l'application.", "/", 3);
            }
        }
    }
}
