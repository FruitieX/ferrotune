package com.ferrotune.core.media

import org.junit.Assert.assertEquals
import org.junit.Test

class PlaybackInfoTest {
    @Test fun unknownLengthIsNeverReportedAsComplete() {
        assertEquals("Empty", cacheLabel(0, -1))
        assertEquals("2 KiB cached", cacheLabel(1025, -1))
        assertEquals("1 KiB cached", cacheLabel(23, 100))
        assertEquals("Complete", cacheLabel(100, 100))
    }

    @Test fun labelsReflectDecoderInput() {
        assertEquals("MP3", codecLabel("audio/mpeg"))
        assertEquals("AAC", codecLabel("audio/mp4a-latm"))
        assertEquals("OPUS", codecLabel("audio/opus"))
        assertEquals(null, codecLabel(null))
    }
}
