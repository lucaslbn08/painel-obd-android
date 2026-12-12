package br.painelobd;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Alarme diário: confere vencimentos e atualiza o widget (dias restantes mudam a cada dia). */
public class ReminderReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent i) {
        Reminders.check(c);
        Reminders.updateWidgets(c);
    }
}
