package app.nelsonator.patches.twitter.layout.video

import app.morphe.patcher.Fingerprint
import app.morphe.patcher.literal
import app.morphe.patcher.methodCall
import com.android.tools.smali.dexlib2.AccessFlags

/**
 * Immersive (full-screen) video scale-mode resolver.
 *
 * Decompiled shape (12.43.0, com.x.video.tab):
 * ```
 * static VideoScaleMode resolve(Float aspect, int width, int height, int insetTop, int insetBottom) {
 *     ...
 *     int available = height - coerceAtLeast(insetTop, 0) - coerceAtLeast(insetBottom, 0);
 *     float screen = width / available;
 *     return Math.max(screen / aspect, aspect / screen) > 1.3f ? Fit : Zoom;
 * }
 * ```
 * Returning `Zoom` crops the video to fill the screen.
 */
object ImmersiveVideoScaleModeFingerprint : Fingerprint(
    accessFlags = listOf(AccessFlags.PUBLIC, AccessFlags.STATIC, AccessFlags.FINAL),
    returnType = "L",
    parameters = listOf("Ljava/lang/Float;", "I", "I", "I", "I"),
    filters = listOf(
        methodCall(
            definingClass = "Lkotlin/ranges/RangesKt;",
            name = "coerceAtLeast",
            parameters = listOf("I", "I"),
            returnType = "I"
        ),
        methodCall(
            definingClass = "Ljava/lang/Math;",
            name = "max",
            parameters = listOf("F", "F"),
            returnType = "F"
        ),
        literal(1.3f)
    )
)
