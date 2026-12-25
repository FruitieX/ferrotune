package com.ferrotune.core.actions

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Grain
import androidx.compose.material.icons.filled.GraphicEq
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Route
import androidx.compose.material.icons.filled.Shuffle
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.ferrotune.core.designsystem.components.ValueSlider
import com.ferrotune.core.network.generated.ShuffleMode
import com.ferrotune.core.network.generated.ShuffleSettings
import kotlin.math.roundToInt

/** Name and explanation of a mode, worded as in the web client's `shuffle-modes.ts`. */
private data class ShuffleModeText(val label: String, val description: String, val icon: ImageVector)

private fun ShuffleMode.text() = when (this) {
    ShuffleMode.RANDOM -> ShuffleModeText(
        "Random",
        "Pure chance. Every song is as likely to come next.",
        Icons.Filled.Shuffle,
    )
    ShuffleMode.SPREAD -> ShuffleModeText(
        "Spread out",
        "Keeps songs from the same artist or album apart.",
        Icons.Filled.Grain,
    )
    ShuffleMode.REDISCOVER -> ShuffleModeText(
        "Rediscover",
        "Brings back songs you haven't heard in a while.",
        Icons.Filled.History,
    )
    ShuffleMode.DRIFT -> ShuffleModeText(
        "Drift",
        "Loosely follows the list, with a few detours.",
        Icons.Filled.Route,
    )
    ShuffleMode.SMOOTH -> ShuffleModeText(
        "Smooth",
        "Flows between songs that sound alike. Songs without audio analysis play last.",
        Icons.Filled.GraphicEq,
    )
}

/**
 * The shuffle modes with their descriptions and the chosen mode's settings.
 * Sliders report once released; [onPick] runs when the chosen mode is tapped again.
 */
@Composable
fun ShuffleModePicker(
    settings: ShuffleSettings,
    onChange: (ShuffleSettings) -> Unit,
    modifier: Modifier = Modifier,
    onPick: () -> Unit = {},
) {
    Column(
        modifier = modifier.fillMaxWidth().selectableGroup(),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        ShuffleMode.entries.forEach { mode ->
            val selected = settings.mode == mode
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(if (selected) MaterialTheme.colorScheme.surfaceVariant else Color.Transparent),
            ) {
                ModeRow(mode.text(), selected) {
                    if (selected) onPick() else onChange(settings.copy(mode = mode))
                }
                if (selected && mode == ShuffleMode.REDISCOVER) {
                    ModeSettings {
                        ModeSlider(
                            label = "Strength",
                            hint = "Higher sticks closer to longest unheard first.",
                            value = settings.rediscoverStrength,
                            range = 10..100,
                            step = 10,
                            format = { "$it%" },
                            onCommit = { onChange(settings.copy(rediscoverStrength = it)) },
                        )
                    }
                }
                if (selected && mode == ShuffleMode.DRIFT) {
                    ModeSettings {
                        ModeSlider(
                            label = "Looseness",
                            hint = "How far songs move from their place in the list.",
                            value = settings.driftLooseness,
                            range = 0..50,
                            step = 5,
                            format = { if (it == 0) "In order" else "Up to $it places" },
                            onCommit = { onChange(settings.copy(driftLooseness = it)) },
                        )
                        ModeSlider(
                            label = "Detours",
                            hint = "Songs picked from anywhere in the list.",
                            value = settings.driftDetours,
                            range = 0..50,
                            step = 5,
                            format = { if (it == 0) "None" else "$it% of songs" },
                            onCommit = { onChange(settings.copy(driftDetours = it)) },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ModeRow(text: ShuffleModeText, selected: Boolean, onClick: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .selectable(selected = selected, role = Role.RadioButton, onClick = onClick)
            .padding(12.dp),
        horizontalArrangement = Arrangement.spacedBy(16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            text.icon,
            contentDescription = null,
            tint = if (selected) colors.primary else colors.onSurfaceVariant,
            modifier = Modifier.size(22.dp),
        )
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text.label,
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = FontWeight.Medium,
                color = if (selected) colors.primary else colors.onSurface,
            )
            Text(text.description, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
        }
    }
}

@Composable
private fun ModeSettings(content: @Composable () -> Unit) {
    Column(
        modifier = Modifier.padding(start = 50.dp, end = 16.dp, bottom = 12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        content()
    }
}

@Composable
private fun ModeSlider(
    label: String,
    hint: String,
    value: Int,
    range: IntRange,
    step: Int,
    format: (Int) -> String,
    onCommit: (Int) -> Unit,
) {
    var dragged by remember(value) { mutableStateOf<Int?>(null) }
    val shown = dragged ?: value
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Column {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(label, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
            Text(format(shown), style = MaterialTheme.typography.bodyMedium, color = secondary)
        }
        ValueSlider(
            value = shown.toFloat(),
            onValueChange = { dragged = it.roundToInt() },
            onValueChangeFinished = { dragged?.takeIf { it != value }?.let(onCommit) },
            valueRange = range.first.toFloat()..range.last.toFloat(),
            steps = (range.last - range.first) / step - 1,
            modifier = Modifier.semantics { contentDescription = label },
        )
        Text(hint, style = MaterialTheme.typography.bodySmall, color = secondary)
    }
}
