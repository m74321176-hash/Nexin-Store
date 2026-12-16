package com.nexin.store.sy.app.webview

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class StoreUrlPolicyTest {

    @Test
    fun `allows official https store origins`() {
        assertTrue(StoreUrlPolicy.isAllowedStoreUrl("https://nexin-store.top"))
        assertTrue(StoreUrlPolicy.isAllowedStoreUrl("https://nexin-store.top/"))
        assertTrue(StoreUrlPolicy.isAllowedStoreUrl("https://www.nexin-store.top/admin"))
    }

    @Test
    fun `rejects cleartext http and untrusted lookalike domains`() {
        assertFalse(StoreUrlPolicy.isAllowedStoreUrl("http://nexin-store.top"))
        assertFalse(StoreUrlPolicy.isAllowedStoreUrl("https://evil-nexin-store.top"))
        assertFalse(StoreUrlPolicy.isAllowedStoreUrl("https://nexin-store.top.evil.com"))
        assertFalse(StoreUrlPolicy.isAllowedStoreUrl("javascript:alert(1)"))
        assertFalse(StoreUrlPolicy.isAllowedStoreUrl("file:///etc/passwd"))
        assertFalse(StoreUrlPolicy.isAllowedStoreUrl(null))
    }

    @Test
    fun `sanitizes untrusted entry urls back to base store url`() {
        assertEquals(
            StoreUrlPolicy.BASE_URL,
            StoreUrlPolicy.sanitizeStoreEntryUrl("https://evil.com/phish")
        )
        assertEquals(
            "https://nexin-store.top/orders",
            StoreUrlPolicy.sanitizeStoreEntryUrl("https://nexin-store.top/orders")
        )
    }
}
