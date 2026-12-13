package ru.ksglogistics.crm.workspace;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

public final class LeadMessagingService extends FirebaseMessagingService {
    @Override public void onMessageReceived(RemoteMessage message) {
        String id = message.getData().get("dealId");
        String extra = "dealId";
        if (id == null) {
            id = message.getData().get("leadId");
            extra = "leadId";
        }
        RemoteMessage.Notification content = message.getNotification();
        if (id == null || content == null) return;

        NotificationManager notifications = getSystemService(NotificationManager.class);
        if (!notifications.areNotificationsEnabled()) return;
        Intent intent = new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(extra, id);
        PendingIntent open = PendingIntent.getActivity(this, (extra + id).hashCode(), intent,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification notification = new Notification.Builder(this, "crm_updates")
                .setSmallIcon(R.drawable.ksg_truck)
                .setContentTitle(content.getTitle())
                .setContentText(content.getBody())
                .setContentIntent(open)
                .setAutoCancel(true)
                .build();
        notifications.notify(extra + id, 0, notification);
    }
}
