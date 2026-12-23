package org.nostrocket.hypergolic.signercore;

import java.math.BigInteger;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.function.Predicate;

/** A plain account of one event, read from the event itself. No word of it comes from JavaScript.
 * tests/native/event-summary holds this to the same words as src/security/event-summary.ts. */
final class NativeEventSummary {
  static final class Row {
    final String label, text;
    Row(String label, String text) { this.label = label; this.text = text; }
  }
  final String action;
  /** What the event acts on, then its readable content. */
  final List<Row> rows;

  NativeEventSummary(int kind, String content, List<List<String>> tags) {
    action = action(kind, content, tags);
    List<Row> found = new ArrayList<>(subjects(kind, tags));
    Row readable = content(kind, content);
    if (readable != null) found.add(readable);
    rows = Collections.unmodifiableList(found);
  }

  private static String action(int kind, String content, List<List<String>> tags) {
    if (kind == 7) return content.isEmpty() || content.equals("+") ? "Like a post"
      : content.equals("-") ? "Dislike a post" : "React to a post";
    if (kind == 1 && parent(tags) != null) return "Reply to a note";
    switch (kind) {
      case 0: return "Update your public profile";
      case 1: return "Publish a note";
      case 3: return "Replace your follow list";
      case 4: return "Send a private message";
      case 5: return "Ask relays to delete posts";
      case 6: return "Repost a note";
      case 8: return "Award a badge";
      case 9: return "Send a group message";
      case 11: return "Start a thread";
      case 16: return "Repost";
      case 17: return "React to a website";
      case 20: return "Publish a photo";
      case 21: return "Publish a video";
      case 22: return "Publish a short video";
      case 40: return "Create a public channel";
      case 41: return "Update a public channel";
      case 42: return "Send a channel message";
      case 62: return "Ask relays to delete everything you have published";
      case 78: return "Save app data";
      case 1018: return "Vote in a poll";
      case 1063: return "Share a file";
      case 1068: return "Publish a poll";
      case 1111: return "Comment";
      case 1222: return "Publish a voice message";
      case 1244: return "Reply with a voice message";
      case 1311: return "Send a live chat message";
      case 1337: return "Share a code snippet";
      case 1984: return "Report a post or account";
      case 1985: return "Label a post or account";
      case 9000: return "Add someone to a group";
      case 9001: return "Remove someone from a group";
      case 9002: return "Edit a group";
      case 9005: return "Delete a group message";
      case 9007: return "Create a group";
      case 9008: return "Delete a group";
      case 9009: return "Create a group invitation";
      case 9021: return "Ask to join a group";
      case 9022: return "Leave a group";
      case 9041: return "Publish a zap goal";
      case 9802: return "Publish a highlight";
      case 10000: return "Replace your mute list";
      case 10001: return "Replace your pinned notes";
      case 10002: return "Replace your public relay list";
      case 10003: return "Replace your bookmarks";
      case 10004: return "Replace your communities list";
      case 10005: return "Replace your public chats list";
      case 10006: return "Replace your blocked relays";
      case 10007: return "Replace your search relays";
      case 10009: return "Replace your groups list";
      case 10015: return "Replace your interests";
      case 10030: return "Replace your emoji list";
      case 10050: return "Replace your message relays";
      case 10063: return "Replace your media servers";
      case 24242: return "Authorise a file upload";
      case 30000: return "Save a follow set";
      case 30002: return "Save a relay set";
      case 30003: return "Save a bookmark set";
      case 30004: return "Save a curated list";
      case 30008: return "Replace your profile badges";
      case 30009: return "Save a badge";
      case 30017: return "Save a shop";
      case 30018: return "Save a product";
      case 30023: return "Publish an article";
      case 30024: return "Save a draft article";
      case 30030: return "Save an emoji set";
      case 30078: return "Save app data";
      case 30267: return "Save a list of apps";
      case 30311: return "Publish a live event";
      case 30315: return "Update your status";
      case 30402: return "Publish a listing";
      case 30818: return "Publish a wiki article";
      case 31922: return "Publish a calendar event";
      case 31923: return "Publish a calendar event";
      case 31924: return "Save a calendar";
      case 31925: return "Answer a calendar invitation";
      case 31989: return "Recommend an app";
      case 35129: return "Publish a napplet";
      case 34550: return "Save a community";
      case 39089: return "Save a starter pack";
      case 39701: return "Save a web bookmark";
      default: return "Unrecognised action (kind " + kind + ")";
    }
  }
  private static Row content(int kind, String content) {
    if (content.isEmpty() || kind == 7 && (content.equals("+") || content.equals("-"))) return null;
    if (kind == 0 || kind == 4 || kind == 10003) return new Row("Content", "Encoded. The exact event shows it in full.");
    return new Row(kind == 7 ? "Reaction" : "Content", content);
  }
  private static List<Row> subjects(int kind, List<List<String>> tags) {
    List<Row> rows = new ArrayList<>();
    switch (kind) {
      case 1: String parent = parent(tags); add(rows, "In reply to", parent == null ? Collections.emptyList() : Collections.singletonList(parent)); break;
      case 5: add(rows, "To delete", values(tags, "e", "a")); break;
      // NIP-25: when a reaction names several, the last one is its target.
      case 6: case 7: case 16: add(rows, "Post", last(values(tags, "e", "a"))); add(rows, "Author", last(values(tags, "p"))); break;
      case 17: add(rows, "Website", first(values(tags, "i", "r"))); break;
      case 62: add(rows, "Relays", values(tags, "relay")); break;
      case 1111: add(rows, "Commenting on", first(values(tags, "e", "a", "i"))); break;
      case 1984: add(rows, "Post", values(tags, "e")); add(rows, "Account", values(tags, "p")); break;
      case 9000: case 9001: add(rows, "Account", values(tags, "p")); break;
      default: break;
    }
    return rows;
  }
  private static void add(List<Row> rows, String label, List<String> values) {
    if (!values.isEmpty()) rows.add(new Row(label, String.join("\n", values)));
  }
  private static List<String> first(List<String> values) { return values.subList(0, Math.min(1, values.size())); }
  private static List<String> last(List<String> values) { return values.subList(Math.max(0, values.size() - 1), values.size()); }
  private static String at(List<String> tag, int index) { return index < tag.size() ? tag.get(index) : ""; }
  private static List<String> values(List<List<String>> tags, String... names) {
    List<String> found = new ArrayList<>();
    for (List<String> tag : tags) if (Arrays.asList(names).contains(at(tag, 0)) && !at(tag, 1).isEmpty()) found.add(at(tag, 1));
    return found;
  }
  private static String parent(List<List<String>> tags) {
    List<List<String>> posts = new ArrayList<>();
    for (List<String> tag : tags) if (at(tag, 0).equals("e") && !at(tag, 1).isEmpty() && !at(tag, 3).equals("mention")) posts.add(tag);
    if (posts.isEmpty()) return null;
    Predicate<List<String>> reply = tag -> at(tag, 3).equals("reply"), root = tag -> at(tag, 3).equals("root");
    return at(posts.stream().filter(reply).findFirst().orElseGet(() ->
      posts.stream().filter(root).findFirst().orElse(posts.get(posts.size() - 1))), 1);
  }

  /** NIP-19 public key text, as the rest of the app shows an account. */
  static String npub(String pubkey) {
    String alphabet = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
    // 256 bits padded to 52 groups of five.
    BigInteger bits = new BigInteger(pubkey, 16).shiftLeft(4);
    int[] data = new int[58];
    for (int i = 0; i < 52; i++) data[i] = bits.shiftRight(5 * (51 - i)).intValue() & 31;
    int checksum = 1;
    for (int value : new int[]{3, 3, 3, 3, 0, 14, 16, 21, 2}) checksum = step(checksum, value);
    // The last six groups are still zero, as the checksum requires.
    for (int value : data) checksum = step(checksum, value);
    checksum ^= 1;
    for (int i = 0; i < 6; i++) data[52 + i] = checksum >>> 5 * (5 - i) & 31;
    StringBuilder text = new StringBuilder("npub1");
    for (int value : data) text.append(alphabet.charAt(value));
    return text.toString();
  }
  private static int step(int checksum, int value) {
    int[] generator = {0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3};
    int top = checksum >>> 25, next = (checksum & 0x1ffffff) << 5 ^ value;
    for (int i = 0; i < 5; i++) if ((top >>> i & 1) != 0) next ^= generator[i];
    return next;
  }
}
