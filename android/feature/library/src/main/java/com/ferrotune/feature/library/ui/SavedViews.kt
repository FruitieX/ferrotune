package com.ferrotune.feature.library.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ferrotune.core.actions.LibraryBookmarksViewModel
import com.ferrotune.core.network.SavedLibraryView
import com.ferrotune.feature.library.data.LibraryFilters
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement

// Never silently broaden a web search by dropping unsupported rules.
internal fun SavedLibraryView.nativeFilters(): LibraryFilters? =
    runCatching { Json.decodeFromJsonElement<LibraryFilters>(filters) }.getOrNull()

@Composable
internal fun SavedViews(
    query: String,
    scope: FilterScope? = null,
    filters: LibraryFilters = LibraryFilters.NONE,
    onApply: (String, LibraryFilters) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    val title = if (scope == null) "Saved searches" else "Saved filters"
    IconButton(onClick = { open = true }) {
        Icon(Icons.Filled.Bookmark, contentDescription = title)
    }
    if (!open) return
    val model: LibraryBookmarksViewModel = hiltViewModel()
    val all by model.views.collectAsStateWithLifecycle()
    val key = scope?.name?.lowercase() ?: "search"
    val views = all.filter { it.scope == key }
    var name by remember { mutableStateOf(query.trim().take(80)) }
    val duplicate = views.any { it.name.equals(name.trim(), ignoreCase = true) }
    val canSave = query.isNotBlank() || filters.isActive
    AlertDialog(
        onDismissRequest = { open = false },
        title = { Text(title) },
        confirmButton = { TextButton(onClick = { open = false }) { Text("Close") } },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (canSave) {
                    OutlinedTextField(
                        value = name,
                        onValueChange = { name = it.take(80) },
                        label = { Text("Name") },
                        singleLine = true,
                        isError = duplicate,
                    )
                    if (duplicate) Text("Choose a different name")
                    TextButton(
                        enabled = name.isNotBlank() && !duplicate,
                        onClick = {
                            model.save(SavedLibraryView(key, name.trim(), query.trim(), JsonObject(filters.toQueueFilters())))
                            name = ""
                        },
                    ) { Text("Save") }
                } else {
                    Text("Enter a search term or apply a filter to save it here.")
                }
                views.forEach { view ->
                    val saved = view.nativeFilters()
                    val supported = saved != null
                    Row {
                        TextButton(
                            modifier = Modifier.weight(1f),
                            enabled = supported,
                            onClick = { onApply(view.query, requireNotNull(saved)); open = false },
                        ) { Text(if (supported) view.name else "${view.name} (web only)") }
                        if (supported && saved?.isActive == true && view.query != query) {
                            TextButton(onClick = { onApply(query, saved); open = false }) { Text("Filters only") }
                        }
                        IconButton(onClick = { model.remove(view) }) {
                            Icon(Icons.Filled.Delete, contentDescription = "Delete ${view.name}")
                        }
                    }
                }
            }
        },
    )
}
