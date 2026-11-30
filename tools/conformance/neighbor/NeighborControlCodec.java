package org.nostrocket.hypergolic.host;

import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONObject;

/** Invoke the production control gate in each direction at its JSON boundary. */
public final class NeighborControlCodec {
  public static void main(String[] args) throws Exception {
    byte[] bytes = System.in.readAllBytes();
    if ("psm".equals(args[0])) {
      Integer port = FipsPsm.INSTANCE.decode(bytes);
      System.out.print(port == null ? "invalid" : port.toString());
      return;
    }
    String input = new String(bytes, StandardCharsets.UTF_8);
    if ("send".equals(args[0])) {
      System.out.print(NeighborBlePackets.INSTANCE.control(new JSONObject(input)));
    } else if ("receive".equals(args[0])) {
      JSONArray frame = new JSONArray(input);
      if (frame.length() != 2 || !"CONTROL".equals(frame.get(0))) throw new IllegalArgumentException();
      System.out.print(NeighborBlePackets.INSTANCE.control(frame.getJSONObject(1)));
    } else {
      throw new IllegalArgumentException("Expected send or receive");
    }
  }
}
