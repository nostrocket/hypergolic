package org.nostrocket.hypergolic.identityowner;

import java.util.function.LongSupplier;

/** One successful screen-lock check on Android 8 to 10, spent by the next action of the same kind. */
final class DeviceConfirmationTicket {
  static final long LIFETIME_MILLIS = 120_000L;
  enum Purpose { BACKUP, REMOVAL }
  private final LongSupplier clock;
  private Purpose purpose;
  private long deadline;
  DeviceConfirmationTicket(LongSupplier clock) { this.clock = clock; }
  synchronized void grant(Purpose value) { purpose = value; deadline = clock.getAsLong() + LIFETIME_MILLIS; }
  synchronized void clear() { purpose = null; }
  synchronized boolean spend(Purpose value) {
    boolean accepted = purpose != null && purpose == value && clock.getAsLong() < deadline;
    purpose = null;
    return accepted;
  }
}
