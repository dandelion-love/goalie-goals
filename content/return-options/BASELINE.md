# Guard-only baseline

The reviewed packet is stored here as an inert, exact-byte artifact (SHA-256
`0968185a9c7574a362a1cd183c2435479f829740100dbabc6f0babe09cfbd6df`).
This baseline has no registry loader, staged-return routes, or activation switch.
It cannot activate the packet and is not a complete staged-return implementation.
The statements about a pinned registry in REVIEW.md and ROLLOUT.md describe the
separate reviewed RC implementation, not executable behavior of this baseline.

Before a later activation, the private release record must map each serving
revision and image digest to its reviewed commit, enumerate all traffic and direct
revision entry paths, and identify and exercise an exact guard-capable rollback
target. All serving paths must be checked; unknown paths block activation.
Also verify test installations have updated clients and caches. A server marker
cannot invalidate a disconnected old client or prevent it displaying a cached
session. Neither deployment nor activation is authorized by this document.
