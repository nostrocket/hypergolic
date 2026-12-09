package org.nostrocket.hypergolic.signercore

import android.content.Context
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Build
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.ScrollView
import android.widget.TextView
import kotlin.math.roundToInt
import org.nostrocket.hypergolic.host.R as HostResources

internal class NativeLockScreen(context: Context, unlock: () -> Unit) : FrameLayout(context) {
  private val artwork = ImageView(context).apply {
    scaleType = ImageView.ScaleType.CENTER_CROP
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
  }
  private val title = TextView(context).apply {
    setText(R.string.hg_lock_title)
    isAllCaps = true
    gravity = Gravity.CENTER
    letterSpacing = 0.70f
    if (Build.VERSION.SDK_INT >= 28) isAccessibilityHeading = true
  }
  private val action = Button(context).apply {
    setText(R.string.hg_lock_action)
    isAllCaps = false
    typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    letterSpacing = 0f
    gravity = Gravity.CENTER
    stateListAnimator = null
    backgroundTintList = null
    setOnClickListener { unlock() }
  }
  private val controls = ScrollView(context).apply {
    isFillViewport = true
    isVerticalScrollBarEnabled = false
    addView(LockControls(context, title, action))
  }

  init {
    addView(artwork)
    addView(controls)
    setOnApplyWindowInsetsListener { _, insets ->
      if (Build.VERSION.SDK_INT >= 30) {
        val safe = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
        controls.setPadding(safe.left, safe.top, safe.right, safe.bottom)
      } else {
        @Suppress("DEPRECATION")
        controls.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop,
          insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
      }
      insets
    }
    applyAppearance()
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    applyAppearance()
  }

  private fun applyAppearance() {
    setBackgroundColor(context.getColor(HostResources.color.hg_shell_background))
    artwork.setImageDrawable(context.getDrawable(R.drawable.hg_lock_horizon))
    title.setTextColor(context.getColor(HostResources.color.hg_shell_text))
    title.textSize = 24f
    action.textSize = 22f
    action.minimumHeight = context.dp(56)
    action.setPadding(context.dp(16), context.dp(10), context.dp(16), context.dp(10))
    val foreground = context.getColor(HostResources.color.hg_shell_on_accent)
    action.setTextColor(foreground)
    val fill = GradientDrawable().apply {
      cornerRadius = context.dp(14).toFloat()
      setColor(context.getColor(HostResources.color.hg_shell_accent))
    }
    val ripple = ColorStateList.valueOf((foreground and 0x00ffffff) or 0x33000000)
    action.background = RippleDrawable(ripple, fill, null)
  }
}

/** Scrolls when the two native text controls no longer fit the available height. */
private class LockControls(context: Context, private val title: TextView, private val action: Button) :
  ViewGroup(context) {
  init {
    addView(title)
    addView(action)
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    val width = MeasureSpec.getSize(widthMeasureSpec)
    val naturalHeight = MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
    title.measure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), naturalHeight)
    action.measure(MeasureSpec.makeMeasureSpec((width * 0.8f).roundToInt(), MeasureSpec.EXACTLY), naturalHeight)
    val minimum = title.measuredHeight + action.measuredHeight + context.dp(16)
    setMeasuredDimension(width, resolveSize(minimum, heightMeasureSpec))
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    val viewport = parent as ScrollView
    val actionTop = (viewport.height * 0.87f - viewport.paddingTop - action.measuredHeight / 2f).roundToInt()
      .coerceIn(title.measuredHeight + context.dp(16), height - action.measuredHeight)
    val titleCenter = if (viewport.height < width) 0.30f else 0.40f
    val titleTop = (viewport.height * titleCenter - viewport.paddingTop - title.measuredHeight / 2f).roundToInt()
      .coerceIn(0, actionTop - context.dp(16) - title.measuredHeight)
    title.layout(0, titleTop, width, titleTop + title.measuredHeight)
    val actionLeft = (width - action.measuredWidth) / 2
    action.layout(actionLeft, actionTop, actionLeft + action.measuredWidth, actionTop + action.measuredHeight)
  }
}

private fun Context.dp(value: Int) = (value * resources.displayMetrics.density).roundToInt()
