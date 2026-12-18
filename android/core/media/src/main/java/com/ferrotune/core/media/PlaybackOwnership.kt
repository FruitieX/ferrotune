package com.ferrotune.core.media

import com.ferrotune.core.media.cast.CAST_CLIENT_NAME

/** Main-thread owner transitions. An explicit handoff ends any old local claim grace. */
internal class PlaybackOwnership(private val onLoss: () -> Unit) {
    // A fresh local play may claim ownership before the initial server snapshot.
    var local = true
        private set
    var id: String? = null
        private set
    var name: String? = null
        private set
    var claimedAt: Long? = null
        private set
    var remote: RemotePlayback? = null

    val isCast get() = name == CAST_CLIENT_NAME || id?.startsWith("$CAST_CLIENT_NAME:") == true

    fun applyOwner(owner: String?, displayName: String?, isLocal: Boolean) {
        if (isLocal || owner == null || owner != id) remote = null
        id = owner
        name = displayName
        local = isLocal
        if (!local) {
            claimedAt = null
            onLoss()
        }
    }

    fun claim(clientId: String?, now: Long) {
        applyOwner(clientId, "ferrotune-mobile", true)
        claimedAt = now
    }

    fun reset() = applyOwner(null, null, false)

    fun takeOver(clientId: String?) {
        val label = if (clientId?.startsWith("$CAST_CLIENT_NAME:") == true) CAST_CLIENT_NAME else name.takeIf { clientId == id }
        applyOwner(clientId, label, false)
    }

    fun ignoreSnapshot(isLocal: Boolean, now: Long, resume: Boolean): Boolean =
        !isLocal && OwnershipClaimGuard.shouldIgnoreNonOwnerSnapshot(now, claimedAt, resume, 10_000L)
}
