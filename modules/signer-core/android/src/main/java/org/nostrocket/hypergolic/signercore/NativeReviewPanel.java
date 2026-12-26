package org.nostrocket.hypergolic.signercore;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import java.text.DateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.List;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.function.Supplier;
import org.json.JSONArray;
import org.json.JSONException;

/** Native-owned public review: a summary read from the event, with the exact event behind Show details.
 * No callback from JavaScript can approve this panel. */
public final class NativeReviewPanel {
  public static final String REQUESTER = "Trusted shell / Disposable signing trace";
  /** A request can open this review by itself, so approval waits until the user can have seen it. */
  private static final long ARM_MS = 700;
  /** What a review shows and offers beyond the event, its source and its destinations. */
  public static final class Options {
    NativeReviewContext context;
    /** Offers to remember this private conversation. */
    String conversation;
    String nearby;
    Runnable allowSession;
    Consumer<Boolean> trust = selected -> {};
    /** Called for the user's own refusal. True also asks to pause the remaining reviews. */
    Consumer<Boolean> declined = pause -> {};
  }
  private final Handler main = new Handler(Looper.getMainLooper());
  private AlertDialog dialog;
  private volatile Runnable deny;
  private Runnable expiration;

  public void show(Activity activity, NativeSignerCore core, Object owner, NativeSignerCore.Review review,
      BooleanSupplier ownerActive, Consumer<String> completed) {
    show(activity,core,owner,review,REQUESTER,"Disposable local identity",Collections.emptyList(),ownerActive,() -> core.approveOnce(owner,review),completed);
  }
  public void show(Activity activity,NativeSignerCore core,Object owner,NativeSignerCore.Review review,
      String requester,String method,List<String> destinations,BooleanSupplier ownerActive,Supplier<String> approve,Consumer<String> completed) {
    showAsync(activity, core, owner, review, requester, method, destinations, ownerActive,
      done -> done.accept(approve.get()), completed);
  }
  public interface Confirmation {
    void confirm(Consumer<Boolean> completed);
  }
  public void showAsync(Activity activity, NativeSignerCore core, Object owner, NativeSignerCore.Review review,
      String requester, String method, List<String> destinations, BooleanSupplier ownerActive,
      Consumer<Consumer<String>> approve, Consumer<String> completed) {
    showConfirmed(activity, core, owner, review, requester, method, destinations, ownerActive,
      callback -> callback.accept(true), approve, completed, new Options());
  }
  public void showConfirmed(Activity activity, NativeSignerCore core, Object owner, NativeSignerCore.Review review,
      String requester, String method, List<String> destinations, BooleanSupplier ownerActive,
      Confirmation confirmation, Consumer<Consumer<String>> approve, Consumer<String> completed, Options options) {
    if (Looper.myLooper() != Looper.getMainLooper() || dialog != null || activity.isFinishing() || activity.isDestroyed() || !ownerActive.getAsBoolean() || !core.canReview(owner, review)) throw new NativeSignerCore.Denied();
    boolean[] settled = {false}, dispatching = {false}, confirming = {false};
    Runnable finishDenied = () -> {
      if (settled[0]) return; settled[0] = true;
      try { core.reject(owner, review); } catch (NativeSignerCore.Denied ignored) {}
      if (expiration != null) main.removeCallbacks(expiration); expiration = null;
      AlertDialog current = dialog; dialog = null; deny = null;
      if (current != null) current.dismiss(); completed.accept(null);
    };
    deny = finishDenied;
    AlertDialog.Builder builder = new AlertDialog.Builder(activity);
    NativeReviewStyle style = new NativeReviewStyle(builder.getContext());
    boolean[] armed = {false}, confirmed = {options.context == null || options.context.confirmation == null};
    Button approveButton = style.filled("Approve once", () -> {});
    Button sessionButton = options.nearby == null ? null : style.outlined("Allow this session", () -> {});
    Runnable refresh = () -> {
      boolean enabled = armed[0] && confirmed[0] && !confirming[0] && !dispatching[0];
      approveButton.setEnabled(enabled);
      if (sessionButton != null) sessionButton.setEnabled(enabled);
    };
    refresh.run();
    LinearLayout content = summary(style, review.event, requester, method, destinations, options);
    if (options.conversation != null) content.addView(checkBox(style, options.conversation, checked -> {
      options.trust.accept(checked);
      approveButton.setText(checked ? "Trust and send" : "Approve once");
    }));
    if (!confirmed[0]) content.addView(confirmationCard(style, options.context.confirmation, checked -> { confirmed[0] = checked; refresh.run(); }));
    content.addView(details(style, review, requester, method, options.context));
    dialog = builder.setView(layout(style, content, approveButton, sessionButton, options.context != null, pause -> {
      if (!settled[0]) options.declined.accept(pause);
      finishDenied.run();
    })).create();
    dialog.setOnCancelListener(value -> { if (!settled[0]) options.declined.accept(false); finishDenied.run(); });
    dialog.setOnDismissListener(value -> { if (!settled[0]) finishDenied.run(); });
    // A tap beside the sheet is too easy to make by accident to count as a decision.
    dialog.setCanceledOnTouchOutside(false);
    dialog.show();
    place(dialog.getWindow());
    main.postDelayed(() -> { armed[0] = true; refresh.run(); }, ARM_MS);
    View.OnClickListener authorize = view -> {
      if (settled[0] || !armed[0] || !confirmed[0]) return;
      if (!ownerActive.getAsBoolean() || activity.isFinishing() || activity.isDestroyed()) { finishDenied.run(); return; }
      if (dispatching[0] || confirming[0]) return;
      confirming[0] = true;
      refresh.run();
      Consumer<String> finish = result -> {
        Runnable delivery = () -> {
          if (settled[0]) return;
          if (result == null || !ownerActive.getAsBoolean()) { finishDenied.run(); return; }
          settled[0] = true;
          if (expiration != null) main.removeCallbacks(expiration);
          expiration = null;
          AlertDialog current = dialog;
          dialog = null;
          deny = null;
          if (current != null) current.dismiss();
          completed.accept(result);
        };
        if (Looper.myLooper() == Looper.getMainLooper()) delivery.run(); else main.post(delivery);
      };
      confirmation.confirm(accepted -> {
        if (settled[0] || !confirming[0]) return;
        confirming[0] = false;
        if (!accepted || !ownerActive.getAsBoolean() || !core.canReview(owner, review)) { finishDenied.run(); return; }
        dispatching[0] = true;
        try {
          if (view == sessionButton) options.allowSession.run();
          approve.accept(finish);
        } catch (RuntimeException failure) { finishDenied.run(); }
      });
    };
    for (Button button : new Button[] {approveButton, sessionButton}) {
      if (button == null) continue;
      button.setFilterTouchesWhenObscured(true);
      button.setOnTouchListener((view, event) ->
        (event.getFlags() & (MotionEvent.FLAG_WINDOW_IS_OBSCURED | MotionEvent.FLAG_WINDOW_IS_PARTIALLY_OBSCURED)) != 0);
      button.setOnClickListener(authorize);
    }
    expiration = new Runnable() { public void run() {
      if(settled[0])return;
      if(!ownerActive.getAsBoolean() || !(dispatching[0] ? core.canFinish(owner,review) : core.canReview(owner,review)))finishDenied.run();else main.postDelayed(this,200);
    } };main.postDelayed(expiration,200);
  }

