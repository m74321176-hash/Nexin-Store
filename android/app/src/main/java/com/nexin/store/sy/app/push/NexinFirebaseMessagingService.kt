package com.nexin.store.sy.app.push

import android.Manifest
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.nexin.store.sy.app.MainActivity
import com.nexin.store.sy.app.R
import java.util.concurrent.atomic.AtomicInteger

class NexinFirebaseMessagingService : FirebaseMessagingService() {

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        FcmTokenManager.syncRotatedTokenIfSessionExists(applicationContext, token)
    }

    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        super.onMessageReceived(remoteMessage)

        val data = remoteMessage.data
        val type = data["type"]?.trim().orEmpty()
        val title = data["title"]?.trim().takeUnless { it.isNullOrEmpty() }
            ?: remoteMessage.notification?.title?.trim().takeUnless { it.isNullOrEmpty() }
            ?: getString(R.string.app_name)
        val body = data["body"]?.trim().takeUnless { it.isNullOrEmpty() }
            ?: remoteMessage.notification?.body?.trim().orEmpty()

        if (body.isEmpty()) {
            return
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                return
            }
        }

        NotificationChannels.ensureCreated(applicationContext)
        val channelId = NotificationChannels.channelIdForType(type)
        val route = data["route"]?.trim().takeUnless { it.isNullOrEmpty() }
            ?: NotificationChannels.defaultRouteForType(type)
        val notificationDbId = data["notificationId"]?.toIntOrNull() ?: 0

        val tapIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_FCM_ROUTE, route)
            putExtra(EXTRA_FCM_TYPE, type)
            putExtra(EXTRA_FCM_NOTIFICATION_ID, notificationDbId)
        }

        val requestCode = if (notificationDbId > 0) {
            notificationDbId
        } else {
            notificationIdCounter.incrementAndGet()
        }

        val pendingIntent = PendingIntent.getActivity(
            this,
            requestCode,
            tapIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val notification = NotificationCompat.Builder(this, channelId)
            .setSmallIcon(R.drawable.ic_stat_nexin)
            .setColor(ContextCompat.getColor(this, R.color.nexin_gold_light))
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .build()

        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            ?: return
        manager.notify(requestCode, notification)
    }

    companion object {
        const val EXTRA_FCM_ROUTE = "nexin_fcm_route"
        const val EXTRA_FCM_TYPE = "nexin_fcm_type"
        const val EXTRA_FCM_NOTIFICATION_ID = "nexin_fcm_notification_id"

        private val notificationIdCounter = AtomicInteger(10_000)
    }
}
