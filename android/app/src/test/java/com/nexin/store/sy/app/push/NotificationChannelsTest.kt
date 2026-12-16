package com.nexin.store.sy.app.push

import org.junit.Assert.assertEquals
import org.junit.Test

class NotificationChannelsTest {
    @Test
    fun mapsAllSevenNotificationTypesToExpectedChannels() {
        assertEquals(NotificationChannels.CHANNEL_DEPOSITS, NotificationChannels.channelIdForType("deposit_success"))
        assertEquals(NotificationChannels.CHANNEL_DEPOSITS, NotificationChannels.channelIdForType("deposit_failed"))
        assertEquals(NotificationChannels.CHANNEL_ORDERS, NotificationChannels.channelIdForType("order_completed"))
        assertEquals(NotificationChannels.CHANNEL_ORDERS, NotificationChannels.channelIdForType("order_rejected"))
        assertEquals(NotificationChannels.CHANNEL_BROADCASTS, NotificationChannels.channelIdForType("public_broadcast"))
        assertEquals(NotificationChannels.CHANNEL_ALERTS, NotificationChannels.channelIdForType("private_alert"))
        assertEquals(NotificationChannels.CHANNEL_ALERTS, NotificationChannels.channelIdForType("low_balance"))
        assertEquals(NotificationChannels.CHANNEL_GENERAL, NotificationChannels.channelIdForType("unknown"))
    }

    @Test
    fun mapsDefaultRoutesForNotificationTypes() {
        assertEquals("deposit-history", NotificationChannels.defaultRouteForType("deposit_success"))
        assertEquals("deposit-history", NotificationChannels.defaultRouteForType("deposit_failed"))
        assertEquals("orders", NotificationChannels.defaultRouteForType("order_completed"))
        assertEquals("orders", NotificationChannels.defaultRouteForType("order_rejected"))
        assertEquals("deposit", NotificationChannels.defaultRouteForType("low_balance"))
        assertEquals("notifications", NotificationChannels.defaultRouteForType("public_broadcast"))
        assertEquals("notifications", NotificationChannels.defaultRouteForType("private_alert"))
    }
}
