package com.ferrotune.music.navigation

import androidx.activity.BackEventCompat
import androidx.compose.animation.AnimatedContentScope
import androidx.compose.animation.EnterExitState
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.Easing
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.unit.dp
import androidx.navigation.NamedNavArgument
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import com.ferrotune.core.designsystem.components.LocalNavigationOrigins
import com.ferrotune.core.designsystem.components.NavigationOrigins
import com.ferrotune.core.designsystem.components.originTransform

internal fun defaultEnterTransition(): EnterTransition =
    fadeIn(tween(220)) + slideInHorizontally(tween(220)) { it / 14 }

internal fun defaultExitTransition(): ExitTransition =
    fadeOut(tween(180)) + slideOutHorizontally(tween(180)) { -it / 14 }

internal fun defaultPopEnterTransition(): EnterTransition =
    fadeIn(tween(220)) + slideInHorizontally(tween(220)) { -it / 14 }

internal fun defaultPopExitTransition(): ExitTransition =
    fadeOut(tween(180)) + slideOutHorizontally(tween(180)) { it / 14 }

/**
 * The back gesture seeks these transitions with the swipe: the screen being
 * left shrinks toward the swipe edge with rounded corners ([ScreenFrame]) and
 * fades in the second half, so it dissolves on release instead of vanishing
 * mid-shrink; the screen underneath brightens from a dim.
 */
private const val PREDICTIVE_BACK_MS = 320

/** Holds full opacity for the first half of the gesture, then fades out. */
private val LateFade = Easing { fraction -> ((fraction - 0.45f) / 0.55f).coerceIn(0f, 1f) }

internal fun predictivePopEnterTransition(): EnterTransition =
    fadeIn(tween(PREDICTIVE_BACK_MS, easing = LinearEasing), initialAlpha = 0.5f)

internal fun predictivePopExitTransition(swipeEdge: Int): ExitTransition {
    val spec = tween<Float>(PREDICTIVE_BACK_MS, easing = LinearEasing)
    val direction = if (swipeEdge == BackEventCompat.EDGE_RIGHT) -1 else 1
    return scaleOut(spec, targetScale = 0.88f) +
        slideOutHorizontally(tween(PREDICTIVE_BACK_MS, easing = LinearEasing)) { direction * it / 16 } +
        fadeOut(tween(PREDICTIVE_BACK_MS, easing = LateFade))
}

private val PredictiveBackCorner = 32.dp

/** Duration of the shrink into the tile a screen was opened from. */
internal const val ORIGIN_TRANSITION_MS = 380

/** Matches `MediaCard`'s 8dp card shape. */
private val OriginCorner = 8.dp

/** The screen underneath stays put (its tile is the target) and brightens. */
internal fun originPopEnterTransition(): EnterTransition =
    fadeIn(tween(ORIGIN_TRANSITION_MS, easing = LinearEasing), initialAlpha = 0.6f)

/**
 * Gives every destination an opaque background. A screen opened from a tile
 * ([NavigationOrigins]) shrinks back into that tile when it leaves, by back
 * gesture (seeked with the swipe) or button; the NavHost keeps it on screen
 * meanwhile ([ExitTransition.KeepUntilTransitionsFinished]). Other screens
 * round their corners as they leave, so a page dragged away by the back
 * gesture reads as a card over the screen underneath. (Ordinary exits fade out
 * within 180 ms, so the corners barely show there; the transition's seeking
 * flag is restricted API.)
 */
@Composable
private fun AnimatedContentScope.ScreenFrame(entry: NavBackStackEntry, content: @Composable () -> Unit) {
    val origins = LocalNavigationOrigins.current
    val origin = remember(entry.id) { origins?.claim(entry.id) }
    val exitProgress = transition.animateFloat(
        transitionSpec = {
            if (origin != null) tween(ORIGIN_TRANSITION_MS, easing = FastOutSlowInEasing) else tween(180, easing = LinearEasing)
        },
        label = "screenExitProgress",
    ) { state -> if (state == EnterExitState.PostExit) 1f else 0f }
    val background = MaterialTheme.colorScheme.background
    if (origin != null) {
        val frame = remember { FrameBounds() }
        val density = LocalDensity.current
        val peakCorner = with(density) { PredictiveBackCorner.toPx() }
        val originCorner = with(density) { OriginCorner.toPx() }
        Box(
            modifier = Modifier
                .fillMaxSize()
                .onGloballyPositioned { frame.bounds = it.boundsInRoot() }
                .graphicsLayer {
                    val bounds = frame.bounds
                    val progress = exitProgress.value
                    if (bounds == null || bounds.isEmpty || progress <= 0f) return@graphicsLayer
                    if (origins?.isPopping(entry.id) != true) return@graphicsLayer
                    val t = originTransform(bounds, origin, progress, peakCorner, originCorner)
                    transformOrigin = TransformOrigin(0f, 0f)
                    scaleX = t.scale
                    scaleY = t.scale
                    translationX = t.translationX
                    translationY = t.translationY
                    alpha = t.alpha
                    shape = TopClipShape(t.clipHeight, t.cornerRadius)
                    clip = true
                }
                .background(background),
        ) {
            content()
        }
    } else {
        // Corners round in over the first quarter of the exit.
        val shape = if (exitProgress.value > 0f) {
            RoundedCornerShape(PredictiveBackCorner * (exitProgress.value * 4f).coerceAtMost(1f))
        } else {
            RectangleShape
        }
        Box(
            modifier = Modifier
                .fillMaxSize()
                .clip(shape)
                .background(background),
        ) {
            content()
        }
    }
}

private class FrameBounds {
    var bounds: Rect? = null
}

/** A rounded rectangle of the layer's width and [height], from the top. */
private class TopClipShape(private val height: Float, private val radius: Float) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline =
        Outline.Rounded(
            RoundRect(0f, 0f, size.width, height.coerceAtMost(size.height), CornerRadius(radius)),
        )
}

/** [composable] wrapped in [ScreenFrame]. */
internal fun NavGraphBuilder.screen(
    route: String,
    arguments: List<NamedNavArgument> = emptyList(),
    content: @Composable AnimatedContentScope.(NavBackStackEntry) -> Unit,
) {
    composable(route, arguments) { entry ->
        ScreenFrame(entry) { content(entry) }
    }
}
