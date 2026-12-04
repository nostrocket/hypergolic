# Read-only System status

A napplet with a reviewed `system` grant can call eight methods on
`window.napplet.system`. Each call produces a fresh, correlated result through
the current native session. The host independently checks the session and its
grants before delivering the result. [Pinned NAP-SYSTEM draft](https://github.com/napplet/naps/blob/b896ed2d49e432211d2851633162b5c3071cb9d4/naps/NAP-SYSTEM.md)

| Method | Hypergolic response |
| --- | --- |
| `naps()` | Shell and granted domains visible to this registration. |
| `services()` | Availability of the serving capability broker. |
| `relays()` | Transport health is unavailable. The error result carries an empty array. |
| `eventCache()` | Cache measurements are unavailable. The error result carries unknown health. |
| `media()` | Availability according to this registration's media grant. Live device health is unknown. |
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
