package com.ferrotune.music

import com.ferrotune.core.designsystem.theme.oklchToHex
import com.ferrotune.core.media.cast.CastManager
import com.ferrotune.feature.settings.data.AccentSettingsRepository
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

/**
 * Hands the user's accent color to [CastManager], which sends it with every
 * queue item so the Ferrotune receiver on the TV matches the app.
 */
@Singleton
class CastAccentSync @Inject constructor(
    private val accent: AccentSettingsRepository,
    private val cast: CastManager,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var started = false

    fun start() {
        if (started) return
        started = true
        scope.launch {
            accent.state
                .map { oklchToHex(it.color) }
                .distinctUntilChanged()
                .collect { cast.accentColor = it }
        }
    }
}
