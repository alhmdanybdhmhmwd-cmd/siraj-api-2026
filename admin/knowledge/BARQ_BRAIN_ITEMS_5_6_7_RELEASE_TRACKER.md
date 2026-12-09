# BARQ Brain — consolidated items 5, 6 and 7 release tracker

Last reconciled: 2026-12-09

## Release rule

The owner explicitly requested that fixes for capability items 5, 6 and 7 be collected and released together once. Keep work on isolated branches while developing and testing. Do not merge any of these workstreams separately, do not deploy a partial result, and do not create a release APK before the complete bundle passes its acceptance gates and the owner gives action-specific approval.

## Item 5 — project portfolio management and guarded repair

- PR #58: merged at `2df1479194471ae5f7b9ecaf9931f6be3451c1ec`; Railway Preview deployment and observed service health succeeded.
- Live knowledge indexing/retrieval and cross-project retrieval isolation: still unverified.
- PR #59: open Draft documentation update; not merged.
- PR #60: open Draft guarded-repair expansion for BARQ and BARQ Admin. Its previous mobile-quality failure was caused by Dart formatting in `admin/mobile/lib/main.dart`; formatter output was applied on the PR branch as commit `3c07efefd3c8a34f3594b779111d22efb112f9a3`.
- On PR #60 head `3c07efefd3c8a34f3594b779111d22efb112f9a3`: Backend tests passed; `admin-quality`, security, isolation and recovery jobs passed; `admin-mobile-quality` was still running at the time of this record. Re-check final conclusion before claiming the PR passes.
- No PR #59/#60 merge or deployment is authorized by this tracker.

## Item 6 — AI provider quality

Branch: `feat/barq-brain-item6-ai-quality-2026-12-09`

Latest verified branch head: `4579d0ce96cd84a02a5591ad5b5206a2f383cfc9`

- Added bounded network retry for transient Gemini fetch/network failures (one retry in the Gemini configuration).
- Preserved Gemini as the default provider; Groq remains optional and is never used as an automatic fallback.
- Added diagnostics and clear Arabic network-error classification stating Gemini does not require VPN.
- Added regression tests for recovery after a network interruption, bounded retry, disabled retry, and prevention of silent Groq fallback.
- Backend tests for the exact latest item-6 head: run `48194446717` — SUCCESS.
- Live Gemini request/credential connectivity in Railway Preview has not been verified. Do not deploy the item-6 branch separately to perform that test; include the changes in the single combined release candidate and test in the approved isolated Preview window.

## Item 7 — assistant reasoning and planning core

Branch: `feat/barq-brain-item7-cognitive-core-2026-12-09`

Reasoning implementation commit: `4f4375750814666a65953bd40ec5cd65f4882bf1` (the tracker itself was then committed as `2d9cd36bf4099e8c6791a20a92e8e76f3b8ea243`)

- Added the bounded reasoning/planning policy and deterministic request classifier in `admin/brain_reasoning.js`, integrated into `admin/worker.js`.
- The classifier identifies continuation, engineering, diagnosis, status, project scope, complexity, and approval-required actions; the execution scaffold separates understand, resume, inspect, plan, execute, verify, and checkpoint. Explicit no-merge/no-deploy wording is respected.
- Added bounded prior-checkpoint loading to the server task worker. It retrieves the latest checkpoint only within the task's workspace, passes a capped prior answer and next action as explicitly untrusted context, and preserves the existing task lease/checkpoint ownership guards.
- Added Arabic/English, cross-project, approval-boundary, continuation, worker integration, bounded checkpoint parsing, and checkpoint-context tests in `admin/brain_reasoning.test.mjs`.
- Latest tested source/test head: `5912f977c0bdcee18108fece215eac70583bd176`; Backend tests run `48200488762` — SUCCESS, 619 passed, 0 failed.
- Scope document: `admin/knowledge/BARQ_BRAIN_ITEM7_REASONING_SCOPE.md` updated with this evidence. This is a bounded reasoning and checkpoint-resumption foundation, not proof of full autonomous tool orchestration, actual interrupted-worker recovery, live Preview behavior, or phone acceptance.

## Combined release acceptance gates

1. Resolve item-5 live knowledge indexing/retrieval evidence and prove shared-source visibility plus private-source isolation for both projects.
2. Confirm PR #60's final Admin mobile-quality result and preserve its Backend/Admin/security/isolation/recovery test evidence.
3. Verify item-6 exact-head tests and test a real Gemini request on the combined isolated Preview candidate. Confirm no silent Groq fallback and that Gemini works without VPN; do not alter the existing BARQ consumer network route.
4. Verify item-7 reasoning-policy tests and extend behavioral tests for continuation, project scope, stale/conflicting decisions, plan/verification accuracy, and durable task resumption.
5. Integrate the three workstreams into one reviewable release candidate and run the full relevant CI suite against its exact HEAD.
6. Perform combined Preview smoke/behavior tests and record evidence. Preview deployment itself remains approval-gated.
7. Present one final combined change summary and obtain explicit owner approval before the single merge/deploy/release sequence.

## Explicitly not done

- No individual merge of PR #59 or PR #60.
- No merge of item-6 or item-7 branches.
- No production deployment, Preview deployment of these new branches, database migration, secret change, APK build, or release.
- No claim of physical-device testing or owner acceptance.
