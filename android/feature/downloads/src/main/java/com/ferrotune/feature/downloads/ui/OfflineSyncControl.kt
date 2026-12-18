package com.ferrotune.feature.downloads.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.ferrotune.feature.downloads.data.OfflinePlaylist
import com.ferrotune.feature.downloads.data.OfflinePolicy
import com.ferrotune.feature.downloads.data.OfflineSync
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.launch

@HiltViewModel
class OfflineSyncViewModel @Inject constructor(private val sync: OfflineSync) : ViewModel() {
    var owner by mutableStateOf<String?>(null)
        private set
    var policy by mutableStateOf(OfflinePolicy())
        private set
    var playlists by mutableStateOf<List<OfflinePlaylist>?>(null)
        private set
    var status by mutableStateOf<String?>(null)
        private set
    var loadingError by mutableStateOf(false)
        private set
    var syncing by mutableStateOf(false)
        private set
    var open by mutableStateOf(false)
        private set

    init {
        viewModelScope.launch {
            runCatching {
                owner = sync.owner()
                policy = sync.policy(checkNotNull(owner))
            }.onFailure { status = "Couldn’t load automatic download settings" }
        }
    }

    fun edit() {
        open = true
        loadingError = false
        playlists = null
        viewModelScope.launch {
            runCatching { sync.playlists() }
                .onSuccess { playlists = it }
                .onFailure { loadingError = true }
        }
    }

    fun close() { open = false }

    fun disable() {
        owner?.let { sync.save(it, OfflinePolicy()) }
        policy = OfflinePolicy()
        status = null
    }

    fun apply(next: OfflinePolicy) {
        close()
        val account = owner ?: return
        viewModelScope.launch {
            syncing = true
            status = "Syncing…"
            runCatching {
                check(account == sync.owner())
                sync.save(account, next)
                policy = next
                sync.run(account, background = false)
            }.onSuccess {
                status = if (next.enabled) "Updated download queue" else null
            }.onFailure {
                status = "Sync failed. Open automatic downloads to retry."
            }
            syncing = false
        }
    }
}

@Composable
internal fun OfflineSyncControl(model: OfflineSyncViewModel) {
    Column(Modifier.padding(horizontal = 16.dp)) {
        TextButton(onClick = model::edit, enabled = !model.syncing && model.owner != null) {
            Text("Automatic downloads · " + if (model.policy.enabled) "${model.policy.budgetMiB} MiB" else "Off")
        }
        model.status?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
    }
}

@Composable
internal fun OfflineSyncDialog(model: OfflineSyncViewModel) {
    if (!model.open) return
    var draft by remember { mutableStateOf(model.policy) }
    var budgetOpen by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = model::close,
        title = { Text("Automatic downloads") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(
                    "Refreshes about every 6 hours on unmetered networks. Manual downloads are always kept outside this limit.",
                    style = MaterialTheme.typography.bodySmall,
                )
                TextButton(onClick = { budgetOpen = true }) { Text("Storage limit · ${draft.budgetMiB} MiB") }
                DropdownMenu(expanded = budgetOpen, onDismissRequest = { budgetOpen = false }) {
                    for (size in listOf(128, 256, 512, 1024, 2048, 4096, 8192, 16384)) {
                        DropdownMenuItem(text = { Text("$size MiB") }, onClick = {
                            draft = draft.copy(budgetMiB = size)
                            budgetOpen = false
                        })
                    }
                }
                Text(
                    "Priority follows playlist selection order, then favorites, recent plays and discovery. Songs that don’t fit are skipped. Deselect to remove automatic copies.",
                    style = MaterialTheme.typography.bodySmall,
                )
                Option("Favorite songs", draft.favorites) { draft = draft.copy(favorites = it) }
                Option("Last 50 plays", draft.recents) { draft = draft.copy(recents = it) }
                Option("Daily discovery · 30 songs", draft.discovery) { draft = draft.copy(discovery = it) }
                Text("Playlists", style = MaterialTheme.typography.titleSmall)
                val selected = draft.playlists
                val options = (selected + model.playlists.orEmpty()).distinctBy { it.key }
                for (playlist in options) {
                    val rank = selected.indexOf(playlist)
                    val label = (if (rank >= 0) "${rank + 1}. " else "") + playlist.name +
                        if (playlist.smart) " · Smart" else ""
                    Option(label, rank >= 0) {
                        draft = draft.copy(playlists = if (it) selected + playlist else selected - playlist)
                    }
                }
                when {
                    model.loadingError -> TextButton(onClick = model::edit) { Text("Retry loading playlists") }
                    model.playlists == null -> Text("Loading playlists…")
                    options.isEmpty() -> Text("No playlists yet")
                }
                if (draft.enabled) TextButton(onClick = { draft = OfflinePolicy() }) { Text("Deselect all") }
            }
        },
        confirmButton = {
            TextButton(onClick = { model.apply(draft) }) {
                Text(if (draft.enabled) "Save & sync now" else "Turn off")
            }
        },
        dismissButton = { TextButton(onClick = model::close) { Text("Cancel") } },
    )
}

@Composable
private fun Option(label: String, checked: Boolean, change: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().toggleable(checked, role = Role.Checkbox, onValueChange = change).padding(vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Checkbox(checked, onCheckedChange = null)
        Text(label, Modifier.padding(start = 12.dp))
    }
}
