package fr.wantre.claudybot;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;

/** Réponse d'Android à l'installation de la mise à jour : confirmation à montrer, réussite ou échec. */
public class InstallReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        int st = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        String msg = i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
        if (st == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent ask = i.getParcelableExtra(Intent.EXTRA_INTENT);
            if (ask != null) {
                Installer.report("ask", "Android demande de confirmer l'installation.");
                try { c.startActivity(ask.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (Exception e) { Installer.report("error", "Android n'a pas pu afficher la confirmation."); }
            }
        } else if (st == PackageInstaller.STATUS_SUCCESS) {
            Installer.report("ok", "Mise à jour installée.");
        } else {
            Installer.report("error", st == PackageInstaller.STATUS_FAILURE_ABORTED ? "Installation annulée." : "Installation refusée par Android" + (msg == null ? "" : " : " + msg));
        }
    }
}
