package com.ferrotune.feature.home.ui

import android.app.DatePickerDialog
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.ferrotune.core.designsystem.components.SectionCard
import com.ferrotune.core.designsystem.components.formatClockDuration
import com.ferrotune.core.designsystem.components.formatCount
import com.ferrotune.core.network.generated.InsightDay
import com.ferrotune.core.network.generated.InsightTotals
import com.ferrotune.core.network.generated.InsightTrend
import java.util.Calendar
import java.util.GregorianCalendar
import java.util.Locale
import java.util.TimeZone
import kotlin.math.roundToInt

data class InsightRanges(val from: String, val to: String, val compareFrom: String, val compareTo: String) {
    val ordered get() = from <= to && compareFrom <= compareTo
    fun params() = mapOf("from" to from, "to" to to, "compareFrom" to compareFrom, "compareTo" to compareTo)
}

private fun date(year: Int, month: Int, day: Int) = "%04d-%02d-%02d".format(Locale.US, year, month, day)

private fun firstDay(year: Int, month: Int) = GregorianCalendar(TimeZone.getTimeZone("UTC")).apply {
    clear()
    set(year, month - 1, 1)
}

private fun Calendar.iso() = date(get(Calendar.YEAR), get(Calendar.MONTH) + 1, get(Calendar.DAY_OF_MONTH))

internal fun ReviewPeriod.ranges(): InsightRanges {
    val start = month ?: 1
    val span = if (month == null) 12 else 1
    fun offset(months: Int, day: Int) = firstDay(year, start + months).apply { add(Calendar.DATE, day) }.iso()
    return InsightRanges(offset(0, 0), offset(span, -1), offset(-span, 0), offset(0, -1))
}

private fun time(seconds: Long) = formatClockDuration(seconds * 1000)
internal fun insightRate(count: Long, total: Long) =
    if (total == 0L) "—" else "${(count * 100.0 / total).roundToInt()}%"

private fun InsightTotals.metrics() = listOf(
    "Listening time" to time(seconds),
    "Sessions" to sessions.toString(),
    "New songs" to "$discoveries / $songs",
    "Discovery" to insightRate(discoveries.toLong(), songs.toLong()),
    "Skipped" to insightRate(skips, sessions),
    "Completed" to insightRate(completions, sessions),
)

@Composable
internal fun ListeningInsightsCard(
    state: ReviewUiState,
    compare: (InsightRanges) -> Unit,
    select: (ReviewPeriod) -> Unit,
) {
    val ranges = state.ranges ?: return
    var draft by remember(ranges) { mutableStateOf(ranges) }
    SectionCard(
        icon = Icons.Filled.CalendarMonth,
        title = "Listening insights",
        description = "Compare inclusive dates in UTC. Top picks follow the review period.",
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                DateButton("From", draft.from, Modifier.weight(1f)) { draft = draft.copy(from = it) }
                DateButton("Through", draft.to, Modifier.weight(1f)) { draft = draft.copy(to = it) }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                DateButton("Compare from", draft.compareFrom, Modifier.weight(1f)) { draft = draft.copy(compareFrom = it) }
                DateButton("Compare through", draft.compareTo, Modifier.weight(1f)) { draft = draft.copy(compareTo = it) }
            }
            if (!draft.ordered) Text("End dates must be on or after start dates.", color = MaterialTheme.colorScheme.error)
            Row {
                Button(enabled = draft.ordered, onClick = { compare(draft) }) { Text("Compare") }
                TextButton(onClick = {
                    state.current?.let {
                        draft = it.ranges()
                        compare(draft)
                    }
                }) { Text("Reset") }
            }
            if (draft != ranges) Text("Compare to update these results.", style = MaterialTheme.typography.bodySmall)
            val data = state.insights
            if (data == null) {
                if (state.insightError != null) {
                    Text(state.insightError)
                    TextButton(onClick = { compare(ranges) }) { Text("Retry insights") }
                } else Text("Loading insights…")
                return@Column
            }
            val previous = data.comparison.metrics()
            data.current.metrics().forEachIndexed { index, (label, value) ->
                Row {
                    Text(label, Modifier.weight(1f))
                    Text("$value vs ${previous[index].second}")
                }
            }
            Text(
                "Discovery counts unique songs first heard in the range. Completion requires 90% played without skipping.",
                style = MaterialTheme.typography.bodySmall,
            )
            if (data.current.sessions == 0L) Text("No listening sessions in this range. Try different dates.")
            else ListeningCalendar(data.calendar, ranges, state.current, select)
            TrendBars("Artist trends", data.artists)
            TrendBars("Genre trends", data.genres)
        }
    }
}

