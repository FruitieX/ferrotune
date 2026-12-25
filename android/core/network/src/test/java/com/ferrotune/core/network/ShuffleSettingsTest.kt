package com.ferrotune.core.network

import com.ferrotune.core.network.generated.ShuffleMode
import com.ferrotune.core.network.generated.ShuffleSettings
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test

class ShuffleSettingsTest {
    private fun parse(json: String) = parseShuffleSettings(FerrotuneJson.parseToJsonElement(json))

    @Test
    fun readsWhatTheWebClientStores() {
        assertEquals(
            ShuffleSettings(ShuffleMode.DRIFT, rediscoverStrength = 80, driftLooseness = 15, driftDetours = 0),
            parse("""{"mode":"drift","rediscoverStrength":80,"driftLooseness":15,"driftDetours":0}"""),
        )
    }

    @Test
    fun fillsInMissingSettings() {
        assertEquals(ShuffleSettingsRepository.DEFAULT.copy(mode = ShuffleMode.SMOOTH), parse("""{"mode":"smooth"}"""))
    }

    @Test
    fun fallsBackToTheDefaults() {
        for (stored in listOf(null, JsonNull, JsonPrimitive("drift"))) {
            assertEquals(ShuffleSettingsRepository.DEFAULT, parseShuffleSettings(stored))
        }
        assertEquals(ShuffleSettingsRepository.DEFAULT, parse("""{"mode":"someday"}"""))
    }
}
