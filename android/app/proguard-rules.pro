# Keep @JavascriptInterface methods intact under R8 release minification
-keepattributes JavascriptInterface
-keepattributes *Annotation*
-keepclassmembers class com.nexin.store.sy.app.bridge.NexinAndroidBridge {
    @android.webkit.JavascriptInterface <methods>;
}

# Keep Application, FCM service, and push managers intact
-keep class com.nexin.store.sy.app.NexinApplication { *; }
-keep class com.nexin.store.sy.app.push.** { *; }

# Google Credential Manager & Identity
-keep class androidx.credentials.** { *; }
-keep class com.google.android.libraries.identity.googleid.** { *; }

# Prevent R8 missing annotation warnings from transitive Google/Firebase dependencies
-dontwarn javax.annotation.**
