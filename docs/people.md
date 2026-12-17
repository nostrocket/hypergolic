# People discovery and private data

## Public discovery

The unsigned People guest searches loaded profiles until the reader selects a public WSS search relay. Name search uses a single [NIP-50](https://github.com/nostr-protocol/nips/blob/0046368a747c5c25ae2bec28bae0e537744c8f10/50.md) kind 0 filter with a limit of 48. The selected relay sees the query. A failed search leaves local matches available. Profile enrichment uses batches of up to 32 public keys. The shell applies its ordinary [Outbox limits](outbox-routing.md) and checks signatures and filters independently.

An address in profile metadata is a claim. A separate action names the domain before requesting its [NIP-05](https://github.com/nostr-protocol/nips/blob/0046368a747c5c25ae2bec28bae0e537744c8f10/05.md) record through Resource. Hypergolic checks the public HTTPS destination, rejects redirects from the well-known endpoint and bypasses its Resource cache for that path. People considers a match only when a fresh name record points to the same key whose latest fetched public profile claims the address. It ignores relay hints in the response. A match establishes agreement at lookup time, without proving the real-world identity of the author.

## Private contacts

Storage is scoped to the active [account and guest](workspace-storage.md). The guest also prefixes its records by account. Account changes close the previous session. Local history can help restore selected follows while preserving changes made elsewhere. Clearing local records can lose private contacts, groups and history.

Portable backup and encrypted sync need an authenticated private read and recovery path as well as a write path. Until that contract exists the shell cannot offer round-trip recovery. A future design should separate categories, leave sensitive fields off by default, verify the destination identity and show a selective restore preview with conflict handling. A cross-account transfer would require explicit source, destination, individual contact and field selection. Native account key backup and private list writes do not provide these operations.

There is no native contact import or export grant here. A future picker should return just the chosen contact and approved fields, with a separate confirmation for linking a public key or exporting a record. A QR image file requires an available picker and guest barcode detector. Direct camera use would need a separately consented scan operation. Pasting a public reference remains available.

## Group preview and sharing

A group can preview public posts. Queries may reveal interest in the requested authors to relays. The reviewed [suite handlers](intent-interoperability.md) include a public profile viewer and a note reader. Neither declares a compatible private group feed receiver. No private feed handoff is enabled.

Any future handoff needs an agreed payload and a named recipient. A candidate payload contains only a single array of selected public keys. Every attempt needs fresh consent naming the exact recipient. Exclude group names, contact fields, notes, history and other membership. Refuse if the selected recipient changes, declines or cannot accept the whole payload under the existing 32 KiB [routing limit](intent-inc.md). Never broadcast, remember consent or split the keys. Keep local preview available throughout.
