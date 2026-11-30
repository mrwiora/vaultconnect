# PLAN: the Strix workflow (`fix/strix-workflow`)

Status: **workflow added**; waiting for the owner's `STRIX_LLM`/`LLM_API_KEY` and a run on GitHub.

## Goal

The Strix AI penetration test as in tpm2-trust/assh and tpm2-trust/kira, same file: Strix's
official GitHub Actions setup (docs.strix.ai/integrations/github-actions), made explicit.

## Steps

- [x] 1. `.github/workflows/strix-security-scan.yml`, aSSH's file unchanged: manual runs
      (quick/standard/deep, standard by default) always; pull requests only from a branch ending
      in `pentest`; `fetch-depth: 0`; PRs `--scope-mode diff --diff-base origin/<base_ref>`,
      manual runs `--scope-mode full`; Strix's console in `strix_runs/console.log`, uploaded;
      exit 0 clean, 2 findings, 1 error - anything but 0 fails the job; provider refusals
      (`ModelRefusalError`, usestrix/strix#1295) counted in the summary and the PR comment.
- [ ] 2. The owner sets the repository secrets `STRIX_LLM` (LiteLLM model name) and
      `LLM_API_KEY`; optional `PERPLEXITY_API_KEY`.
- [ ] 3. A manual run (`gh workflow run strix-security-scan.yml --ref fix/strix-workflow`).

## Open questions

- None: `vendor/hash-wasm` is in the scan's tree (manual runs scan everything).
