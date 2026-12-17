package com.ferrotune.core.network

import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement

@Serializable
data class LibraryPin(val type: String, val id: String, val name: String) {
    fun matches(other: LibraryPin) = type == other.type && id == other.id
}

@Serializable
data class SavedLibraryView(val scope: String, val name: String, val query: String, val filters: JsonObject)

fun List<LibraryPin>.togglePin(pin: LibraryPin): List<LibraryPin> =
    if (any(pin::matches)) filterNot(pin::matches) else listOf(pin) + this

/** Account-scoped preferences shared with the web client. Keep filters opaque
 * here so edits on Android preserve filters only available on the web. */
@Singleton
class LibraryBookmarks @Inject constructor(private val preferences: ServerPreferences) {
    private val lock = Mutex()
    private val pinsKey = "library-pins-v1"
    private val viewsKey = "saved-library-views-v1"
    val pins = preferences.snapshot.mapState { snapshot ->
        runCatching { decode<LibraryPin>(snapshot.preferences[pinsKey]) }.getOrDefault(emptyList())
    }
    val views = preferences.snapshot.mapState { snapshot ->
        runCatching { decode<SavedLibraryView>(snapshot.preferences[viewsKey]) }.getOrDefault(emptyList())
    }

    private inline fun <reified T> decode(value: JsonElement?): List<T> =
        value?.let { FerrotuneJson.decodeFromJsonElement<List<T>>(it) }.orEmpty()

    suspend fun load() = preferences.ensureLoaded()

    // A cached snapshot may predate edits from the web. Read before replacing
    // the list, and abort on invalid data instead of overwriting it as empty.
    private suspend inline fun <reified T> update(key: String, edit: (List<T>) -> List<T>) = lock.withLock {
        preferences.refresh()
        val current = decode<T>(preferences.snapshot.value.preferences[key])
        preferences.set(key, FerrotuneJson.encodeToJsonElement(edit(current)))
    }

    suspend fun toggle(pin: LibraryPin) = update<LibraryPin>(pinsKey) { it.togglePin(pin) }

    suspend fun save(view: SavedLibraryView) = update<SavedLibraryView>(viewsKey) { current ->
        require(current.none { it.scope == view.scope && it.name.equals(view.name, ignoreCase = true) }) {
            "Choose a different name"
        }
        listOf(view) + current
    }

    suspend fun remove(view: SavedLibraryView) = update<SavedLibraryView>(viewsKey) { it - view }
}
