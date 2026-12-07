# Reviewed course packages

These are private server assets, not files for the frontend public directory.

The initial `fraction-garden/1` package archives the real OpenMAIC generation and
the subsequently reviewed classroom. Its HTML is a reference, not a trusted
StudyC player: it still contains local grading and temporary state. MKT-003 must
adapt display/interaction to the StudyC session before exposing the course.

`src/market-courses/catalogue.ts` pins reviewed package content hashes. A manifest
claiming `reviewed` cannot approve itself. Run `pnpm market:verify` from `server/`
to verify pinned releases, or add `--candidate <directory>` to inspect an authoring
package without publishing it. Commit content revisions under a new version and
review their new pin. Keep this directory next to `dist/` in server distributions.

Do not store learner cards, uploaded private documents, test answers, cookies,
provider configuration or access tokens here. The textbook is referenced as a
source for original teaching content; the full textbook PDF is not redistributed.
