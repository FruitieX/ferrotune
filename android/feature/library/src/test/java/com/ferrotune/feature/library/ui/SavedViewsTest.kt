package com.ferrotune.feature.library.ui

import com.ferrotune.core.network.LibraryPin
import com.ferrotune.core.network.SavedLibraryView
import com.ferrotune.core.network.togglePin
import com.ferrotune.feature.library.data.LibraryFilters
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SavedViewsTest {
    @Test fun pinsUseKindAndIdRegardlessOfRename() {
        val album = LibraryPin("album", "1", "Blue")
        val artist = LibraryPin("artist", "1", "Blue")
        assertEquals(listOf(artist), listOf(artist).togglePin(album).togglePin(album.copy(name = "New name")))
    }

    @Test fun webFiltersRoundTripWithoutDroppingRules() {
        val view = Json.decodeFromJsonElement<SavedLibraryView>(Json.parseToJsonElement(
            """{"scope":"songs","query":"jazz","name":"Likes","filters":{"minLikes":2,"starredOnly":true}}""",
        ))
        assertEquals(LibraryFilters(minLikes = 2, starredOnly = true), view.nativeFilters())
        assertEquals(view.filters, JsonObject(view.nativeFilters()!!.toQueueFilters()))
        assertNull(view.copy(filters = Json.parseToJsonElement("""{"unknown":true}""") as JsonObject).nativeFilters())
    }
}
