package fr.wantre.claudybot;

import android.app.PendingIntent;
import android.os.Build;
import android.service.quicksettings.Tile;
import android.service.quicksettings.TileService;

/** La tuile « Copilote » des réglages rapides : démarre le copilote depuis n'importe quel écran, ou raccroche. */
public class CopilotTile extends TileService {
    @Override public void onStartListening() {
        Tile t = getQsTile();
        if (t == null) return;
        t.setState(CallService.active() ? Tile.STATE_ACTIVE : Tile.STATE_INACTIVE);
        t.updateTile();
    }
    @Override public void onTileAdded() { getSharedPreferences("cb", MODE_PRIVATE).edit().putBoolean("tile", true).apply(); }
    @Override public void onTileRemoved() { getSharedPreferences("cb", MODE_PRIVATE).edit().putBoolean("tile", false).apply(); }
    @Override public void onClick() {
        if (CallService.active()) { MainActivity.barAction("end"); return; }
        if (isLocked()) unlockAndRun(this::open); else open();
    }
    @SuppressWarnings("deprecation")
    private void open() {
        MainActivity.pendingStart = "copilot";
        if (Build.VERSION.SDK_INT >= 34) startActivityAndCollapse(PendingIntent.getActivity(this, 30, Start.open(this), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        else startActivityAndCollapse(Start.open(this));
    }
}
