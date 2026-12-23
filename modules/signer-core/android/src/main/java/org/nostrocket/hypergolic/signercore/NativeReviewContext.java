package org.nostrocket.hypergolic.signercore;

import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** What the shell adds to a native review: names, a list comparison, decoded text. It can never replace the
 * native summary of the event. A confirmation it asks for keeps native approval off until the user accepts. */
final class NativeReviewContext {
  static final int MAX_CHARACTERS = 1024 * 1024;
  static final class Note {
    final String label, text;
    final boolean exact;
    Note(String label, String text, boolean exact) { this.label = label; this.text = text; this.exact = exact; }
  }
  static final class Confirmation {
    final String title, detail, label;
    private Confirmation(JSONObject value) throws JSONException {
      title = value.getString("title"); detail = value.getString("detail"); label = value.getString("label");
    }
  }
  final String napplet, account, action;
  final List<Note> notes, details;
  final Confirmation confirmation;

  private NativeReviewContext(JSONObject value) throws JSONException {
    napplet = value.getString("napplet");
    account = value.isNull("account") ? null : value.getString("account");
    action = value.getString("action");
    notes = notes(value.getJSONArray("notes"));
    details = notes(value.getJSONArray("details"));
    confirmation = value.isNull("confirmation") ? null : new Confirmation(value.getJSONObject("confirmation"));
  }
  /** Null means the shell already showed its own review. Anything unreadable refuses the signature. */
  static NativeReviewContext capture(String raw) {
    if (raw == null) return null;
    if (raw.length() > MAX_CHARACTERS) throw new NativeSignerCore.Denied();
    try { return new NativeReviewContext(new JSONObject(raw)); } catch (JSONException failure) { throw new NativeSignerCore.Denied(); }
  }
  private static List<Note> notes(JSONArray values) throws JSONException {
    List<Note> notes = new ArrayList<>();
    for (int i = 0; i < values.length(); i++) {
      JSONObject value = values.getJSONObject(i);
      notes.add(new Note(value.getString("label"), value.getString("text"), value.optBoolean("exact")));
    }
    return notes;
  }
}
