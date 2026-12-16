# Keep @JavascriptInterface methods intact under R8 release minification
-keepattributes JavascriptInterface
-keepattributes *Annotation*
-keepclassmembers class com.nexin.store.sy.app.bridge.NexinAndroidBridge {
    @android.webkit.JavascriptInterface <methods>;
}

# Google Credential Manager & Identity
-keep class androidx.credentials.** { *; }
-keep class com.google.android.libraries.identity.googleid.** { *; }
