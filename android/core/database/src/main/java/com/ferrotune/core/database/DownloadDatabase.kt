package com.ferrotune.core.database

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import javax.inject.Singleton

@Database(
    entities = [
        DownloadedSongEntity::class,
        DownloadedContainerEntity::class,
        DownloadedContainerSongEntity::class,
    ],
    version = 2,
    exportSchema = false,
)
abstract class DownloadDatabase : RoomDatabase() {
    abstract fun downloadDao(): DownloadDao

    companion object {
        const val NAME = "ferrotune-downloads.db"
    }
}

@Module
@InstallIn(SingletonComponent::class)
object DownloadDatabaseModule {
    @Provides
    @Singleton
    fun provideDownloadDatabase(@ApplicationContext context: Context): DownloadDatabase =
        openDownloads(context, DownloadDatabase.NAME)

    internal fun openDownloads(context: Context, name: String): DownloadDatabase =
        Room.databaseBuilder(context, DownloadDatabase::class.java, name)
            .addMigrations(androidx.room.migration.Migration(1, 2) { db ->
                db.execSQL("ALTER TABLE downloaded_songs ADD COLUMN autoOwner TEXT")
                db.execSQL("ALTER TABLE downloaded_songs ADD COLUMN autoRank INTEGER")
                db.execSQL("ALTER TABLE downloaded_songs ADD COLUMN autoBytes INTEGER")
                db.execSQL("ALTER TABLE downloaded_songs ADD COLUMN autoBudget INTEGER")
            })
            .build()

    @Provides
    fun provideDownloadDao(database: DownloadDatabase): DownloadDao = database.downloadDao()
}
