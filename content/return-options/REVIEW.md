# Candidate return options for content review

Status: **owner-approved project content, inactive**. `reviewed.json` has the same session contents as the independently reviewed candidate; only its review status changed. The independently reviewed source packet's SHA-256 is `be02ba0659fd24d2daa2703748bae0e6eb1f168e97dae44845183a0275bf9679`; the normalized `candidate.json` is semantically identical. The approved `reviewed.json` SHA-256 is `0968185a9c7574a362a1cd183c2435479f829740100dbabc6f0babe09cfbd6df`. The parent must separately approve the relevant exact card and session versions. This packet is not clearance for an individual.

The exact templates, card versions and unchanged card doses are in `candidate.json`.

- Technique: set-position alone, with the starter warm-up and cool-down. The card's specification describes it as a technique rung and explicitly marks it demo content requiring owner approval. Review the session and its suitability as a technique-only option.
- Part volume: set-position followed by head-height catch, with the regular quick-feet session's warm-up and cool-down. This omits wall-chest-pass from that session and leaves the two included card doses unchanged. Review whether the subset, ordering, equipment and omission are appropriate; head-height catch requires gloves and a soft ball.
- Plan: the existing quick-feet, strong-arms session is an exact reference for the parent's decision to return to the approved weekly plan. This does not replace the separate approvals for ordinary sessions and their cards.

No numerical dose, clinical threshold or progression rule is inferred from the return-to-sport literature. A new pain report invalidates the return decision. If an exact option is unavailable, stale, not reviewed or not parent-approved, rest remains the fallback.

Only one candidate is proposed for each reduced stage. The current library has no reviewed maintenance-session catalog, and the set-position easier prose is not a separately versioned card. No second unchanged-dose subset has yet been reviewed as a return option. More choices require distinct exact templates and their own review rather than an inferred dose or a duplicate label.

## Activation and rollback boundary

The registry is pinned but activation remains disabled, so production retains the existing pause and clearance behavior. Once a reviewed catalog is activated, a durable shared marker makes guard-capable instances without that catalog fail closed. This marker is monotonic and survives a household reset; a later catalog loss does not silently restore legacy clearance.

The marker cannot protect against an older server version that predates the guard. Before any production activation, all serving instances must run a guard-capable version, and an independently reviewed deployment and rollback procedure must prevent traffic returning to older versions. Owner policy permits parent-confirmed continuation only where records establish training resumed after a pre-feature clearance; new reports invalidate it. Live activation remains separate from this content decision.
