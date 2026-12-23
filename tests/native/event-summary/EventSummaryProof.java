package org.nostrocket.hypergolic.signercore;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Collectors;

public final class EventSummaryProof {
  private static String text(String hex) {
    byte[] bytes = new byte[hex.length() / 2];
    for (int i = 0; i < bytes.length; i++) bytes[i] = (byte) Integer.parseInt(hex.substring(2 * i, 2 * i + 2), 16);
    return new String(bytes, StandardCharsets.UTF_8);
  }
  private static String hex(String text) { StringBuilder result = new StringBuilder();
    for (byte value : text.getBytes(StandardCharsets.UTF_8)) result.append(String.format("%02x", value & 255));
    return result.toString();
  }
  private static List<List<String>> tags(String packed) {
    List<List<String>> tags = new ArrayList<>();
    if (!packed.isEmpty()) for (String tag : packed.split(";", -1)) {
      List<String> values = new ArrayList<>();
      for (String value : tag.split(",", -1)) values.add(text(value));
      tags.add(values);
    }
    return tags;
  }
  public static void main(String[] args) throws Exception {
    int checked = 0;
    for (String line : Files.readAllLines(Path.of(args[0]))) {
      String[] row = line.split("\t", -1);
      String actual, expected;
      if (row[0].equals("npub")) { actual = NativeEventSummary.npub(row[1]); expected = row[2]; }
      else {
        NativeEventSummary summary = new NativeEventSummary(Integer.parseInt(row[1]), text(row[2]), tags(row[3]));
        actual = hex(summary.action) + "\t" + summary.rows.stream().map(value -> hex(value.label) + "," + hex(value.text)).collect(Collectors.joining(";"));
        expected = row[4] + "\t" + row[5];
      }
      if (!actual.equals(expected)) throw new AssertionError("Android summary differs for " + line + "\n" + actual);
      checked++;
    }
    System.out.println("PASS Android event summary: " + checked + " vectors");
  }
}
