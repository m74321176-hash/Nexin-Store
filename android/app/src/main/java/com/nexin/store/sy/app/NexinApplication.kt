package com.nexin.store.sy.app

import android.app.Application
import com.nexin.store.sy.app.push.NotificationChannels

class NexinApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        NotificationChannels.ensureCreated(this)
    }
}
