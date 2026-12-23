package org.nostrocket.hypergolic.signercore;

import android.content.Context;
import android.content.res.ColorStateList;
import android.content.res.TypedArray;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Build;
import android.view.Gravity;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/** The shell's look, taken from the dialog theme so light and dark follow the app. */
final class NativeReviewStyle {
  final Context context;
  final int surface, raised, border;
  private final int primary, secondary, accent, onAccent;

  NativeReviewStyle(Context context) {
    this.context = context;
    surface = color(android.R.attr.colorBackground);
    primary = color(android.R.attr.textColorPrimary);
    secondary = color(android.R.attr.textColorSecondary);
    accent = color(android.R.attr.colorAccent);
    onAccent = Color.luminance(accent) > 0.35f ? 0xFF18110B : Color.WHITE;
    raised = mix(0.07f);
    border = mix(0.35f);
  }
  private int color(int attribute) {
    TypedArray values = context.obtainStyledAttributes(new int[]{attribute});
    try { return values.getColor(0, Color.GRAY); } finally { values.recycle(); }
  }
  private int mix(float amount) {
    float keep = 1 - amount;
    return Color.rgb(Math.round(Color.red(surface) * keep + Color.red(primary) * amount),
      Math.round(Color.green(surface) * keep + Color.green(primary) * amount),
      Math.round(Color.blue(surface) * keep + Color.blue(primary) * amount));
  }
  int dp(int value) { return Math.round(value * context.getResources().getDisplayMetrics().density); }

  LinearLayout column(int gap) {
    LinearLayout column = new LinearLayout(context);
    column.setOrientation(LinearLayout.VERTICAL);
    GradientDrawable space = new GradientDrawable();
    space.setSize(1, dp(gap));
    column.setDividerDrawable(space);
    column.setShowDividers(LinearLayout.SHOW_DIVIDER_MIDDLE);
    return column;
  }
  LinearLayout card(int outline) {
    LinearLayout card = column(6);
    card.setBackground(shape(raised, outline, 12));
    card.setPadding(dp(14), dp(14), dp(14), dp(14));
    return card;
  }
  GradientDrawable shape(int fill, int outline, int radius) {
    GradientDrawable shape = new GradientDrawable();
    shape.setColor(fill);
    shape.setCornerRadius(dp(radius));
    if (outline != 0) shape.setStroke(dp(1), outline);
    return shape;
  }
  int attention() { return accent; }

  TextView text(String value, int size, boolean muted) {
    TextView text = new TextView(context);
    text.setText(value); text.setTextSize(size); text.setTextColor(muted ? secondary : primary);
    text.setLineSpacing(0, 1.15f);
    return text;
  }
  TextView strong(String value, int size) {
    TextView text = text(value, size, false);
    text.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
    return text;
  }
  TextView heading(String value, int size) {
    TextView heading = strong(value, size);
    if (Build.VERSION.SDK_INT >= 28) heading.setAccessibilityHeading(true);
    return heading;
  }
  TextView exact() {
    TextView text = text("", 13, false);
    text.setTypeface(Typeface.MONOSPACE);
    return text;
  }

  Button link(String label, Runnable action) {
    Button button = button(label, action);
    button.setTextColor(enabled(accent));
    button.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
    button.setBackground(new RippleDrawable(ColorStateList.valueOf(border), null, new android.graphics.drawable.ColorDrawable(Color.WHITE)));
    button.setPadding(0, dp(8), 0, dp(8));
    return button;
  }
  Button outlined(String label, Runnable action) {
    Button button = button(label, action);
    button.setTextColor(enabled(primary));
    button.setBackground(new RippleDrawable(ColorStateList.valueOf(border), shape(surface, border, 12), null));
    return button;
  }
  Button filled(String label, Runnable action) {
    Button button = button(label, action);
    button.setTextSize(16);
    button.setMinHeight(dp(56));
    button.setTextColor(enabled(onAccent));
    GradientDrawable fill = shape(accent, 0, 12);
    fill.setColor(enabled(accent));
    button.setBackground(new RippleDrawable(ColorStateList.valueOf(border), fill, null));
    return button;
  }
  private Button button(String label, Runnable action) {
    Button button = new Button(context);
    button.setText(label); button.setAllCaps(false); button.setTextSize(15);
    button.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
    button.setMinHeight(dp(48)); button.setMinimumHeight(dp(48)); button.setMinWidth(0); button.setMinimumWidth(0);
    button.setPadding(dp(12), dp(10), dp(12), dp(10));
    button.setStateListAnimator(null);
    button.setOnClickListener(view -> action.run());
    return button;
  }
  private static ColorStateList enabled(int color) {
    return new ColorStateList(new int[][]{{-android.R.attr.state_enabled}, {}},
      new int[]{Color.argb(110, Color.red(color), Color.green(color), Color.blue(color)), color});
  }
  static LinearLayout.LayoutParams share() { return new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1); }
}
