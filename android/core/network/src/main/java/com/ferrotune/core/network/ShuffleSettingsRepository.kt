package com.ferrotune.core.network

import com.ferrotune.core.network.generated.ShuffleMode
import com.ferrotune.core.network.generated.ShuffleSettings
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject

/**
 * How shuffle orders songs, under the `shuffle` key shared with the web client.
 * The server reads it whenever it shuffles, so clients only store it.
 */
@Singleton
class ShuffleSettingsRepository @Inject constructor(
    private val preferences: ServerPreferences,
) {
    val settings: StateFlow<ShuffleSettings> = preferences.snapshot.mapState { snapshot ->
        parseShuffleSettings(snapshot.preferences[KEY])
    }

    suspend fun ensureLoaded() = preferences.ensureLoaded()

    /** Returns once the server has the settings, so a shuffle after it uses them. */
    suspend fun set(settings: ShuffleSettings) {
        preferences.set(KEY, FerrotuneJson.encodeToJsonElement(settings))
    }

    companion object {
        const val KEY = "shuffle"

        /** The server's defaults (`src/api/shuffle.rs`). */
        val DEFAULT = ShuffleSettings(
            mode = ShuffleMode.RANDOM,
            rediscoverStrength = 60,
            driftLooseness = 5,
            driftDetours = 10,
        )
    }
}

internal fun parseShuffleSettings(stored: JsonElement?): ShuffleSettings {
    val defaults = FerrotuneJson.encodeToJsonElement(ShuffleSettingsRepository.DEFAULT).jsonObject
    val values = stored as? JsonObject ?: return ShuffleSettingsRepository.DEFAULT
    return runCatching { FerrotuneJson.decodeFromJsonElement<ShuffleSettings>(JsonObject(defaults + values)) }
        .getOrDefault(ShuffleSettingsRepository.DEFAULT)
}
