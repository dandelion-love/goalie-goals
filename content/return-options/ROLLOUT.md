# Guard-first return activation plan

Status: review candidate. This document does not authorize live activation or a release to the default branch. The approved session registry is pinned, but `ACTIVATION_ROLLOUT_APPROVED` remains false.

1. Release a version that contains the shared return guard while the registry activation switch remains off. Check the deployed revision and health using the established release process. No staged return routes or new options should be available in this state.
2. Inspect the serving configuration and traffic allocations. Confirm that every revision that can serve a request contains the shared guard, including any rollback target. Remove older revisions from every serving and rollback path. If any serving path is unknown, stop.
3. Independently verify the exact owner-approved registry hash, parent approval gates, synthetic new-report flow, parent-confirmed legacy continuation and migration behavior. Obtain the required activation review and authorize the switch separately.
4. Activate only on guard-capable revisions. The shared activation marker records an opaque pre-activation report-set key and generation. A previously cleared report is eligible for a parent continuation choice only when the current report set matches that snapshot and a bound completed session establishes training resumed before activation. A new report or household reset invalidates that choice. The parent may choose the staged path instead.
5. After activation, rollback only to a guard-capable revision. A revision with an inactive catalog must honor the shared marker and fail closed. Never direct traffic to a pre-guard version after activation; the marker cannot constrain code that does not read it.

No production household data is required for the verification fixtures. If evidence is missing or ambiguous, continuation is unavailable and the staged decision remains required.
