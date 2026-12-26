# Project Agent Instructions — opencode-model-failover

Lab-wide rules live in `~/AGENTS.md`; read them first. This file covers only
project-specific instructions for **opencode-model-failover**.

- Owner: Oracle
- Target: opencode-plugin
- Lifecycle stage lives in `PROJECT.md` (`x-lab-stage`) and the lab registry.

## Work rules

- Keep `PROJECT.md`, `docs/index.md`, and `docs/log.md` current.
- `eval/evaluate.sh` is the proof gate. Do not claim readiness without running
  it and recording the result under `eval/results/`.
- Never store secrets in this repository or `deploy/`.
- Promote only with `~/lab/bin/lab promote opencode-model-failover <version>`; do not deploy
  from Oracle.

## Verification

```bash
~/lab/bin/lab eval opencode-model-failover
~/lab/bin/lab validate docs
```
