package com.ferrotune.core.database

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DownloadMigrationTest {
    @Test
    fun v1DownloadsStayManualAndKeepPlaylistMembership() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val name = "test-download-upgrade.db"
        context.deleteDatabase(name)
        try {
            context.openOrCreateDatabase(name, Context.MODE_PRIVATE, null).use { db ->
                db.execSQL(
                    """CREATE TABLE downloaded_songs (
                        songId TEXT NOT NULL PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL,
                        artistId TEXT NOT NULL, album TEXT, albumId TEXT, duration INTEGER NOT NULL,
                        track INTEGER, coverArtId TEXT, coverArtData TEXT, fileFormat TEXT, downloadedAt INTEGER NOT NULL)""",
                )
                db.execSQL(
                    """CREATE TABLE downloaded_containers (
                        containerId TEXT NOT NULL PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL,
                        coverArtId TEXT, downloadedAt INTEGER NOT NULL)""",
                )
                db.execSQL(
                    """CREATE TABLE downloaded_container_songs (
                        containerId TEXT NOT NULL, songId TEXT NOT NULL, position INTEGER NOT NULL,
                        PRIMARY KEY(containerId, songId),
                        FOREIGN KEY(containerId) REFERENCES downloaded_containers(containerId) ON DELETE CASCADE)""",
                )
                db.execSQL("CREATE INDEX index_downloaded_container_songs_songId ON downloaded_container_songs(songId)")
                db.execSQL("INSERT INTO downloaded_songs VALUES ('a','Song','Sam','s',NULL,NULL,60,NULL,NULL,NULL,NULL,1)")
                db.execSQL("INSERT INTO downloaded_containers VALUES ('p','playlist','Saved',NULL,1)")
                db.execSQL("INSERT INTO downloaded_container_songs VALUES ('p','a',0)")
                db.version = 1
            }
            val database = DownloadDatabaseModule.openDownloads(context, name)
            try {
                val dao = database.downloadDao()
                val manual = dao.songsOnce().single()
                assertNull(manual.autoOwner)
                val auto = manual.copy(songId = "b", autoOwner = "user", autoRank = 0, autoBytes = 10, autoBudget = 20)
                val group = DownloadedContainerEntity("automatic:user:f", "automatic", "Favorites", null, 2)
                val entries = listOf("a", "b").mapIndexed { index, id ->
                    DownloadedContainerSongEntity(group.containerId, id, index)
                }
                dao.replaceAutomatic("automatic:user:", emptyList(), listOf(auto), mapOf(group to entries))
                assertEquals(listOf("b"), dao.reservations().map { row -> row.songId })
                assertEquals(listOf("a", "b"), dao.containerSongIds(group.containerId))
                dao.replaceAutomatic("automatic:user:", listOf("b"), emptyList(), emptyMap())
                assertEquals(listOf(manual), dao.songsOnce())
                assertEquals(listOf("a"), dao.containerSongIds("p"))
            } finally {
                database.close()
            }
        } finally {
            context.deleteDatabase(name)
        }
    }
}
