package org.nostrocket.hypergolic.identityowner;

import java.util.Arrays;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

/** Owning production authority, explicit test inventory/auth/clock; no simulated OS-auth claim. */
public final class BackupAuthorityProof {
  private static int assertions;
  private static String key(int value) { return String.format("%064x", value); }
  private static void check(boolean value) { assertions++; if (!value) throw new AssertionError("Backup authority assertion " + assertions); }
  private static void denied(Runnable operation) {
    assertions++;
    try { operation.run(); } catch (DeletionAuthority.Denied expected) { return; }
    throw new AssertionError("Expected backup denial at " + assertions);
  }
  private static final class Rig {
    long time;
    int tokens;
    boolean readFails;
    DeletionAuthority.Inventory inventory = inventory(1, 1);
    final DeletionAuthority authority = new DeletionAuthority(() -> { if (readFails) throw new IllegalStateException(); return inventory; }, () -> time, () -> key(++tokens));
    final String session;
    Rig() { authority.activate(); authority.updateForeground(true); session = authority.beginSettings(key(1), 1); }
    DeletionAuthority.Attempt begin() { return authority.beginBackup(session, key(1), key(1), 1); }
    DeletionAuthority.BackupLease approve() { return authority.completeBackup(begin(), true); }
  }
  private static DeletionAuthority.Inventory inventory(long revision, int selected) {
    return new DeletionAuthority.Inventory("backup_test_vault_0123", revision, key(selected), key(10), Map.of(key(1), key(11), key(2), key(12)));
  }
  private static char[] secret() { return new char[63]; }
  private static void exactIdentityAndPurpose() {
    Rig r = new Rig();
    denied(() -> r.authority.beginBackup(r.session, key(2), key(1), 1));
    denied(() -> r.authority.beginBackup(r.session, key(1), key(2), 1));
    denied(() -> r.authority.beginBackup(r.session, key(1), key(1), 2));
    denied(() -> r.authority.beginBackup(key(9), key(1), key(1), 1));
    DeletionAuthority.Attempt deletion = r.authority.begin(r.session, key(2), key(1), 1);
    denied(() -> r.authority.completeBackup(deletion, true));
    denied(() -> r.authority.complete(deletion, true));
    DeletionAuthority.Attempt backup = r.begin();
    denied(() -> r.authority.complete(backup, true));
    denied(() -> r.authority.completeBackup(backup, true));
    DeletionAuthority.BackupLease lease = r.approve();
    denied(r::begin);
    denied(() -> r.authority.begin(r.session, key(2), key(1), 1));
    char[] result = r.authority.readBackup(lease, (target, digest) -> {
      check(target.equals(key(1)) && digest.equals(key(11))); return secret();
    });
    check(result.length == 63 && r.authority.canReveal(lease));
    denied(() -> r.authority.readBackup(lease, (target, digest) -> secret()));
    r.authority.closeBackup(lease); check(!r.authority.canReveal(lease));
    Rig single = new Rig();
    single.inventory = new DeletionAuthority.Inventory("backup_test_vault_0123", 1, key(1), key(10), Map.of(key(1), key(11)));
    String session = single.authority.beginSettings(key(1), 1);
    check(single.authority.canPresent(single.authority.beginBackup(session, key(1), key(1), 1)));
  }
  private static void cancellationAndExpiry() {
    for (int boundary = 0; boundary < 3; boundary++) for (int cause = 0; cause < 6; cause++) {
      Rig r = new Rig(); DeletionAuthority.Attempt attempt = r.begin();
      DeletionAuthority.BackupLease lease = boundary > 0 ? r.authority.completeBackup(attempt, true) : null;
      if (boundary > 1) r.authority.readBackup(lease, (target, digest) -> secret());
      switch (cause) {
        case 0: r.authority.cancel(r.session); break;
        case 1: r.authority.endSettings(r.session); break;
        case 2: r.authority.updateForeground(false); r.authority.updateForeground(true); break;
        case 3: r.authority.retire(); break;
        case 4: r.authority.vaultWillMutate(); break;
        default: r.time += DeletionAuthority.REVEAL_MILLIS;
      }
      check(!r.authority.canPresent(attempt));
      if (boundary == 0) denied(() -> r.authority.completeBackup(attempt, true));
      else {
        check(!r.authority.canReveal(lease));
        denied(() -> r.authority.readBackup(lease, (target, digest) -> { throw new AssertionError("Read revoked secret"); }));
      }
    }
    Rig r = new Rig(); DeletionAuthority.Attempt old = r.begin(); r.authority.cancel(r.session);
    DeletionAuthority.BackupLease current = r.approve(); r.authority.cancelAttempt(old);
    check(r.authority.canReveal(current));
    Rig foreign = new Rig(); check(!foreign.authority.canReveal(current));
    DeletionAuthority.BackupLease next = foreign.approve();
    foreign.authority.closeBackup(current); check(foreign.authority.canReveal(next));
    r.authority.closeBackup(current); current = r.approve();
    check(r.authority.canReveal(current));
  }
  private static void changedRecordsAndSlowRead() {
    Rig r = new Rig(); DeletionAuthority.Attempt attempt = r.begin(); r.inventory = inventory(2, 1);
    denied(() -> r.authority.completeBackup(attempt, true));
    Rig beforeRead = new Rig(); DeletionAuthority.BackupLease lease = beforeRead.approve(); beforeRead.inventory = inventory(2, 2);
    denied(() -> beforeRead.authority.readBackup(lease, (target, digest) -> { throw new AssertionError("Read changed secret"); }));
    for (int failure = 0; failure < 3; failure++) {
      Rig afterRead = new Rig(); DeletionAuthority.BackupLease active = afterRead.approve();
      char[] output = secret(); Arrays.fill(output, 'x'); final int kind = failure;
      denied(() -> afterRead.authority.readBackup(active, (target, digest) -> {
        if (kind == 0) afterRead.inventory = inventory(2, 2);
        else if (kind == 1) afterRead.time += DeletionAuthority.REVEAL_MILLIS;
        else afterRead.authority.cancel(afterRead.session);
        return output;
      }));
      check(new String(output).equals("\0".repeat(63)));
      check(!afterRead.authority.canReveal(active));
    }
    Rig malformed = new Rig(); DeletionAuthority.BackupLease active = malformed.approve(); char[] bad = {'x'};
    denied(() -> malformed.authority.readBackup(active, (target, digest) -> bad)); check(bad[0] == 0);
    Rig failed = new Rig(); DeletionAuthority.BackupLease reserved = failed.approve(); AtomicInteger reads = new AtomicInteger();
    denied(() -> failed.authority.readBackup(reserved, (target, digest) -> { reads.incrementAndGet(); throw new IllegalStateException(); }));
    denied(() -> failed.authority.readBackup(reserved, (target, digest) -> secret())); check(reads.get() == 1);
    Rig unreadable = new Rig(); DeletionAuthority.BackupLease readLease = unreadable.approve(); unreadable.readFails = true;
    denied(() -> unreadable.authority.readBackup(readLease, (target, digest) -> secret()));
    unreadable.readFails = false; check(!unreadable.authority.canReveal(readLease));
    denied(() -> unreadable.authority.readBackup(readLease, (target, digest) -> secret()));
    Rig rejected = new Rig(); DeletionAuthority.Attempt deniedAttempt = rejected.begin();
    denied(() -> rejected.authority.completeBackup(deniedAttempt, false));
    denied(() -> rejected.authority.completeBackup(deniedAttempt, true));
  }
  private static void revealTime() {
    long minute = DeletionAuthority.REVEAL_MILLIS;
    Rig r = new Rig(); DeletionAuthority.BackupLease lease = r.approve();
    r.time = 20_000; r.authority.extend(lease);
    check(r.authority.remaining(lease) == minute - 20_000); // Nothing to extend before the key is on screen.
    r.authority.shown(lease); check(r.authority.remaining(lease) == minute);
    r.time += 30_000; r.authority.shown(lease); check(r.authority.remaining(lease) == minute - 30_000);
    for (int extra = 0; extra < 4; extra++) { check(r.authority.canExtend(lease)); r.authority.extend(lease); }
    check(!r.authority.canExtend(lease)); r.authority.extend(lease);
    r.time = 20_000 + 5 * minute - 1; check(r.authority.canReveal(lease));
    r.time++; check(!r.authority.canReveal(lease) && r.authority.remaining(lease) == 0);
    r.authority.extend(lease); check(!r.authority.canReveal(lease));
  }
  private static final class Key implements AutoCloseable {
    int closed;
    @Override public void close() { closed++; }
  }
  private static void encryptedKeyIsReadOnceAndNeverShown() {
    Rig r = new Rig(); Key key = new Key();
    DeletionAuthority.BackupLease lease = r.authority.completeBackup(r.authority.beginEncryptedBackup(r.session, key(1), key(1), 1), true);
    denied(() -> r.authority.readBackup(lease, (target, digest) -> { throw new AssertionError("Read a key to show"); }));
    r.authority.shown(lease); check(!r.authority.canExtend(lease));
    r.time = DeletionAuthority.PASSWORD_MILLIS - 1;
    check(r.authority.readKey(lease, target -> { check(target.equals(key(1))); return key; }) == key && key.closed == 0);
    denied(() -> r.authority.readKey(lease, target -> key));
    Rig plain = new Rig(); DeletionAuthority.BackupLease reveal = plain.approve();
    denied(() -> plain.authority.readKey(reveal, target -> key));
    for (int cause = 0; cause < 3; cause++) {
      Rig late = new Rig(); Key taken = new Key(); final int kind = cause;
      DeletionAuthority.BackupLease active = late.authority.completeBackup(late.authority.beginEncryptedBackup(late.session, key(1), key(1), 1), true);
      denied(() -> late.authority.readKey(active, target -> {
        if (kind == 0) late.inventory = inventory(2, 2);
        else if (kind == 1) late.time += DeletionAuthority.PASSWORD_MILLIS;
        else late.authority.cancel(late.session);
        return taken;
      }));
      check(taken.closed == 1 && !late.authority.canReveal(active));
    }
  }
  private static void olderAndroidTicket() {
    long[] time = {0};
    DeviceConfirmationTicket ticket = new DeviceConfirmationTicket(() -> time[0]);
    check(!ticket.spend(DeviceConfirmationTicket.Purpose.BACKUP));
    ticket.grant(DeviceConfirmationTicket.Purpose.BACKUP);
    check(ticket.spend(DeviceConfirmationTicket.Purpose.BACKUP) && !ticket.spend(DeviceConfirmationTicket.Purpose.BACKUP));
    ticket.grant(DeviceConfirmationTicket.Purpose.BACKUP);
    check(!ticket.spend(DeviceConfirmationTicket.Purpose.REMOVAL) && !ticket.spend(DeviceConfirmationTicket.Purpose.BACKUP));
    ticket.grant(DeviceConfirmationTicket.Purpose.REMOVAL); ticket.clear();
    check(!ticket.spend(DeviceConfirmationTicket.Purpose.REMOVAL));
    ticket.grant(DeviceConfirmationTicket.Purpose.REMOVAL); time[0] = DeviceConfirmationTicket.LIFETIME_MILLIS;
    check(!ticket.spend(DeviceConfirmationTicket.Purpose.REMOVAL));
  }
  private static void passwords() {
    check(NativeBackupPassword.problem("eleven char", "eleven char") != null);
    check(NativeBackupPassword.problem("\ud83d\udd11".repeat(6), "\ud83d\udd11".repeat(6)) != null); // Six characters, not twelve.
    check(NativeBackupPassword.problem("twelve chars", "twelve charz").equals("The passwords do not match."));
    check(NativeBackupPassword.problem("twelve chars", "twelve chars") == null);
    check(Arrays.equals(NativeBackupPassword.bytes("plain"), new byte[] {'p', 'l', 'a', 'i', 'n'}));
    // The normalization example in NIP-49.
    check(Arrays.equals(NativeBackupPassword.bytes("\u212b\u2126\u1e9b\u0323"),
        new byte[] {(byte) 0xc3, (byte) 0x85, (byte) 0xce, (byte) 0xa9, (byte) 0xe1, (byte) 0xb9, (byte) 0xa9}));
  }
  public static void main(String[] args) {
    exactIdentityAndPurpose(); cancellationAndExpiry(); changedRecordsAndSlowRead();
    revealTime(); encryptedKeyIsReadOnceAndNeverShown(); olderAndroidTicket(); passwords();
    System.out.println("{\"status\":\"passed\",\"assertions\":" + assertions + "}");
  }
}
