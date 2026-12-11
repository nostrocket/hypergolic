# Read-only System status

A napplet with a reviewed `system` grant can call eight methods on
`window.napplet.system`. Each call produces a fresh, correlated result through
the current native session. The host independently checks the session and its
grants before delivering the result. [Pinned NAP-SYSTEM draft](https://github.com/napplet/naps/blob/43a112db9d1c22aaa644939a673d126d31fca8a6/naps/NAP-SYSTEM.md)

| Method | Hypergolic response |
| --- | --- |
| `naps()` | Shell and granted domains visible to this registration. |
| `services()` | Availability of the serving capability broker. |
| `relays()` | The guest’s explicitly selected relay subscriptions, with observed connectivity and read status. Implicit network defaults and other guests’ subscriptions are private. |
| `eventCache()` | After this guest reads its connected account’s public identity profile, reports the persistent profile cache usage rounded up to 4 KiB. |
| `media()` | The native player count for this session and generation with a Media grant. Output hardware health is omitted. |
| `nappletStorage()` | With storage access, usage of the caller's shared storage for this version, rounded up to 4 KiB. Reports the per-namespace quota and persistence. |
| `scopes()` | The storage and media scopes and their availability for this caller. |
| `scope(name)` | Scoped storage measurements or media availability. Other names return `unknown scope`. |

Measurements use the trusted registration. Published JavaScript cannot supply an
account, publisher, version, or namespace to inspect. The storage query reads
an aggregate without registering a version or retrieving individual keys or
values. Unavailable or failed probes preserve the protocol error. The web
binding rejects its promise with that error.

[System Lab](../napplets/system-lab/README.md) exercises these calls from a normal
sandboxed napplet. Developer diagnostics stay in shell Settings.
