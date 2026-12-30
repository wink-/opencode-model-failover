# Evaluation Criteria

## Objective gate
`eval/evaluate.sh` must exit 0: the unit suites pass and the OKF docs validate. When OpenCode >= 2.6.7 is installed locally, `bash scripts/isolated-load.sh --fail-closed` must also pass (plugin active, status tool listed, invalid options rejected at load); it is not part of `evaluate.sh` because it needs the server binary.

## Judgment rubric
Score each applicable criterion from 0 (poor) to 2 (strong).

| Criterion | Weight | Score (0-2) | Notes |
| --- | --- | --- | --- |
| Clarity of purpose and scope | 1 | | |
| Correctness and safety of routing | 2 | | |
| Usability / configuration clarity | 1 | | |
| Observability and diagnosability | 1 | | Reason-code counters, status tool without ids, stream restart handling, precise failure-mode docs |
| Maintainability, tests and docs | 1 | | |
| Rollback / disable readiness | 2 | | |

## Verdict
- [ ] Pass — ready to promote
- [ ] Needs work — return to `lab`
