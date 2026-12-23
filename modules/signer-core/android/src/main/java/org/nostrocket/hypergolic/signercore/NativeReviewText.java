package org.nostrocket.hypergolic.signercore;

import android.icu.lang.UCharacter;
import android.icu.lang.UProperty;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.Locale;

/** Exact text in pages, so long content can always be read to its end. */
final class NativeReviewText extends LinearLayout {
  private static final int PAGE_SIZE = 4096;
  private final String text;
  private final boolean json;
  private final int count;
  private final TextView event;
  private final TextView label;
  private final Button previous;
  private final Button next;
  private int page;

  NativeReviewText(NativeReviewStyle style, String text, boolean json, boolean exact) {
    super(style.context);
    this.text = text; this.json = json;
    count = Math.max(1, (text.length() + PAGE_SIZE - 1) / PAGE_SIZE);
    setOrientation(VERTICAL);
    label = style.text("", 14, true);
    previous = style.link("Previous page", () -> show(page - 1));
    next = style.link("Next page", () -> show(page + 1));
    if (count > 1) {
      label.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
      addView(label); addView(previous); addView(next);
    }
    event = exact ? style.exact() : style.text("", 17, false);
    event.setTextIsSelectable(true);
    addView(event);
    show(0);
  }

  /** Direction controls could reorder what the user reads, so they are written out. */
  static String display(String value, boolean json) {
    StringBuilder display = new StringBuilder(value.length());
    for (int i = 0; i < value.length(); i++) {
      char unit = value.charAt(i);
      if (UCharacter.hasBinaryProperty(unit, UProperty.BIDI_CONTROL)) {
        display.append(String.format(Locale.ROOT, "\\u%04X", (int) unit));
      } else {
        if (!json && unit == '\\') display.append('\\');
        display.append(unit);
      }
    }
    return display.toString();
  }

  private int boundary(int offset) {
    if (offset >= text.length()) return text.length();
    if (json && text.charAt(offset) == '\\') {
      int start = offset;
      while (start > 0 && text.charAt(start - 1) == '\\') start--;
      return offset - (offset - start) % 2;
    }
    return offset > 0 && Character.isSurrogatePair(text.charAt(offset - 1), text.charAt(offset)) ? offset - 1 : offset;
  }

  private void show(int index) {
    page = index;
    event.setText(display(text.substring(boundary(page * PAGE_SIZE), boundary((page + 1) * PAGE_SIZE)), json));
    label.setText("Page " + (page + 1) + " of " + count);
    previous.setEnabled(page > 0);
    next.setEnabled(page + 1 < count);
  }
}
