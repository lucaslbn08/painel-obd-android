package br.painelobd;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** O Android apaga os alarmes ao reiniciar: aqui o alarme diário é recriado. */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent i) {
        Reminders.schedule(c);
        Reminders.check(c);
        Reminders.updateWidgets(c);
    }
}
