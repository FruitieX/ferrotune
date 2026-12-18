package com.ferrotune.core.media

import androidx.media3.common.Player
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlaybackResumeLogicTest {
    @Test
    fun onlyOwnerAtTheActualEndCanExtend() {
        assertTrue(PlaybackResumeLogic.canExtend(3, 4, "off", true))
        assertFalse(PlaybackResumeLogic.canExtend(2, 4, "off", true))
        assertFalse(PlaybackResumeLogic.canExtend(3, 4, "one", true))
        assertFalse(PlaybackResumeLogic.canExtend(3, 4, "all", true))
        assertFalse(PlaybackResumeLogic.canExtend(3, 4, "off", false))
    }

    @Test
    fun requiresReprepareForEndedAndIdle() {
        assertTrue(PlaybackResumeLogic.requiresReprepareToResume(Player.STATE_ENDED))
        assertTrue(PlaybackResumeLogic.requiresReprepareToResume(Player.STATE_IDLE))
    }

    @Test
    fun resumableStatesDoNotRequireReprepare() {
        assertFalse(PlaybackResumeLogic.requiresReprepareToResume(Player.STATE_READY))
        assertFalse(PlaybackResumeLogic.requiresReprepareToResume(Player.STATE_BUFFERING))
    }

    @Test
    fun onlyEndedResetsToItemStart() {
        assertTrue(PlaybackResumeLogic.shouldResetToItemStartBeforeReprepare(Player.STATE_ENDED))
        assertFalse(PlaybackResumeLogic.shouldResetToItemStartBeforeReprepare(Player.STATE_IDLE))
        assertFalse(PlaybackResumeLogic.shouldResetToItemStartBeforeReprepare(Player.STATE_READY))
        assertFalse(PlaybackResumeLogic.shouldResetToItemStartBeforeReprepare(Player.STATE_BUFFERING))
    }
}
