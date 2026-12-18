package com.ferrotune.feature.playlists.data

import com.ferrotune.core.actions.SongFlags
import com.ferrotune.core.actions.SongLikes
import com.ferrotune.core.network.defaultSortDirection
import com.ferrotune.core.network.generated.SmartPlaylistConditionApi
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class SharedEditorContractTest {
    private val cases = Json.parseToJsonElement(requireNotNull(javaClass.getResourceAsStream("/contracts.json"))
        .bufferedReader().use { it.readText() }).jsonObject

    @Test
    fun sortDirections() {
        for (row in cases.getValue("sorts").jsonArray.map { it.jsonObject }) {
            assertEquals(row.toString(), row.getValue("direction").jsonPrimitive.content,
                defaultSortDirection(row.getValue("field").jsonPrimitive.content))
        }
    }

    @Test
    fun likeWindow() {
        val flags = SongFlags(true, likes = SongLikes(1, 1000L))
        for (row in cases.getValue("likes").jsonArray.map { it.jsonObject }) {
            assertEquals(row.toString(), row.getValue("undo").jsonPrimitive.boolean,
                flags.isRecentlyLiked(1000L + row.getValue("ageMs").jsonPrimitive.long))
        }
    }

    @Test
    fun editorRulesAreSelectableAndRoundTrip() {
        val fields = ruleFields(emptyList(), emptyList(), emptyList())
        for (row in cases.getValue("rules").jsonArray) {
            val rule = Json.decodeFromJsonElement<SmartPlaylistConditionApi>(row)
            val field = requireNotNull(fields.fieldByName(rule.field))
            assertTrue(row.toString(), operatorsFor(field.type).any { it.value == rule.operator })
            assertEquals(rule, rule.toDraft(1).toApiCondition(fields))
        }
    }
}
