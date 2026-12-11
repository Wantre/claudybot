package fr.wantre.claudybot;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

/** Les raccourcis « Copilote » et « Note vocale » (appui long sur l'icône). Fermée aux autres applications. */
public class Start extends Activity {
    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        MainActivity.pendingStart = "note".equals(getIntent().getStringExtra("mode")) ? "note" : "copilot";
        startActivity(open(this));
        finish();
    }
    static Intent open(android.content.Context c) {
        return new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    }
}
