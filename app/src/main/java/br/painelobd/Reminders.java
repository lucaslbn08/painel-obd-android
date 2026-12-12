package br.painelobd;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

/**
 * Lembretes com o app fechado e widget da tela inicial.
 * O app (JavaScript) envia a lista de vencimentos e os dados do widget; aqui eles ficam guardados
 * e um alarme diário (por volta das 9h) confere o que vence e mostra as notificações.
 */
public final class Reminders {
    private static final String PREFS = "painel_obd";
    private static final String CHANNEL = "lembretes";

    private Reminders() { }

    private static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    public static void saveReminders(Context c, String json) { prefs(c).edit().putString("reminders", json).apply(); }
    public static void saveWidget(Context c, String json) { prefs(c).edit().putString("widget", json).apply(); }

    // ---------------------------------------------------------------- datas
    private static String today() {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
        f.setTimeZone(TimeZone.getDefault());
        return f.format(new Date());
    }

    /** dias de hoje até a data (negativo = já passou) */
    static int daysUntil(String iso) {
        try {
            SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
            f.setTimeZone(TimeZone.getDefault());
            long target = f.parse(iso).getTime(), now = f.parse(today()).getTime();
            return (int) Math.round((target - now) / 86400000.0);
        } catch (Exception e) {
            return Integer.MIN_VALUE;
        }
    }

    static String br(String iso) {
        return iso != null && iso.length() >= 10 ? iso.substring(8, 10) + "/" + iso.substring(5, 7) + "/" + iso.substring(0, 4) : "";
    }

    static String whenText(int d) {
        if (d == 0) return "vence hoje";
        if (d == 1) return "vence amanhã";
        if (d > 1) return "vence em " + d + " dias";
        if (d == -1) return "venceu ontem";
        return "venceu há " + (-d) + " dias";
    }

    // ---------------------------------------------------------------- alarme diário
    public static void schedule(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        Intent i = new Intent(c, ReminderReceiver.class).setAction("br.painelobd.CHECK");
        PendingIntent pi = PendingIntent.getBroadcast(c, 1, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Calendar cal = Calendar.getInstance();
        cal.set(Calendar.HOUR_OF_DAY, 9);
        cal.set(Calendar.MINUTE, 0);
        cal.set(Calendar.SECOND, 0);
        if (cal.getTimeInMillis() <= System.currentTimeMillis()) cal.add(Calendar.DAY_OF_YEAR, 1);
        am.setInexactRepeating(AlarmManager.RTC_WAKEUP, cal.getTimeInMillis(), AlarmManager.INTERVAL_DAY, pi);
    }

    // ---------------------------------------------------------------- notificações
    public static boolean allowed(Context c) {
        if (Build.VERSION.SDK_INT >= 33
                && c.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        return nm != null && nm.areNotificationsEnabled();
    }

    private static PendingIntent openApp(Context c, int code) {
        Intent i = new Intent(c, MainActivity.class);
        i.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(c, code, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    @SuppressWarnings("deprecation")
    public static void notify(Context c, int id, String title, String text) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            if (nm.getNotificationChannel(CHANNEL) == null) {
                NotificationChannel ch = new NotificationChannel(CHANNEL, "Lembretes do carro", NotificationManager.IMPORTANCE_DEFAULT);
                ch.setDescription("Vencimentos (IPVA, seguro, licenciamento, revisão) e manutenções");
                nm.createNotificationChannel(ch);
            }
            b = new Notification.Builder(c, CHANNEL);
        } else {
            b = new Notification.Builder(c);
        }
        b.setSmallIcon(R.drawable.ic_stat)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setAutoCancel(true)
                .setContentIntent(openApp(c, id));
        try { nm.notify(id, b.build()); } catch (SecurityException ignored) { }
    }

    /** Confere os lembretes e mostra o que for necessário (no máximo uma vez por dia por lembrete). */
    public static void check(Context c) {
        SharedPreferences p = prefs(c);
        String today = today();
        try {
            JSONArray items = new JSONObject(p.getString("reminders", "{\"items\":[]}")).optJSONArray("items");
            if (items == null) return;
            SharedPreferences.Editor ed = p.edit();
            for (int i = 0; i < items.length(); i++) {
                JSONObject it = items.getJSONObject(i);
                String id = it.optString("id"), title = it.optString("title"), extra = it.optString("text");
                if (today.equals(p.getString("n_" + id, ""))) continue;
                String date = it.optString("date", "");
                boolean send = false;
                String body = null;
                if (date.length() >= 10) {
                    int d = daysUntil(date);
                    if (d == Integer.MIN_VALUE) continue;
                    JSONArray lead = it.optJSONArray("lead");
                    boolean inLead = false;
                    if (lead != null) for (int k = 0; k < lead.length(); k++) if (lead.optInt(k, -999) == d) inLead = true;
                    send = inLead || d == 0 || (d < 0 && (-d) % 7 == 0);
                    body = whenText(d) + " (" + br(date) + ")" + (extra.isEmpty() ? "" : " · " + extra);
                } else {
                    // manutenção por km: avisa quando muda de situação e depois toda semana
                    String state = it.optString("state", "");
                    String last = p.getString("s_" + id, ""), lastDay = p.getString("n_" + id, "");
                    boolean week = lastDay.isEmpty() || daysUntil(lastDay) <= -7;
                    send = !state.equals(last) || week;
                    ed.putString("s_" + id, state);
                    body = extra;
                }
                if (send) {
                    notify(c, 1000 + Math.abs(id.hashCode() % 100000), title, body);
                    ed.putString("n_" + id, today);
                }
            }
            ed.apply();
        } catch (Exception ignored) { }
    }

    // ---------------------------------------------------------------- widget
    public static void updateWidgets(Context c) {
        AppWidgetManager m = AppWidgetManager.getInstance(c);
        ComponentName cn = new ComponentName(c, PainelWidget.class);
        int[] ids = m.getAppWidgetIds(cn);
        if (ids == null || ids.length == 0) return;
        RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.widget);
        try {
            JSONObject w = new JSONObject(prefs(c).getString("widget", "{}"));
            v.setTextViewText(R.id.w_odo, w.optString("odo", "Abra o app"));
            v.setTextViewText(R.id.w_month_label, w.optString("monthLabel", "Gasto no mês"));
            v.setTextViewText(R.id.w_month, w.optString("month", "—"));
            v.setTextViewText(R.id.w_kml, w.optString("kml", ""));
            JSONArray next = w.optJSONArray("next");
            int[] lines = {R.id.w_next1, R.id.w_next2};
            for (int k = 0; k < lines.length; k++) {
                String t = "";
                if (next != null && k < next.length()) {
                    JSONObject n = next.getJSONObject(k);
                    String date = n.optString("date", "");
                    t = "• " + n.optString("title") + ": " + (date.length() >= 10 ? whenText(daysUntil(date)) : n.optString("text"));
                } else if (k == 0) {
                    t = "Nenhum vencimento próximo";
                }
                v.setTextViewText(lines[k], t);
            }
        } catch (Exception ignored) { }
        v.setOnClickPendingIntent(R.id.w_root, openApp(c, 7));
        m.updateAppWidget(cn, v);
    }
}
