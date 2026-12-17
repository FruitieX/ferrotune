package com.ferrotune.core.actions

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.ferrotune.core.network.LibraryBookmarks
import com.ferrotune.core.network.LibraryPin
import com.ferrotune.core.network.SavedLibraryView
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.launch

@HiltViewModel
class LibraryBookmarksViewModel @Inject constructor(
    private val bookmarks: LibraryBookmarks,
    private val messages: UserMessages,
) : ViewModel() {
    val pins = bookmarks.pins
    val views = bookmarks.views

    init {
        viewModelScope.launch { runCatching { bookmarks.load() } }
    }

    private fun update(action: suspend () -> Unit) {
        viewModelScope.launch {
            runCatching { action() }.onFailure { messages.failure("Could not update library shortcuts", it) }
        }
    }

    fun toggle(pin: LibraryPin) = update { bookmarks.toggle(pin) }
    fun save(view: SavedLibraryView) = update { bookmarks.save(view) }
    fun remove(view: SavedLibraryView) = update { bookmarks.remove(view) }
}
