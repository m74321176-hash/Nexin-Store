package com.nexin.store.sy.app.push

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.os.Build
import com.nexin.store.sy.app.R

object NotificationChannels {
    const val CHANNEL_DEPOSITS = "nexin_deposits"
    const val CHANNEL_ORDERS = "nexin_orders"
    const val CHANNEL_BROADCASTS = "nexin_broadcasts"
    const val CHANNEL_ALERTS = "nexin_alerts"
    const val CHANNEL_GENERAL = "nexin_general"

    fun ensureCreated(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            ?: return

        val channels = listOf(
            NotificationChannel(
                CHANNEL_DEPOSITS,
                context.getString(R.string.channel_deposits_name),
                NotificationManager.IMPORTANCE_HIGH,
            ).apply {
                description = context.getString(R.string.channel_deposits_desc)
                enableVibration(true)
            },
            NotificationChannel(
                CHANNEL_ORDERS,
                context.getString(R.string.channel_orders_name),
                NotificationManager.IMPORTANCE_HIGH,
            ).apply {
                description = context.getString(R.string.channel_orders_desc)
                enableVibration(true)
            },
            NotificationChannel(
                CHANNEL_BROADCASTS,
                context.getString(R.string.channel_broadcasts_name),
                NotificationManager.IMPORTANCE_DEFAULT,
            ).apply {
                description = context.getString(R.string.channel_broadcasts_desc)
            },
            NotificationChannel(
                CHANNEL_ALERTS,
                context.getString(R.string.channel_alerts_name),
                NotificationManager.IMPORTANCE_HIGH,
            ).apply {
                description = context.getString(R.string.channel_alerts_desc)
                enableVibration(true)
            },
            NotificationChannel(
                CHANNEL_GENERAL,
                context.getString(R.string.channel_general_name),
                NotificationManager.IMPORTANCE_DEFAULT,
            ).apply {
                description = context.getString(R.string.channel_general_desc)
            },
        )

        manager.createNotificationChannels(channels)
    }

    fun channelIdForType(type: String?): String {
        return when (type?.trim()) {
            "deposit_success", "deposit_failed" -> CHANNEL_DEPOSITS
            "order_completed", "order_rejected" -> CHANNEL_ORDERS
            "public_broadcast" -> CHANNEL_BROADCASTS
            "private_alert", "low_balance" -> CHANNEL_ALERTS
            else -> CHANNEL_GENERAL
        }
    }

    fun defaultRouteForType(type: String?): String {
        return when (type?.trim()) {
            "deposit_success", "deposit_failed" -> "deposit-history"
            "order_completed", "order_rejected" -> "orders"
            "low_balance" -> "deposit"
            else -> "notifications"
        }
    }
}
