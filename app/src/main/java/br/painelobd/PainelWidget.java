package br.painelobd;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;

/** Widget da tela inicial: hodômetro, gasto do mês, consumo e próximos vencimentos. */
public class PainelWidget extends AppWidgetProvider {
    @Override
    public void onUpdate(Context c, AppWidgetManager m, int[] ids) {
        Reminders.updateWidgets(c);
    }

    @Override
    public void onEnabled(Context c) {
        Reminders.schedule(c);
        Reminders.updateWidgets(c);
    }
}
