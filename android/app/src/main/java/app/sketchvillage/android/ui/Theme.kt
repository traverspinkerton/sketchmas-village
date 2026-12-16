package app.sketchvillage.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.Typography
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.sketchvillage.android.R

/** Web palette (src/style.css :root). */
object Sv {
    val Ink = Color(0xFF2A2C48)
    val InkSoft = Color(0xFF5B5E82)
    val Cream = Color(0xFFFFFAF4)
    val Berry = Color(0xFFE63946)
    val BerryDeep = Color(0xFFB8243A)
    val Pine = Color(0xFF2F7D5B)
    val PineDeep = Color(0xFF1D5A40)
    val Gold = Color(0xFFFFD54A)
    val Frost = Color(0xD1FFFFFF)
    val Line = Color(0xFFE6E2F0)
}

@OptIn(androidx.compose.ui.text.ExperimentalTextApi::class)
private fun fredoka(weight: Int) = Font(
    R.font.fredoka,
    weight = FontWeight(weight),
    variationSettings = FontVariation.Settings(FontVariation.weight(weight)),
)

val Fredoka = FontFamily(fredoka(400), fredoka(500), fredoka(600), fredoka(700))

@Composable
fun SvTheme(content: @Composable () -> Unit) {
    val base = Typography()
    val t = TextStyle(fontFamily = Fredoka, color = Sv.Ink)
    MaterialTheme(
        colorScheme = lightColorScheme(primary = Sv.Pine, secondary = Sv.Berry, onSurface = Sv.Ink, surface = Sv.Cream, background = Sv.Cream),
        typography = Typography(
            displayLarge = base.displayLarge.merge(t), displayMedium = base.displayMedium.merge(t), displaySmall = base.displaySmall.merge(t),
            headlineLarge = base.headlineLarge.merge(t), headlineMedium = base.headlineMedium.merge(t), headlineSmall = base.headlineSmall.merge(t),
            titleLarge = base.titleLarge.merge(t), titleMedium = base.titleMedium.merge(t), titleSmall = base.titleSmall.merge(t),
            bodyLarge = base.bodyLarge.merge(t), bodyMedium = base.bodyMedium.merge(t), bodySmall = base.bodySmall.merge(t),
            labelLarge = base.labelLarge.merge(t), labelMedium = base.labelMedium.merge(t), labelSmall = base.labelSmall.merge(t),
        ),
        content = content,
    )
}

fun svText(size: Int, weight: Int = 500, color: Color = Sv.Ink) =
    TextStyle(fontFamily = Fredoka, fontSize = size.sp, fontWeight = FontWeight(weight), color = color)

/** The web's chunky "big-btn": a pill with a solid drop edge that presses down. */
@Composable
fun BigButton(
    text: String,
    modifier: Modifier = Modifier,
    color: Color = Sv.Pine,
    edge: Color = Sv.PineDeep,
    textColor: Color = Color.White,
    fontSize: Int = 19,
    enabled: Boolean = true,
    padding: PaddingValues = PaddingValues(horizontal = 30.dp, vertical = 14.dp),
    onClick: () -> Unit,
) {
    val src = remember { MutableInteractionSource() }
    val pressed by src.collectIsPressedAsState()
    val drop: Dp = if (pressed) 2.dp else 6.dp
    Box(
        modifier
            .alpha(if (enabled) 1f else 0.45f)
            .padding(top = 6.dp - drop)
            .background(edge, RoundedCornerShape(999.dp))
            .padding(bottom = drop)
            .clip(RoundedCornerShape(999.dp))
            .background(color)
            .clickable(interactionSource = src, indication = null, enabled = enabled, onClick = onClick)
            .padding(padding),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = svText(fontSize, 600, textColor))
    }
}

@Composable
fun GhostButton(text: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Box(
        modifier.heightIn(min = 48.dp)
            .clip(RoundedCornerShape(999.dp))
            .background(Color.White)
            .border(2.dp, Sv.Line, RoundedCornerShape(999.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        contentAlignment = Alignment.Center,
    ) { Text(text, style = svText(15, 500)) }
}

/** Frosted HUD pill (".pill"). */
@Composable
fun Pill(modifier: Modifier = Modifier, selected: Boolean = false, onClick: () -> Unit, content: @Composable () -> Unit) {
    Row(
        modifier
            .shadow(8.dp, RoundedCornerShape(999.dp), ambientColor = Sv.Ink, spotColor = Sv.Ink)
            .clip(RoundedCornerShape(999.dp))
            .background(if (selected) Sv.Pine else Sv.Frost)
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) { content() }
}

fun Modifier.card(shape: Shape = RoundedCornerShape(32.dp), bg: Color = Sv.Cream): Modifier =
    this.shadow(24.dp, shape, ambientColor = Sv.Ink, spotColor = Sv.Ink)
        .background(Color.White, shape)
        .padding(4.dp)
        .background(bg, shape)

val WelcomeScrim = Brush.radialGradient(listOf(Color(0x8CFFF0F7), Color(0x8C6F8FD8)))
