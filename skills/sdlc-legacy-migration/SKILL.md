---
name: sdlc-legacy-migration
description: Incremental re-engineering and legacy-migration protocol inside the 7-phase SDLC flow (Strangler Fig, characterization tests, verifiable gates). Use when upgrading language/framework versions, decoupling legacy modules, or migrating existing logic to a modern stack.
---

# SDLC Legacy Migration Skill

Use this skill when the task is upgrading language or framework versions, decoupling legacy
modules, or migrating existing logic to a modern architecture without interrupting the system.

## Non-negotiable principles

1. **One bounded batch per cycle.** Never migrate the whole repository at once. Work on a
   single module, service or domain, as defined in `state.migration`.
2. **Parity before optimization.** Preserve current observable behavior (contracts, side
   effects, error handling) before introducing functional improvements.
3. **Characterization tests are mandatory.** No legacy code is modified or replaced until its
   behavior has been captured by verifiable tests.
4. **Strict isolation and scope.** Modify only the files declared in `scopePaths`, on a
   dedicated branch or worktree. The guard hook asks before any out-of-scope source edit.
5. **Escalate early.** On ambiguous business rules, hidden coupling to critical data, or
   repeated failures (`strikes >= 3`), stop and emit `HUMAN_REVIEW_REQUIRED`.

All state goes through `scripts/sdlc-state.mjs` (`migration-init`, `migration-batch`,
`migration-verify`) — never hand-edit `sdlc-metadata.yml`.

---

## Protocol by SDLC phase

### Phases 1–2 — Prepare & Define
- Inventory candidate modules, inbound/outbound dependencies, SQL queries, queues and external
  integrations.
- Document implicit business rules and detected edge cases in the requirement artifacts
  (FR / NFR).
- Classify each module's risk (`low`, `medium`, `high`) and define a migration order that
  avoids circular dependencies.

### Phase 3 — Design
- Record technical decisions and version/library mappings in `docs/design/ADR-*.md`.
- Split the migration into atomic batches in `docs/design/implementation-plans/PLAN-*.md`,
  specifying:
  - the exact `scopePaths` allowed for the batch;
  - the coexistence strategy (`strangler-fig`, `in-place-upgrade`, `parallel-run`);
  - acceptance criteria and a rollback plan.
- Requires explicit human approval if the batch touches database schemas, authentication, or
  financial/core logic.

### Phase 4 — Develop
1. **QA baseline:** generate or run the characterization tests against the legacy code
   (`migration-verify --char-tests passed --suite <path>`).
2. **Incremental transformation:** apply mechanical or translation changes to the target
   stack only inside `scopePaths`.
3. **Local verification loop:** run build, linter and test suite, and record the result with
   `migration-verify --build-ok … --lint-ok … --tests-ok …`.
   - On failure, log a strike with `gate-log --phase develop --gate build-verify --verdict FAIL`
     and fix using the exact error.
   - At 3 strikes, stop advancing and escalate to a human.

### Phase 5 — Verify
- Run full regression, static/dynamic analysis and independent code review.
- Confirm there are no hardcoded secrets, no public-contract degradation, and no modified
  files outside `scopePaths`.

### Phases 6–7 — Release & Operate
- Produce release notes tracing legacy module → ADR → PLAN → executed tests.
- Suggest a gradual rollout / feature flag (the human executes it) and monitor telemetry and
  errors after the cutover.

---

## Batch exit checklist

Before marking a batch `completed` or advancing the phase:
- [ ] `scopePaths` respected 100% (no collateral changes).
- [ ] `charTestsStatus` is `"passed"`.
- [ ] `buildOk`, `lintOk` and `testsOk` are `true`.
- [ ] If human approval is required, `humanApproved` is `true`.
- [ ] Batch summary recorded in `migration.batches`.