  /** Everything the user needs to decide, most important first. */
  private static LinearLayout summary(NativeReviewStyle style, NativeEvent event, String requester, String method,
      List<String> destinations, Options options) {
    NativeEventSummary summary = new NativeEventSummary(event.kind, event.content, tags(event));
    NativeReviewContext context = options.context;
    LinearLayout content = style.column(14);
    LinearLayout heading = style.column(4);
    heading.addView(style.text("Review signing request", 14, true));
    heading.addView(style.heading(options.nearby == null ? summary.action : "Sign and send to the paired phone", 26));
    if (context != null) {
      if (options.nearby == null && !context.action.equals(summary.action)) heading.addView(style.strong(safe(context.action), 17));
      heading.addView(style.text("Requested by " + safe(context.napplet), 16, true));
    }
    content.addView(heading);
    if (options.nearby != null) content.addView(note(style, new NativeReviewContext.Note("Allow this session", options.nearby, false)));
    LinearLayout account = style.card(style.border);
    account.addView(style.text("Signing as", 14, true));
    if (context != null && context.account != null) account.addView(style.strong(safe(context.account), 17));
    account.addView(new NativeReviewText(style, NativeEventSummary.npub(event.pubkey), false, true));
    content.addView(account);
    if (context != null) for (NativeReviewContext.Note note : context.notes) content.addView(note(style, note));
    for (NativeEventSummary.Row row : summary.rows) {
      content.addView(note(style, new NativeReviewContext.Note(row.label, row.text, !row.label.equals("Content") && !row.label.equals("Reaction"))));
    }
    int count = destinations.size();
    content.addView(note(style, new NativeReviewContext.Note(options.nearby != null ? "1 paired phone" : count == 0 ? "" : context == null ? "Destinations" : count == 1 ? "Publish to 1 relay" : "Publish to " + count + " relays",
      count == 0 ? "Nothing will be published." : String.join("\n", destinations), count > 0)));
    // The shell names the napplet in its own words above. This is what native code admitted.
    content.addView(note(style, new NativeReviewContext.Note("Source", context == null ? requester : source(requester), context != null)));
    if (context == null) content.addView(note(style, new NativeReviewContext.Note("Signing method", method, false)));
    content.addView(style.text("Dated " + DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT)
      .format(new Date(event.createdAt * 1000)), 14, true));
    return content;
  }

  private static LinearLayout details(NativeReviewStyle style, NativeSignerCore.Review review, String requester, String method,
      NativeReviewContext context) {
    LinearLayout section = style.column(10), hidden = style.column(14);
    hidden.setVisibility(View.GONE);
    if (context != null) {
      hidden.addView(note(style, new NativeReviewContext.Note("Full source", requester, true)));
      hidden.addView(note(style, new NativeReviewContext.Note("Signing method", method, false)));
      for (NativeReviewContext.Note note : context.details) hidden.addView(note(style, note));
    }
    hidden.addView(note(style, new NativeReviewContext.Note("Event ID", review.eventId(), true)));
    LinearLayout exact = style.column(4);
    exact.addView(style.text("Exact event", 14, true));
    exact.addView(new NativeReviewText(style, review.unsignedEvent(), true, true));
    hidden.addView(exact);
    Button[] toggle = {null};
    toggle[0] = style.link("Show details", () -> {
      boolean open = hidden.getVisibility() != View.VISIBLE;
      hidden.setVisibility(open ? View.VISIBLE : View.GONE);
      toggle[0].setText(open ? "Hide details" : "Show details");
    });
    section.addView(toggle[0]); section.addView(hidden);
    return section;
  }

  private static LinearLayout note(NativeReviewStyle style, NativeReviewContext.Note note) {
    LinearLayout row = style.column(3);
    if (!note.label.isEmpty()) row.addView(style.text(safe(note.label), 14, true));
    row.addView(new NativeReviewText(style, note.text, false, note.exact));
    return row;
  }
  private static CheckBox checkBox(NativeReviewStyle style, String label, Consumer<Boolean> changed) {
    CheckBox box = new CheckBox(style.context);
    box.setText(safe(label)); box.setTextSize(16); box.setMinHeight(style.dp(48));
    box.setFilterTouchesWhenObscured(true);
    box.setOnCheckedChangeListener((button, checked) -> changed.accept(checked));
    return box;
  }
  private static LinearLayout confirmationCard(NativeReviewStyle style, NativeReviewContext.Confirmation confirmation, Consumer<Boolean> changed) {
    LinearLayout card = style.card(style.attention());
    card.addView(style.heading(safe(confirmation.title), 18));
    if (!confirmation.detail.isEmpty()) card.addView(style.text(safe(confirmation.detail), 16, false));
    card.addView(checkBox(style, confirmation.label, changed));
    return card;
  }

  private static View layout(NativeReviewStyle style, LinearLayout content, Button approve, Button session, boolean mayPause, Consumer<Boolean> decline) {
    LinearLayout actions = style.column(8), refusals = new LinearLayout(style.context);
    actions.addView(approve);
    if (session != null) actions.addView(session);
    refusals.addView(style.outlined("Decline", () -> decline.accept(false)), NativeReviewStyle.share());
    if (mayPause) {
      LinearLayout.LayoutParams beside = NativeReviewStyle.share();
      beside.setMarginStart(style.dp(8));
      refusals.addView(style.outlined("Decline and pause", () -> decline.accept(true)), beside);
    }
    actions.addView(refusals);
    int inset = style.dp(20);
    content.setPadding(inset, inset, inset, inset);
    ScrollView scroll = new ScrollView(style.context);
    scroll.addView(content);
    LinearLayout sheet = new LinearLayout(style.context);
    sheet.setOrientation(LinearLayout.VERTICAL);
    sheet.setBackground(style.shape(style.surface, style.border, 20));
    sheet.setClipToOutline(true);
    sheet.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
    Configuration screen = style.context.getResources().getConfiguration();
    // Large text on a short screen would leave no room to read, so the decisions scroll with the rest.
    if (screen.screenHeightDp < 480 && (session != null || screen.fontScale > 1.4f)) content.addView(actions);
    else {
      actions.setPadding(inset, style.dp(12), inset, inset);
      sheet.addView(actions);
    }
    return sheet;
  }
  private static void place(Window window) {
    if (window == null) return;
    window.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
    window.setGravity(Gravity.BOTTOM);
    window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
  }

  /** Version, session and epoch only matter to someone tracing a request. */
  private static String source(String requester) {
    List<String> lines = new ArrayList<>();
    for (String line : requester.split("\n")) if (!line.matches("(Version|Session|Epoch): .*")) lines.add(line);
    return String.join("\n", lines);
  }
  private static String safe(String value) { return NativeReviewText.display(value, false); }
  private static List<List<String>> tags(NativeEvent event) {
    try {
      JSONArray rows = new JSONArray(event.tags);
      List<List<String>> tags = new ArrayList<>();
      for (int i = 0; i < rows.length(); i++) {
        JSONArray row = rows.getJSONArray(i);
        List<String> tag = new ArrayList<>();
        for (int j = 0; j < row.length(); j++) tag.add(row.getString(j));
        tags.add(tag);
      }
      return tags;
    } catch (JSONException failure) { throw new NativeSignerCore.Denied(); }
  }

  public Runnable cancellation() {
    Runnable captured = deny;
    return () -> {
      if (captured == null) return;
      if (Looper.myLooper() == Looper.getMainLooper()) captured.run(); else main.post(captured);
    };
  }
  public void cancel() { cancellation().run(); }
}
