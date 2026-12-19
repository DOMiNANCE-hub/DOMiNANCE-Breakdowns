# DOMiNANCE Breakdowns — Physiology

A bright, premium, lightweight reading site with **27 slide-audited CVS topics** and a growing **Respiratory Physiology** subject (early preview), responsive cards, topic switching, search, saved reviewed status, section navigation and light/dark mode.

**This is a content-expanded educational beta, not a literal reproduction of the source PDFs.** The 277-slide mapping and corrections are documented in `SLIDE_COVERAGE_REVIEW.md`; figure-by-figure equivalence and actual browser rendering still require pre-release visual verification.

## Launch
Open `index.html` in a browser. No install or network required except optional Google Fonts, which fall back to system fonts. To test over HTTP: `python -m http.server 8000` and open `http://localhost:8000`.

## Edit a topic
Each chapter is a Markdown file in the repository root (`<slug>.md`, listed in order in `CVS_TOPIC_MAP.csv`). After editing, regenerate `content.js` with `python build.py` (install the pinned build dependency once with `pip install -r requirements.txt`) and commit both files. The website itself is static and has no runtime dependencies.

## Subjects
Each subject is described by one file in `subjects/` (`cvs.json`, `respiratory.json`): its route, name, groups, lecture documents and, for new subjects, its planned chapter list. The build reads these files, so adding a subject needs no change to `app.js`. CVS chapters stay in the repository root (listed in `CVS_TOPIC_MAP.csv`) so their URLs and students' saved progress are unchanged. New subjects keep their chapters in `chapters/<subject>/<slug>.md`; a chapter with `"status": "planned"` shows as "In preparation" and is not linked.

## Core Breakdown and Deep Dive
Respiratory chapters are written once, with Deep Dive passages marked in the same file. Students switch between the two learning modes at any time; the choice is remembered (`dom-depth`) and the reading position is kept.

- `## Heading {deep}` makes a whole section Deep Dive only; add `{syllabus}` when it teaches syllabus content beyond the lecture.
- `:::deep Title` … `:::` is a Deep Dive passage. With a title, Core Breakdown shows an "Explore deeper" opener so one idea can be explored without switching modes. `:::core` … `:::` appears in Core only.
- Teaching components: `:::big-picture`, `:::concept-builder`, `:::connect`, `:::think`, `:::clinical`, `:::dont-confuse`, `:::lecture-note`.
- In Understanding Checks, `<p data-recall>` hides the options until the student has tried to answer from memory.
- `<!-- concepts: id, id -->` under a heading and `data-concepts="id"` on an answer link the text to the concept registry in `concepts/<subject>.json`.

`audit_quality.py` checks that each chapter still makes sense in Core Breakdown alone (balanced markers, no stray authoring syntax, core questions and sections present).

## Catalogue for other DOMiNANCE apps
`python build.py` also writes `catalogue/knowledge.json`: every subject, chapter, section and question with stable ids, depth, lecture slide references, syllabus references, concept links and verification status. It contains academic content only, never student data. Slide-by-slide and syllabus-by-syllabus audits for Respiratory are in `audits/respiratory/`.

## Automated checks
Every pull request and every push to `main` runs `.github/workflows/ci.yml` on GitHub. No local setup is needed. It:
- rebuilds `content.js` and fails if the committed file is out of date;
- runs `audit_quality.py` (markup nesting, Understanding Check completeness, anchors, alt text, figure credits, student-facing wording, and the regression guards in `tests/content_guards.json`) and its self-tests in `tests/test_audit_quality.py`;
- syntax-checks every script;
- runs `tests/browser_smoke.js` in Chromium: every chapter of every subject at 320, 360, 390, 768 and 1280 px plus phone emulation, reading modes, equations, lecture pages, search, theme, reviewed status, glossary, media players, the figure viewer, and blocked or corrupted browser storage.

The workflow only reads the repository; it never commits or deploys.

## Deploy
Create a GitHub repo containing these files. Import it into Vercel as a static site with output directory root, no build command required (or use `python build.py` locally before pushing).

## Content coverage & accuracy
- `CVS_TOPIC_MAP.csv`: each topic's lecture file and slide page mapping.
- `ACADEMIC_QA.md`: important errors, ambiguities and corrections.
- `SLIDE_BY_SLIDE_AUDIT.csv`: 277 entries documenting slide titles, topic destinations and correction flags.
- `SLIDE_COVERAGE_REVIEW.md`: the slide-review summary with 48 high-impact interpretation/correction notes.
- `REVIEW_RELEASE_NOTES.md`: what was completed, what remains unverified, and publishing steps.
- `CLAUDE_HANDOFF.md`: one-shot handoff prompt for content expansion and testing.

## Branding
The text wordmark is a placeholder until the approved DOMiNANCE asset is available. Do not replace the gold lowercase i with an emoji or an invented Caduceus.
