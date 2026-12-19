# Reviewing pull requests

This guide explains how pull requests (PRs) get reviewed in this repo. Every PR runs automatic checks and gets reviewed by CodeRabbit, an AI reviewer. A person still merges every PR, and Security approves changes to the files it owns.

## Before you open a PR

- If your change depends on a team decision that only a person can answer, like which names or limits to use, ask in the issue or PR and get an answer first.
- Until it's answered, open the PR as a **draft**: click the arrow next to **Create pull request** and choose **Create draft pull request**. CodeRabbit skips drafts, so nothing gets reviewed or merged too early. Once it's settled, click **Ready for review**.

## Automatic checks

Every PR to `main` runs two checks on its own:

- **CI:** installs the app's packages, runs the lint check (ESLint), and fails if a package has a critical security problem.
- **Dependency review:** fails if the PR adds or updates a package with a high or critical security problem.

Both must pass before merging.

The checks don't run the tests or Forge's own lint. Before you push, run the tests yourself from the `grill-lab` folder, and run `forge lint` there too if you changed `manifest.yml`:

```
npm test
```

## CodeRabbit review

CodeRabbit is an AI reviewer. It comments on your PR with possible bugs and security problems.

1. Open your PR as usual, or click **Ready for review** on a draft. CodeRabbit starts on its own.
2. If it hasn't started within a few minutes, comment `@coderabbitai review` on the PR.
3. Fix or reply to each of its comments. To fix something, commit and push to the same branch, and the PR updates automatically. CodeRabbit can be wrong. If you disagree, reply and say why.
4. Wait for it to finish before merging.

## What not to do

- Don't tick **Autofix** or **Commit to this branch** in CodeRabbit's comments. They let it change your code. Make fixes yourself so you know what changed and can test it.
- Don't treat a green CodeRabbit check as a finished review. A skipped review also shows green, so look for CodeRabbit's comment on the PR.
- Never put passwords, keys or real data in code, commits or PR comments. This repo is public.

## What still needs a person

- **Merging:** CodeRabbit doesn't merge. A person merges every PR once the checks pass and CodeRabbit has finished.
- **Security approval:** changes to files listed in [`.github/CODEOWNERS`](.github/CODEOWNERS), like `grill-lab/manifest.yml`, the workflows and `AGENTS.md`, automatically ask the Security team for approval. CodeRabbit's review doesn't count for these. Security must approve before the PR is merged.
- **Security checklist:** every PR description starts from the [PR template](.github/pull_request_template.md), which has a Security checklist. Fill it in honestly.