@Composable
private fun DateButton(label: String, value: String, modifier: Modifier, change: (String) -> Unit) {
    val context = LocalContext.current
    OutlinedButton(modifier = modifier, onClick = {
        val (year, month, day) = value.split("-").map(String::toInt)
        DatePickerDialog(context, { _, y, m, d -> change(date(y, m + 1, d)) }, year, month - 1, day).show()
    }) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(label, style = MaterialTheme.typography.labelSmall)
            Text(value)
        }
    }
}

@Composable
private fun ListeningCalendar(
    days: List<InsightDay>,
    ranges: InsightRanges,
    current: ReviewPeriod?,
    select: (ReviewPeriod) -> Unit,
) {
    var month by remember(ranges) { mutableStateOf((days.lastOrNull()?.date ?: ranges.from).take(7)) }
    var selected by remember(month) { mutableStateOf<InsightDay?>(null) }
    val byDate = remember(days) { days.associateBy { it.date } }
    val peak = remember(days) { days.maxOfOrNull { it.seconds } ?: 1L }
    val (year, number) = month.split("-").map(String::toInt)
    val first = firstDay(year, number)
    val offset = (first.get(Calendar.DAY_OF_WEEK) + 5) % 7
    val length = first.getActualMaximum(Calendar.DAY_OF_MONTH)
    Row(verticalAlignment = Alignment.CenterVertically) {
        TextButton(enabled = month > ranges.from.take(7), onClick = { month = firstDay(year, number - 1).iso().take(7) }) { Text("‹") }
        Text("${monthName(number)} $year", Modifier.weight(1f), textAlign = TextAlign.Center)
        TextButton(enabled = month < ranges.to.take(7), onClick = { month = firstDay(year, number + 1).iso().take(7) }) { Text("›") }
    }
    Row {
        for (day in listOf("Mo", "Tu", "We", "Th", "Fr", "Sa", "Su")) {
            Text(day, Modifier.weight(1f), textAlign = TextAlign.Center, style = MaterialTheme.typography.labelSmall)
        }
    }
    for (week in 0 until (offset + length + 6) / 7) {
        Row(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
            for (column in 0..6) {
                val day = week * 7 + column - offset + 1
                val key = date(year, number, day)
                if (day !in 1..length || key !in ranges.from..ranges.to) {
                    Spacer(Modifier.weight(1f))
                    continue
                }
                val item = byDate[key]
                val color = MaterialTheme.colorScheme.primary.copy(alpha = if (item == null) 0.04f else 0.15f + 0.45f * item.seconds / peak)
                Text(
                    day.toString(),
                    Modifier.weight(1f).background(color, RoundedCornerShape(6.dp))
                        .semantics { contentDescription = key }
                        .clickable(enabled = item != null) { selected = item }.padding(vertical = 8.dp),
                    textAlign = TextAlign.Center,
                )
            }
        }
    }
    val period = ReviewPeriod(year, number)
    if (period != current) {
        TextButton(onClick = { select(period) }) { Text("Review this month’s top songs") }
    }
    Text(
        selected?.let { "${it.date} · ${formatCount(it.sessions.toInt(), "session")} · ${time(it.seconds)}" }
            ?: "${formatCount(days.size, "active day")} in range · Select a day",
        style = MaterialTheme.typography.bodySmall,
    )
}

@Composable
private fun TrendBars(title: String, rows: List<InsightTrend>) {
    if (rows.isEmpty()) return
    Text(title, style = MaterialTheme.typography.titleMedium)
    val peak = rows.maxOf { maxOf(it.seconds, it.previous) }.coerceAtLeast(1)
    rows.take(5).forEach { row ->
        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Row {
                Text(row.name, Modifier.weight(1f))
                Text("${time(row.seconds)} vs ${time(row.previous)}", style = MaterialTheme.typography.labelMedium)
            }
            Box(Modifier.fillMaxWidth(row.seconds.toFloat() / peak).height(5.dp).background(MaterialTheme.colorScheme.primary))
            Box(Modifier.fillMaxWidth(row.previous.toFloat() / peak).height(3.dp).background(MaterialTheme.colorScheme.outline))
        }
    }
}
