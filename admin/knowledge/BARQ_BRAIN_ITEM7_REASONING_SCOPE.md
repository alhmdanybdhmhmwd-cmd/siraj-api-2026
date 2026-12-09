# BARQ Brain capability item 7 — reasoning and planning core

Status: working implementation draft, based on the owner's label **"عقل المساعد"**. The owner has authorized work on item 7, but has not yet approved a more detailed acceptance contract. This document must not be represented as an older owner-approved specification.

## Boundary with items 5 and 6

- **Item 5 — project portfolio management and guarded development:** preserve BARQ/BARQ_ADMIN separation, requirements and decision ledgers, source inspection, controlled code edits, isolated branches, tests, and draft repair proposals.
- **Item 6 — AI provider quality:** Gemini remains primary without VPN; Groq is explicit and optional; bounded retries, timeouts, diagnostics, and clear provider errors.
- **Item 7 — the assistant's reasoning core:** understand intent and context, plan work, manage dependencies and uncertainty, resume safely, choose only available tools, and evaluate whether evidence supports a completion claim. It must not duplicate or weaken the safeguards of items 5 and 6.

## Initial cognitive workflow

1. **Understand:** identify the actual request, whether it is a question, continuation, status check, diagnosis, plan, code change, or consequential action.
2. **Scope:** identify BARQ, BARQ_ADMIN, or an explicitly cross-project task. Preserve each product's independent roadmap, data ownership, and decisions.
3. **Remember:** use the latest verified conversation/task checkpoint and relevant accepted decisions. Do not treat old or stale notes as current proof.
4. **Plan:** define the outcome, smallest complete steps, dependencies, risks, blockers, and verification criteria.
5. **Act safely:** use only connected tools that exist and are authorized. Keep code changes isolated and reversible where possible. Never infer approval from a previous unrelated action.
6. **Verify:** test the exact changed revision, inspect failures, and keep source, CI, Preview, device, and owner-acceptance evidence separate.
7. **Resume and report:** persist task ownership, checkpoints, next action, evidence references, and idempotency; report what is complete, pending, blocked, and unknown.

## Output contract

- Give a concise rationale and evidence summary, not hidden chain-of-thought.
- Separate confirmed facts, assumptions, and unknowns.
- For code changes, name the exact paths and tested commit SHA.
- For a plan, do not claim execution. For a queued task, do not claim completion.
- Do not claim a repair is successful until its required tests pass.
- Do not merge, deploy, mutate production data, change secrets/permissions, spend money, or deliver a release artifact without action-specific owner approval.

## Initial acceptance criteria

- A short follow-up resumes the latest relevant task rather than restarting unrelated work.
- A request mentioning both apps keeps each task, source, roadmap, and test attached to the correct project.
- Conflicting or stale decisions are surfaced with evidence; no silent selection of an unsupported winner.
- Complex work is decomposed into ordered steps with dependencies and verification criteria.
- Missing tools or evidence produce an explicit blocker and a safe next step, not a fabricated action.
- A task can be resumed from durable checkpoints without duplicating a completed effect.
- Completion reports distinguish source edits, passing tests, Preview verification, device testing, and owner acceptance.
- The assistant never reveals hidden chain-of-thought or secrets.

## Current implementation evidence — 2026-12-09

- Added a reasoning/planning policy to BARQ Brain's system context in `admin/worker.js`.
- Added a regression test in `admin/worker.test.mjs` for the policy contract.
- This is an initial prompt-level cognitive foundation only. It does not prove autonomous planning, tool orchestration, durable cross-conversation memory, live Preview behavior, or end-to-end task resumption. Those require separate implementation and tests.
