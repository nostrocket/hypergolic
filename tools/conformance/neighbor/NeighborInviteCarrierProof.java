package org.nostrocket.hypergolic.host;

import java.io.ByteArrayOutputStream;
import java.util.Arrays;
import java.util.HexFormat;

/** Replays real QR luminance and a Type 4 reader's select/read commands against production. */
public final class NeighborInviteCarrierProof {
  private static final HexFormat HEX = HexFormat.of();
  private static void check(boolean condition) {
    if (!condition) throw new AssertionError("Invitation carrier mismatch");
  }
  private static byte[] command(NeighborInviteTag tag, String apdu, int status) {
    byte[] response = tag.exchange(HEX.parseHex(apdu));
    int end = response.length - 2;
    check(end >= 0 && (((response[end] & 255) << 8) | (response[end+1] & 255)) == status);
    return Arrays.copyOf(response, end);
  }
  private static void testTag() {
    byte[] file = new byte[1032];
    for (int i=0; i<file.length; i++) file[i]=(byte)(i % 251);
    NeighborInviteTag tag = new NeighborInviteTag(file);
    command(tag, "00b0000002", 0x6986);
    command(tag, "00a4040007d276000085010100", 0x9000);
    command(tag, "00a4000c02e103", 0x9000);
    byte[] cc = command(tag, "00b000000f", 0x9000);
    check(Arrays.equals(cc, HEX.parseHex("000f20010000340406e104042000ff")));
    command(tag, "00a4000c02e104", 0x9000);
    ByteArrayOutputStream copy = new ByteArrayOutputStream();
    while (copy.size()<file.length) {
      int offset = copy.size(), count=Math.min(256,file.length-offset);
      copy.writeBytes(command(tag, String.format("00b0%04x%02x",offset,count&255),0x9000));
    }
    check(Arrays.equals(copy.toByteArray(),file));
    command(tag,"00d6000001aa",0x6d00);
    command(tag,"00b0ffff01",0x6b00);
    command(tag,"00a4040007d2760000850102",0x6a82);
    command(tag,"00b0000001",0x6986);
    command(new NeighborInviteTag(file),"00a4000c02e104",0x6a82);
  }
  private static void testImage(String payload) throws Exception {
    var matrix=NeighborInviteQrCodec.INSTANCE.encode(payload);
    int width=matrix.getWidth(),height=matrix.getHeight();
    byte[] frame=new byte[width*height];
    for(int y=0;y<height;y++) for(int x=0;x<width;x++) frame[y*width+x]=matrix.get(x,y)?0:(byte)255;
    check(payload.equals(NeighborInviteQrCodec.INSTANCE.decode(frame,width,height)));
  }
  public static void main(String[] args) throws Exception {
    testTag();
    String prefix="hypergolic:nearby/1#";
    testImage(prefix+"0123456789abcdef");
    testImage(prefix+"a".repeat(1024-prefix.length()));
    try {
      NeighborInviteQrCodec.INSTANCE.encode("https://example.org");
      throw new AssertionError("Foreign QR URI accepted");
    } catch (IllegalArgumentException denied) { /* Exact carrier namespace. */ }
    System.out.println("Android camera decoder, QR encoder and read-only NFC Type 4 selection/chunk checks passed.");
  }
}
