# AI transcripts

Transcripts of the AI-assisted development sessions for ReviewLens, kept here as the project requires (PRD §9.7). Dead ends and failed approaches are left in.

## What is here

| File | Session |
|---|---|
| `2026-10-23-session-1-understand-repo-and-plan.md` | First session: understanding the repo, the stories and the design |
| `2026-10-25-session-2-sprint-1-build-and-review.md` | Sprint 1 work: auth, data model, targets, tests, reviews of teammates' PRs |
| `2026-11-04-sprint-2-melna-prompt-eval-and-reviews.md` | Sprint 2 (Nov 4 to 17): the review summary (S2-008), the system prompt and refusal reasons (S2-013), the eval checks and the live eval (S2-014, S2-015), the numbers-question fix (S2-011), reviews of teammates' PRs, local setup (Docker test database), demo preparation |
| `2026-11-10-sprint-2-reviewlens-qa.md` | Sprint 2 (S2-004, S2-009): scope-guard evaluation set and the review Q&A interface |
| `2026-11-16-sprint-2-active-target-switching.md` | Sprint 2 (S2-017): switching the active AnalysisTarget |
| `2026-11-17-session-3-sprint-2-build-review-and-demo-prep.md` | Sprint 2 work: ingestion status and skipped reasons, the Q&A review tools, the scope-guard pipeline test, reviews of teammates' PRs, demo preparation |
| `2026-11-19-sprint-3-reopen-delete-analysis-and-qa-history.md` | Sprint 3 (S3-004, S3-005, S3-007, S3-008): reopening and deleting a saved analysis, the Q&A history frontend, the question-count fix |
| `2026-11-28-sprint-3-review-story-contract-and-exports.md` | Sprint 3 new feature, issue 7 (review story exports): the story JSON contract and fixture it builds on, the export menu and Markdown exports, the header Export menu |
| `2026-11-17-session-4-sprint-3-build-review-and-demo-prep.md` | Sprint 3 (Nov 17 to Dec 1): CSV and Markdown export (S3-017 to S3-019), the refactor, the Review Story sampling and counting engine, reviews of teammates' Sprint 3 PRs, the Review Story time limit, quote link and PowerPoint download, the dev-to-main PR, demo preparation |
| `2026-11-17-sprint-3-melna-filters-evidence-and-story-prompts.md` | Sprint 3 (Nov 17 to Dec 1): browsing and filtering the review dataset (S3-015, S3-016), supporting evidence and matching reviews (S3-013, S3-014), the Review Story model prompts and reply checks (story issue 5), reviews of teammates' Sprint 3 PRs, Sprint 2 and Sprint 3 demo preparation |

The first two sessions are by the developer who owns S1-009 and S1-014 to S1-018; the Sprint 2 and Sprint 3 ones named `melna` are by the developer who owns S2-008, S2-013 to S2-015 and S3-013 to S3-016. All are with Claude Code. Other team members add their own sessions here, the same way.


## What was changed before they were committed

Each file was exported from the tool's saved session and then scrubbed. The conversation itself is not edited.

- **Removed secrets:** every value from the project's `.env` files, database connection strings, JWTs, Supabase keys, GitHub and API tokens, bearer tokens, key and password assignments, the Supabase project id, and personal email addresses. Each is replaced by a marker such as `[REDACTED]`.
- **Shortened:** a command's output longer than 3,000 characters is cut, with a note saying how much was left out.
- **Left out:** the assistant's internal reasoning blocks and any images (screenshots).
- **Local paths:** the username in file paths is replaced by `<user>`.

Test values that appear in tests (for example `user:pass@...` in a link that must be rejected) are fake and were left as they are.

## Adding a transcript

1. Export the session from your tool. Claude Code saves each session as a JSON-lines file under `~/.claude/projects/`.
2. Convert it to readable text and remove everything listed above. Check the result by searching it for `postgres`, `eyJ`, `sb_`, `api_key`, `password`, `@` and your own `.env` values.
3. Add it here as `YYYY-MM-DD-<short-name>.md` and mention it in the PR.

Never commit a raw session file: it can contain secrets and personal data.
