package org.nostrocket.hypergolic.host;

import org.json.JSONObject;

final class NeighborUploadReceiptProof {
  private static final String NEIGHBOR = "blossom-neighborhood";

  private static void failure(String rail, String reason, boolean dispatched, String expected) {
    JSONObject wire = UploadWire.INSTANCE.status("receipt", "failed", reason, rail);
    JSONObject result = UploadWire.INSTANCE.terminal(wire.toString(), "receipt", rail);
    JSONObject guest = UploadWire.INSTANCE.failedCompletion(result, "receipt", rail, dispatched);
    if (guest.getBoolean("ok") || !guest.getString("error").equals(expected) ||
        !guest.getString("rail").equals(rail) || !guest.getString("status").equals("failed") ||
        guest.has("url")) {
      throw new AssertionError(guest);
    }
  }

  public static void main(String[] args) {
    failure(NEIGHBOR, "revoked", true, "revoked");
    failure(NEIGHBOR, "revoked", false, "revoked");
    failure(NEIGHBOR, "user cancelled", true, "outcome unknown");
    failure(NEIGHBOR, "upload failed", true, "outcome unknown");
    failure("blossom", "user cancelled", true, "outcome unknown");
    failure("blossom", "server rejected", true, "server rejected");
    System.out.println("Android Upload wire: six terminal responses passed");
  }
}
