package com.ferrotune.feature.player

import com.ferrotune.core.network.generated.LyricLine
import com.ferrotune.core.network.generated.LyricsSource
import org.junit.Assert.assertEquals
import org.junit.Test

class LyricsTest {
    private val lines = listOf(125L, 1900L, 1900L, 4000L).map { LyricLine(it, "Sample") }

    @Test fun exactBoundariesRepeatsAndBackwardSeeks() {
        assertEquals(-1, activeLyric(emptyList(), 9000))
        assertEquals(-1, activeLyric(lines, 124))
        assertEquals(0, activeLyric(lines, 125))
        assertEquals(2, activeLyric(lines, 1900))
        assertEquals(3, activeLyric(lines, 9000))
        assertEquals(0, activeLyric(lines, 1899))
    }

    @Test fun timedSourcesComeFirstWithoutLosingServerPriority() {
        val plain = LyricsSource("embedded", "Sample", emptyList())
        val timed = LyricsSource("lrc", "Sample", lines)
        assertEquals(1, preferredLyrics(listOf(plain, timed, timed)))
        assertEquals(0, preferredLyrics(listOf(plain)))
    }
}
