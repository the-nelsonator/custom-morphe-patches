package app.nelsonator.patches.twitter.layout.video

import app.morphe.patcher.extensions.InstructionExtensions.addInstructions
import app.morphe.patcher.patch.bytecodePatch
import app.nelsonator.patches.shared.Constants.COMPATIBILITY_X

@Suppress("unused")
val disableImmersiveVideoZoomPatch = bytecodePatch(
    name = "Disable immersive video auto-zoom",
    description = "Shows portrait videos in the full-screen viewer fitted to the screen " +
        "instead of automatically zooming in and cropping the edges. Pinch to zoom is unaffected.",
    default = true
) {
    compatibleWith(COMPATIBILITY_X)

    execute {
        ImmersiveVideoScaleModeFingerprint.method.apply {
            // The scale-mode enum is obfuscated; its constant names (Zoom, Fill, FixedWidth, Fit) are not.
            val scaleModeType = returnType
            addInstructions(
                0,
                """
                    sget-object v0, $scaleModeType->Fit:$scaleModeType
                    return-object v0
                """
            )
        }
    }
}
