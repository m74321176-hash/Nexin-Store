package com.nexin.store.sy.app.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

object NexinColors {
    val LightBackground = Color(0xFFFCFBF8)
    val LightSurface = Color(0xFFFFFFFF)
    val LightBorder = Color(0xFFE3D7B8)
    val LightTextPrimary = Color(0xFF161410)
    val LightTextSecondary = Color(0xFF655942)
    val LightGold = Color(0xFF9A6F1A)
    val LightGoldBright = Color(0xFFC89B3C)

    val DarkBackground = Color(0xFF0A0A09)
    val DarkSurface = Color(0xFF151310)
    val DarkBorder = Color(0x40D4AF37)
    val DarkTextPrimary = Color(0xFFF6F2E9)
    val DarkTextSecondary = Color(0xFFA89F8D)
    val DarkGold = Color(0xFFD4AF37)
    val DarkGoldBright = Color(0xFFE4C15A)
}

private val LightColors = lightColorScheme(
    primary = NexinColors.LightGold,
    onPrimary = Color.White,
    background = NexinColors.LightBackground,
    onBackground = NexinColors.LightTextPrimary,
    surface = NexinColors.LightSurface,
    onSurface = NexinColors.LightTextPrimary,
    outline = NexinColors.LightBorder,
)

private val DarkColors = darkColorScheme(
    primary = NexinColors.DarkGold,
    onPrimary = NexinColors.DarkBackground,
    background = NexinColors.DarkBackground,
    onBackground = NexinColors.DarkTextPrimary,
    surface = NexinColors.DarkSurface,
    onSurface = NexinColors.DarkTextPrimary,
    outline = NexinColors.DarkBorder,
)

@Composable
fun NexinTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit,
) {
    MaterialTheme(
        colorScheme = if (darkTheme) DarkColors else LightColors,
        content = content,
    )
}
