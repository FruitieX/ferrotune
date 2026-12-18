package com.ferrotune.core.designsystem.components

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier

/** The theme's outline is a subtle divider, too close to the track for a thumb. */
@Composable
fun FerrotuneSwitch(checked: Boolean, onCheckedChange: ((Boolean) -> Unit)?, modifier: Modifier = Modifier) {
    val colors = MaterialTheme.colorScheme
    Switch(
        checked = checked,
        onCheckedChange = onCheckedChange,
        modifier = modifier,
        colors = SwitchDefaults.colors(
            uncheckedThumbColor = colors.onSurface,
            uncheckedTrackColor = colors.surfaceContainerHighest,
            uncheckedBorderColor = colors.onSurfaceVariant,
        ),
    )
}
