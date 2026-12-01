#ifndef HYPERGOLIC_FIPS_H
#define HYPERGOLIC_FIPS_H
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif

/* One foreground opt-in owns a node. A zero handle indicates failure.
 * The BLE platform binds the unencrypted CoC listener first, then supplies its PSM.
 * No address or key here is the user's Nostr signing identity. */
uint64_t hg_fips_start(uint16_t local_psm);
void hg_fips_stop(uint64_t node);

enum HgFipsCommandKind {
  HG_FIPS_DIAL = 1, HG_FIPS_ADVERTISE, HG_FIPS_STOP_ADVERTISE,
  HG_FIPS_SCAN, HG_FIPS_STOP_SCAN, HG_FIPS_CLOSE_CHANNEL
};
typedef struct {
  int32_t kind;
  uint16_t psm;
  uint16_t reserved;
  int64_t id;
  uint64_t peer;
} HgFipsCommand;

/* Peer handles are nonzero local radio identifiers, at most 48 bits.
 * poll returns 1 for a command, 0 for idle, -1 after shutdown. */
int32_t hg_fips_poll(uint64_t node, HgFipsCommand *out);
void hg_fips_seen(uint64_t node, uint64_t peer, uint16_t psm, int16_t rssi);
/* A dial id of zero is an inbound connection. Zero returned means close it. */
int64_t hg_fips_opened(uint64_t node, int64_t dial, uint64_t peer, uint16_t tx_mtu, uint16_t rx_mtu);
void hg_fips_dial_failed(uint64_t node, int64_t dial, uint64_t peer);
void hg_fips_closed(uint64_t node, int64_t channel);
/* Dedicated per-channel reader thread only. Blocks under backpressure. */
int32_t hg_fips_received(uint64_t node, int64_t channel, const uint8_t *data, uint32_t length);
/* Provide at least 65536 bytes. >0 = payload size, 0 = no bytes, -1 = close.
 * Nonblocking. Native stream partial writes must retain all unwritten bytes. */
int32_t hg_fips_next_send(uint64_t node, int64_t channel, uint8_t *out, uint32_t capacity);

/* Returns one end of a connected, process-private socket pair, or -1 if no
 * Hypergolic peer is ready. The native owner must close the returned fd.
 * Data still goes through ordinary Neighbor authentication and user consent.
 * Server = 1, client = 0. Both refer to this application stream, not BLE roles. */
int32_t hg_fips_take_stream(uint64_t node, int32_t *server);

/* Optional myco-room preview. Only the shell may join an owner-reviewed one-room
 * invitation or send an independently approved, signed event. No public transport.
 * status: -1 unavailable, 0 idle, 1 waiting for the intended direct peer,
 * 2 joining, 3 scoped relay open, 4 unavailable, 5 closed. Values 10 through
 * 22 report connection, invitation, relay or subscription failures. A new invite needs a fresh node.
 * next/meta return byte count or 0 if empty; -1 if output capacity is insufficient. */
int32_t hg_fips_room_join(uint64_t node, const uint8_t *offer, uint32_t length);
int32_t hg_fips_room_status(uint64_t node);
int32_t hg_fips_room_send(uint64_t node, const uint8_t *event, uint32_t length);
int32_t hg_fips_room_next(uint64_t node, uint8_t *out, uint32_t capacity);
int32_t hg_fips_room_meta(uint64_t node, uint8_t *out, uint32_t capacity);
void hg_fips_room_leave(uint64_t node);
#ifdef __cplusplus
}
#endif
#endif
