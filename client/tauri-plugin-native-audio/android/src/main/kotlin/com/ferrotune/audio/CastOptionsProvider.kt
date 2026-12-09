package com.ferrotune.audio

import android.content.Context
import com.google.android.gms.cast.framework.CastOptions
import com.google.android.gms.cast.framework.OptionsProvider
import com.google.android.gms.cast.framework.SessionProvider
import com.google.android.gms.cast.framework.media.CastMediaOptions
import com.google.android.gms.cast.framework.media.MediaIntentReceiver
import com.google.android.gms.cast.framework.media.NotificationOptions

/** Ferrotune's own Cast receiver (`cast-receiver/`, served from GitHub Pages). */
private const val FERROTUNE_CAST_RECEIVER_APP_ID = "3C15F5ED"

class CastOptionsProvider : OptionsProvider {
    override fun getCastOptions(context: Context): CastOptions {
        val notificationActions = listOf(
            MediaIntentReceiver.ACTION_SKIP_PREV,
            MediaIntentReceiver.ACTION_TOGGLE_PLAYBACK,
            MediaIntentReceiver.ACTION_SKIP_NEXT,
            MediaIntentReceiver.ACTION_STOP_CASTING,
        )

        return CastOptions.Builder()
            .setReceiverApplicationId(FERROTUNE_CAST_RECEIVER_APP_ID)
            .setCastMediaOptions(
                CastMediaOptions.Builder()
                    .setNotificationOptions(
                        NotificationOptions.Builder()
                            .setActions(notificationActions, intArrayOf(0, 1, 2))
                            .build()
                    )
                    .build()
            )
            .build()
    }

    override fun getAdditionalSessionProviders(context: Context): List<SessionProvider>? = null
}