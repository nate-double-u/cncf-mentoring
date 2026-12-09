# LFX Mentorship Intake — Admin Guide

This guide is for CNCF staff and program administrators who manage the LFX
Mentorship proposal intake process. For mentor/maintainer instructions, see
the [LFX Mentorship README](../README.md#how-to-propose-a-program).

## Table of contents

- [Overview](#overview)
- [Getting started](#getting-started)
- [Term lifecycle](#term-lifecycle)
  - [Opening a new term](#opening-a-new-term)
  - [Closing a term](#closing-a-term)
- [Reviewing and approving proposals](#reviewing-and-approving-proposals)
- [Running the export](#running-the-export)
- [After the export](#after-the-export)
  - [Uploading to LFX with the uploader](#uploading-to-lfx-with-the-uploader)
- [Managing configuration](#managing-configuration)
  - [terms.yml](#termsyml)
  - [approvers.yml](#approversyml)
  - [quotas.yml](#quotasyml)
- [Project board](#project-board)
- [Secrets and setup](#secrets-and-setup)
- [Troubleshooting](#troubleshooting)

---

## Overview

The intake automation carries a program proposal from a GitHub issue through to
the LFX Mentorship platform. Most of the pipeline runs on its own; a few steps
are yours. In order:

1. **Proposal filed.** A maintainer or mentor opens an issue with the proposal
   form. Its card lands in the board's `Inbox`.
2. **Validation (automated).** On every edit a bot checks the form and sets
   `Validation Passed` or `Validation Failed`, commenting on anything to fix.
3. **Maintainer approval.** A project maintainer comments `/approve`. It is
   granted automatically when the proposer is themselves a maintainer.
4. **Mentor confirmation.** Each listed mentor comments `/confirm`. A mentor who
   filed the proposal is auto-counted for their own slot.
5. **CNCF approval (you).** Once the above are green, you review the proposal and
   comment `/cncf-approve`. See [Reviewing and approving
   proposals](#reviewing-and-approving-proposals).
6. **Export (you).** You run the LFX Export workflow for the term and merge the
   PR it opens. See [Running the export](#running-the-export).
7. **Post to LFX and record URLs (you).** Once the term's programs are on the LFX
   platform, you comment `/lfx-url <url>` on each issue to record its link and
   advance its card, then merge the `chore: record LFX URLs` PR. See [After the
   export](#after-the-export).
8. **Track (you).** You move each card through the post-export board columns as
   its program progresses on LFX. See [Project board](#project-board).

Steps 2 through 4 need nothing from you. Your hands-on work is steps 5 through 8,
plus [opening](#opening-a-new-term) and [closing](#closing-a-term) each term.
Configuration (who can approve, per-project quotas, the term list) lives in
[a few YAML files](#managing-configuration).

---

## Getting started

Before you can administer the program, make sure you have:

- **Write access to `cncf/mentoring`.** It lets you run workflows, merge
  PRs, and manage issue labels.
- **Your GitHub handle in `global_approvers`.** This is separate from repo
  access: only handles listed under `global_approvers` in
  [`approvers.yml`](approvers.yml) can use `/cncf-approve` and `/lfx-url`. Open a
  PR adding yours (or ask a current global approver to) and merge it. See
  [approvers.yml](#approversyml).
- **Access to the LFX Mentorship platform** to create programs and retrieve their
  URLs. See the
  [LFX Mentorship documentation](https://docs.linuxfoundation.org/lfx/mentorship).

For the term-setup tooling only (see [Opening a new term](#opening-a-new-term)),
you also need the [`gh` CLI](https://cli.github.com/) authenticated with project
scope (`gh auth refresh -s project,read:project`),
[Node.js](https://nodejs.org/), and a one-time
`npm install --no-save --ignore-scripts js-yaml@4.3.0` in the automation
directory. The day-to-day steps (approve, export, record URLs) run entirely on
GitHub and need none of this.

For the LFX uploader (see [Uploading to LFX with the
uploader](#uploading-to-lfx-with-the-uploader)) you need the same `gh` and
Node.js setup, with `marked` added to the one-time install
(`npm install --no-save --ignore-scripts js-yaml@4.3.0 marked@18.4.0`), and the
[`lfx` CLI](https://github.com/linuxfoundation/lfx-cli) logged in to the LFX
environment you will use. `rsvg-convert` is only needed if a project's logo
exists solely as an SVG.

New proposals arrive as issues labeled `lfx mentorship` and `Proposal` and appear
in the `Inbox` column of the
[project board](https://github.com/orgs/cncf/projects/93), so watch the board or
your issue notifications to see what needs attention.

---

## Term lifecycle

### Opening a new term

1. **Scaffold the term folder and list the term:** Generate
   `programs/lfx-mentorship/<year>/<NN-Mon-Mon>/` (its `README.md` timeline and
   the `project_ideas.md` redirect notice) from a per-term config, and add the
   term to `terms.yml` (the proposal dropdown source).

   ```bash
   cd programs/lfx-mentorship/automation
   cp term-setup.example.yml terms/2027-t1.yml   # then edit term.number + schedule dates
   node bin/scaffold-term.js terms/2027-t1.yml --dry-run   # preview
   node bin/scaffold-term.js terms/2027-t1.yml             # write the files
   ```

   The `schedule` dates are entered once in the config and drive both the README
   timeline and the `terms.yml` entry (derived as `YYYY Term N (Mon-Mon)`), so
   nothing is typed twice. The tool refuses to overwrite existing folder files
   unless you pass `--force` (the `terms.yml` insert is idempotent), and prints
   the git/PR steps when it's done. Commit the folder and `terms.yml` in one PR.

2. **Populate the term admin board:** Create the term's admin tracking board (the
   recurring ~62 setup/checklist issues, e.g.
   [board #90](https://github.com/orgs/cncf/projects/90)) once from a template,
   then let the tool fill it. Unlike the rest of the automation, this runs
   locally; do a one-time `npm install --no-save --ignore-scripts js-yaml@4.3.0`
   in the automation dir, and make sure `gh` has project scope
   (`gh auth refresh -s project,read:project`).

   1. Create the board by copying the previous term's board (open it → `•••` →
      **Make a copy** → set the owner, **uncheck Draft issues**). The copy brings
      the `Status` column (with a `Todo` option), the `Start Date` and `Due Date`
      date fields, and the Activities/Roadmap/Kanban views — without any issues.
      Copying is the only way to carry the views: GitHub has no API to create a
      project view, so the tool can't (and doesn't) set them up. (First time only,
      with nothing to copy: create a board, add `Start Date` + `Due Date` **date**
      fields via `•••` → Customize fields → New field → Date, and add any views by
      hand.) Copy the new board's URL. Copying does not carry the source board's
      repository links, so the new board won't appear on the repo's Projects tab
      until you link it: `gh project link <number> --owner cncf --repo
      cncf/mentoring`.
   2. Add `repo` (e.g. `cncf/mentoring`) and `project` (the board URL) to the
      term config, then populate:

      ```bash
      node bin/populate-term-board.js terms/2027-t1.yml --dry-run   # preview the plan
      node bin/populate-term-board.js terms/2027-t1.yml             # create + populate
      ```

   The tool creates each issue, nests the sub-issues, adds every card to the
   board, and sets Status + Start/Due from the schedule, recording the run in a
   local manifest (`.runs/`, gitignored). Preview with `--dry-run` and confirm
   the plan before you apply: on `cncf/mentoring` there is no tooling undo (the
   `teardown` helper is a development-only safeguard and refuses to run against
   production), so a mistaken run has to be cleaned up by hand.

   An interrupted run (crash, rate limit, network drop) can be continued
   with `--resume`: issues the manifest recorded are skipped after being
   verified against the current plan, the last recorded one is re-verified
   (its nesting, board card, or dates may have been lost in the crash), and
   the rest are created from the current files, as a fresh run would. If a
   create succeeded but the crash prevented recording it, resume detects the
   unrecorded issue and refuses with instructions to adopt or close it,
   instead of creating a duplicate. Two things to know about the
   copied board: it can carry over **built-in workflows** from the source board
   (e.g. "Auto-add sub-issues to project", which races the tool's own board
   adds — the tool treats an already-added card as success), and the double-run
   guard counts every issue carrying all four admin labels, so a hand-labelled
   issue (like the term's scheduling issue) can trip it; `--force` is the
   escape hatch once you've confirmed the count is explained.

3. **Sync the dropdowns:** Run the **Sync CNCF Projects from Landscape**
   workflow manually (Actions → **Sync CNCF Projects from Landscape** → Run
   workflow), or wait for
   the Monday cron. This propagates the new `terms.yml` entry into the term
   dropdown in the issue form. (The export workflow needs no sync — it
   validates its term input against `terms.yml` when you run it.)

4. **Announce the term:** Post to the CNCF blog, Slack (#mentoring), and
   social media. Include a link to the issue form.

PRs touching a term folder get the `Term N: <months>` label automatically —
`.github/labeler.yml` matches every year. Only the per-year label (added once at
the start of a new year) is still listed explicitly there.

### Closing a term

1. **Remove the term from `terms.yml`** so no new proposals can be filed
   for it.

2. **Run the landscape sync** to update the issue form dropdown.

3. Existing open proposals for the closed term remain open — close them
   manually or leave them if they'll carry over to a future term.

---

## Reviewing and approving proposals

Before using `/cncf-approve` on a proposal, verify:

- [ ] Validation is currently passing (green `Validation Passed` label) — the
  bot refuses `/cncf-approve` on a proposal in the `Validation Failed` state
- [ ] A project maintainer has commented `/approve` (`Maintainer/Contribex
  Approved` label is present) — or the proposer is themselves a project
  maintainer, in which case validation grants it automatically
- [ ] All listed mentors have commented `/confirm` (`Mentors Confirmed`
  label is present) — a mentor who filed the proposal is auto-counted for
  their own slot
- [ ] The program description is appropriate and clearly scoped
- [ ] If the issue has the `Over Quota` label, confirm the project is aware
  they're over the per-term limit and the exception is intentional

To approve, comment `/cncf-approve` on the issue. The bot will:
- Add the `CNCF Approved` label
- Remove the `Awaiting CNCF Admin Approval` label
- Update the project board status

> [!NOTE]
> **Edits after approval reset the content approvals.** If a proposal is edited
> so that a form field changes (a "material" edit) after maintainer or CNCF
> approval, validation clears those approvals and posts a comment tagging the
> prior approver(s) to re-review — **whether or not the edit leaves validation
> passing**. When the edit still passes, the `Awaiting …` labels are re-added;
> when it fails, they aren't (nothing should read as "waiting"), but the
> maintainer/CNCF approvals are cleared just the same, so nothing stale carries
> over. Cosmetic edits (whitespace, re-triggering validation) don't reset
> anything. Mentor confirmations persist across content edits; adding or swapping
> a mentor re-opens confirmation for the new mentor only. This means a maintainer
> who is the proposer keeps their approval across their own edits that still pass
> validation (re-granted automatically); an edit that breaks validation clears it
> until they fix it, and a CNCF admin must always re-approve after a material edit.
>
> `/cncf-approve` additionally requires the proposal to be **currently passing
> validation**: the bot refuses it in the `Validation Failed` state, so an
> approval can't be finalized on a regressed proposal.

Only users listed in `approvers.yml` under `global_approvers` can use
`/cncf-approve`.

---

## Running the export

The export workflow is triggered manually:

1. Go to **Actions → LFX Export → Run workflow**
2. Enter the term exactly as listed in
   [`terms.yml`](./terms.yml), e.g. `2027 Term 1 (Mar-May)` — a typo fails
   fast with an error listing the active terms
3. Click **Run workflow**

The workflow:
- Finds all open issues for the selected term with the `CNCF Approved` label
- Generates three files in `programs/lfx-mentorship/<year>/<term>/`:
  - `lfx-export.json` — structured JSON for LFX bulk import
  - `README.md` — human-readable list of accepted programs
  - `lfx-tracking.csv` — flat CSV with mentor details for your tracking
    spreadsheet
- Opens a PR with the generated files
- Comments on each exported issue with a link to the export
- Adds the `Exported` label to each issue
- Updates the board status to "Exported"

If you re-run the export for the same term, it creates a new PR (or updates
the existing branch if the previous PR wasn't merged).

---

## After the export

1. **Review the export PR** — check the JSON and README for accuracy
2. **Merge the PR** — this triggers a notification to each exported issue
   confirming the files are on main
3. **Share `lfx-export.json` with the LFX platform team** for bulk import
4. **After you create each program on LFX:** comment `/lfx-url <url>` on that
   program's proposal issue. The bot records the URL on the issue, fills it into
   the term's `lfx-export.json`, `README.md`, and `lfx-tracking.csv` (landing the
   change in a per-term `chore: record LFX URLs` PR), and advances the card to
   `Posted to LFX`. Restricted to global approvers; the issue must already be
   `Exported` and open. The URL must be a full LFX Mentorship program URL
   (`https://mentorship.linuxfoundation.org/programs/<id>`, or the legacy
   `https://mentorship.lfx.linuxfoundation.org/project/<id>`); anything else is
   rejected, so the card only advances on a real program URL. Each repository
   accepts only its own LFX environment's URLs (`PROGRAM_URL_PREFIXES` in
   `lib/lfx-url.js`): `cncf/mentoring` the two production shapes above, the dev
   fork only `https://mentorship.dev.lfx.dev/programs/<id>`. A closed proposal
   is rejected too (reopen it first) — a withdrawn program should not be posted.
   The term's export must already be **merged to `main`** (step 2): `/lfx-url`
   fills the merged files, so a command run while the export PR is still open is
   rejected with the exact command to re-run once you merge it. Nothing is
   recorded on a rejection, so re-running after the merge is safe.
5. **Merge the `chore: record LFX URLs` PR** once you have recorded the URLs you
   have on hand. There is one such PR per term (branch
   `automation/lfx-urls-<year>-<term-dir>`, authored by the bot); every
   `/lfx-url` rebuilds it from `main` and accumulates all URLs recorded so far,
   with the title showing how many programs it records and the body listing them.
   Merging is decoupled from the board: the card already advanced to `Posted to
   LFX` when the command ran, so merging only lands the recorded URLs in the
   term's `lfx-export.json`, `README.md`, and `lfx-tracking.csv` on `main` for the
   record. To merge:
   1. Open **Files changed** and confirm only the term's three generated files
      changed, and that each program's `lfx_url` is the correct live LFX URL.
   2. Approve the PR. It is bot-authored, so any admin can approve; always do
      this before merging, even if your access would let you bypass the review.
   3. Merge it.
   Merging a partial batch is safe: a later `/lfx-url` opens a fresh PR from
   `main` and adds the next URL. Prefer merging each batch after you verify it
   rather than leaving one PR open all term, so `main` stays current and each
   diff stays small.
6. **Continue tracking** by dragging cards through the remaining columns by
   hand as each step completes on the LFX platform (`LFX Approved` →
   `Mentors added` → `Mentors listed` → `Open for Applications` →
   `Applications Closed`)

Steps 3 and 4 can instead be done with the uploader below, which creates the
programs on LFX itself and posts each `/lfx-url` for you.

### Uploading to LFX with the uploader

`bin/lfx-upload.js` reads a term's merged `lfx-export.json` and does the LFX
work in two phases, run separately, plus a GitHub-only catch-up:

| Command | What it does |
| --- | --- |
| `create` | Creates each program on LFX (pending approval) and uploads its logo from [cncf/artwork](https://github.com/cncf/artwork), then posts `/lfx-url` on its issue, waits for the bot's record, and moves the card to `Posted to LFX`. |
| `invite` | Only for programs LFX itself reports approved: moves the card to `LFX Approved`, invites each mentor by LF username, and moves the card to `Mentors added` once every mentor is invited. |
| `sync` | GitHub only: posts any missing `/lfx-url` and moves cards forward to match LFX. |

```bash
cd programs/lfx-mentorship/automation
node bin/lfx-upload.js create ../2027/01-Mar-May/lfx-export.json --env prod --as <your-lf-username>           # dry run
node bin/lfx-upload.js create ../2027/01-Mar-May/lfx-export.json --env prod --as <your-lf-username> --apply   # do it
```

- **Dry run by default.** Without `--apply` nothing is written to LFX, the
  issues, or the board; the plan is printed, including every mentor's name,
  email and LF username so a wrong username can be caught by eye.
- **`--env dev|prod` and `--as`.** The environment is proven from your LFX
  token (issuer, audience and username must match `--as`), never from
  `lfx auth status`, and requests go only to that environment's API. LFX itself
  then confirms the account (`GET /me` must name `--as`) before any plan is
  shown or anything is written. Every
  issue in the export must belong to the environment's repository.
  **Production writes are off** until they are switched on in
  `lib/lfx-routes.js`; until then `--env prod --apply` is refused.
- **Run one program first.** Before every full `--apply` run, run the same
  command with `--only <one issue>` and check that program on LFX. The LFX
  routes carry no stability guarantee, so a single program shows a breaking
  change before it touches the whole term.
- **`--only 12,13`** limits a run to those issues. **`--no-github`** does the
  LFX side only: nothing is written to GitHub, but the issues are still read
  (their state and `/lfx-url` records). **`--allow-lfid a,b`** limits who `invite` may invite; it is
  required outside production, so dev never invites real mentors.
- **Re-runs are safe.** A program already recorded on its issue, in the export,
  or in the run ledger is never created again, and a name already taken on LFX
  is never created (record it with `/lfx-url` instead). The ledger
  (`.runs/lfx-upload-<env>-<year>-t<N>.jsonl`, gitignored) notes each create
  and invite before it is sent, so an interrupted run is reported rather than
  repeated; an invite whose outcome is unknown is never retried, so no mentor
  is emailed twice. The program's LFX roster is read again right before each
  invite, and a mentor already on it is not invited.
- **Only open, CNCF Approved proposals.** The export keeps a program after its
  issue is closed or loses `CNCF Approved` (a material edit removes it), so
  `create` and `invite` read each issue live, at planning and again right
  before its writes, and skip any that is closed or not CNCF Approved. `sync`
  skips closed issues.
- **One `--apply` run at a time** per environment and term. A run takes the
  lock `.runs/lfx-upload-<env>-<year>-t<N>.lock` and removes it when it ends;
  a second run is refused while it exists. If a run was killed and left it
  behind, delete the file and run again.
- **Problems skip a program, never guess.** An unknown LFX project, missing
  term dates, a name over the LFX limit and the like are listed, and the rest
  proceed; the command exits non-zero if anything was skipped. A missing logo
  doesn't block creation; the program is listed under "needs logo" and the next
  run retries it.
- **Logos** come from `projects/<dir>/icon/color/` in cncf/artwork at a pinned
  commit; exceptions live in [`artwork-overrides.yml`](artwork-overrides.yml).
- **Prerequisite wording.** The LFX wording for the standard toggles
  (`TOGGLE_COPY`) and whether LFC102 is required (`LFC102_REQUIRED`) are set in
  `lib/prerequisites.js`; until they are, programs that need them are listed as
  blocked.
- **Board.** Cards only ever move forward, and only from `Exported`,
  `Posted to LFX` or `LFX Approved`; a card you moved by hand is never pulled
  back. The `LFX URL` text field is filled when the board has one. Your `gh`
  login must be a global approver, as for `/lfx-url`.
- **One `/lfx-url` at a time.** Each command's workflow run rebuilds the
  term's URLs PR, so the uploader posts the next command only once no
  approvals run is queued or running, and only if the issue still has no
  record. It moves the card only once the workflow is idle again and every run
  since its comment succeeded. It stops the batch and says so when the
  workflow stays busy for about ten minutes (run `sync` again later), when the
  bot never records the URL, or when one of those runs failed (check the run,
  then post `/lfx-url` on that issue again). A record already on an issue
  before the run is not re-checked.

---

## Managing configuration

### terms.yml

Single source of truth for the active terms. Format:

```yaml
terms:
  - "2027 Term 1 (Mar-May)"
  - "2027 Term 2 (Jun-Aug)"
```

After editing, run the landscape sync workflow to propagate changes to the
issue form dropdown. The export workflow reads this file at run time, so it
needs no sync.

Opening a term adds its entry automatically (see [Opening a new
term](#opening-a-new-term)); edit this file by hand only to retire a term or fix
an entry.

### approvers.yml

Controls who can use `/approve`, `/cncf-approve`, and `/lfx-url`. The
authorization check order is:

1. `{org}/.project/maintainers.yaml` — project-maintainers team membership
2. `cncf/foundation/project-maintainers.csv` — maintainer CSV lookup
3. Per-project `fallback_handles` in this file
4. `global_approvers` in this file

Tiers 1-2 are the project's **maintainer rosters**; tiers 3-4 are the **listed
approvers** in this file. By default they are additive. A project can set
`maintainers_can_approve: false` to skip tiers 1-2, making its listed approvers
plus `global_approvers` the exclusive set (see [Exclusive
approvers](#exclusive-approvers)).

**Global approvers** can `/approve` for any project and use `/cncf-approve` and
`/lfx-url`.

**Per-project overrides** are useful when a project's governance isn't fully
captured in the maintainers CSV:

```yaml
open-telemetry:
  fallback_handles:
    - <delegate-handle>
```

#### Exclusive approvers

By default the tiers are **additive**: a project's maintainers, its listed
`fallback_handles`, and `global_approvers` can all `/approve`.
Set `maintainers_can_approve: false` on a project to skip the maintainer rosters
(tiers 1-2), so that **only** its listed approvers plus `global_approvers` can
`/approve`. This also stops a maintainer-proposer from being auto-approved for
filing their own proposal.

```yaml
kubernetes:
  maintainers_can_approve: false   # only the approvers below (+ global_approvers)
  fallback_handles:
    - <sig-contribex-lead>         # the leads who /approve; see approvers.yml
```

Kubernetes uses this: mentorship approvals run through SIG Contributor
Experience, not individual project maintainers.

The key can be the project's **GitHub org** (recommended, e.g. `open-telemetry`),
its **name** lowercased with spaces replaced by hyphens (e.g. `opentelemetry`), or
its **`projects.yml` slug**. The workflow tries all three when matching the
selected project, so any of them works. The same applies to the `overrides` keys
in `quotas.yml`.

### quotas.yml

Sets per-project per-term proposal limits. Over-quota proposals get a
warning label but are not blocked:

```yaml
default_per_project_per_term: 4

overrides:
  kubernetes: 8
```

---

## Project board

Automation manages the board **only through the `Exported` stage**. It maps
issue labels to Project v2 board status columns:

| Label combination | Board status |
| --- | --- |
| New issue (no gate labels yet) | Inbox |
| `Awaiting Maintainer/Contribex Approval` or `Awaiting Mentor Confirmation` | Awaiting approvals/confirmations |
| `Maintainer/Contribex Approved` + `Mentors Confirmed` | Approved/confirmed |
| `CNCF Approved` | CNCF Approved |
| `Exported` | Exported |
| Issue closed | Closed |

The `Exported` → `Posted to LFX` move is automated: comment `/lfx-url <url>`
on an exported issue (see [After the export](#after-the-export)) and the bot
advances the card. If you use the [uploader](#uploading-to-lfx-with-the-uploader),
it also moves cards forward to `LFX Approved` and `Mentors added`, forward only.
Everything else after `Posted to LFX` is **yours to move by hand**. As you work with the LFX platform team, drag each card through the
remaining columns:

`LFX Approved` → `Mentors added` → `Mentors listed` →
`Open for Applications` → `Applications Closed`

`Mentors added` means the mentors have been invited on LFX (an invitation
email goes out). `Mentors listed` means they have accepted (or, for returning
mentors, are auto-listed) and now appear on the program page.

Automation never moves a card once it sits in one of these post-export
columns (other than the `/lfx-url` advance above), so your manual placement is
safe. (The one exception: closing the issue still sends its card to `Closed`.)

> **Note:** `Mentors Registered` is reserved as a future signal (not yet
> implemented). A later validation step is intended to set it once mentors are
> confirmed, to tell you to add the mentors on the LFX platform. No current
> workflow applies this label. It is distinct from the `Mentors added` column,
> which you drag to by hand once that work is done.

The board sync runs in three ways:
1. **Standalone workflow**: triggers on issue label changes
2. **Inline**: at the end of validation, approvals, and export workflows
   (needed because `GITHUB_TOKEN` label changes don't trigger other
   workflows)
3. **Manual**: you drag cards directly; this is the only way cards advance
   through the post-export columns

---

## Secrets and setup

### Required repository secret: `PROJECT_TOKEN`

The board sync authenticates to the Project v2 GraphQL API with a
`PROJECT_TOKEN` repository secret (Settings → Secrets and variables →
Actions). Each environment needs its own token:

| Environment | Board owner | Token type | Key scope |
| --- | --- | --- | --- |
| Prod (`cncf/mentoring`) | org `cncf` | fine-grained PAT, resource owner **cncf** | Organization → Projects: Read and write, plus Repository → Issues: Read |
| Dev (fork) | your user | classic PAT | `project` |

Fine-grained tokens do not offer a Projects permission for user-owned
projects, which is why dev uses a classic PAT.

**Creating the prod fine-grained PAT** (Settings → Developer settings →
Personal access tokens → Fine-grained tokens → Generate new token):

1. **Resource owner:** `cncf`, not your personal account. This is what lets
   the token reach the org board.
2. **Repository access:** Only select repositories → `cncf/mentoring`.
3. **Permissions:** Organization → Projects: Read and write, and
   Repository → Issues: Read. (Metadata: Read is added automatically.)
4. **Expiration:** the CNCF enterprise caps fine-grained token lifetime at
   **366 days**. Pick a custom date at or under that limit; "no expiration"
   is not allowed.
5. If the org enforces the personal-access-token approval policy, the token
   stays pending until an org owner approves it.
6. Save the value as the `PROJECT_TOKEN` secret on `cncf/mentoring`.

Tips when filling out the form:
- The org permission is labeled simply **Projects** (not "Organization
  Projects"). In the organization permission picker, search `projects`;
  searching `organization` hides it, because the label has no "organization"
  in it.
- Set Projects to **Read and write**, not Read-only: the sync moves cards.
- `Issues` is a **Repository** permission (Read is enough); `Projects` is an
  **Organization** permission. They live under different tabs.

**Rotation:** because the token expires (366 days max), set a reminder to
regenerate it and update the secret before it lapses. When `PROJECT_TOKEN`
expires the board sync runs start failing (visible as failed runs in the
repo's Actions tab) while the rest of the automation keeps running;
regenerating with the same scopes restores it. For prod, a GitHub
App installation token is a more durable alternative (not tied to one
person, no fixed expiry) if you later want to drop the rotation burden.

### Board configuration (`board.json`)

The board each repo syncs to is configured in
[`board.json`](board.json), keyed by repository:

```json
{
  "environments": {
    "nate-double-u/cncf-mentoring": { "projectId": "PVT_..." },
    "cncf/mentoring":               { "projectId": "PVT_..." }
  }
}
```

Each repo stores **only** the Project v2 node ID (`projectId`). The board
sync steps resolve the Status field ID and the per-column option IDs live
from the board at run time. This means:

- dev (the fork) and prod (`cncf/mentoring`) run identical workflow code;
- you never hand-transcribe Status option IDs;
- the only hard requirement is that the board's **Status column names exactly
  match** the lifecycle stages in the board table above (`Inbox`,
  `Awaiting approvals/confirmations`, `Approved/confirmed`, `CNCF Approved`,
  `Exported`, `Posted to LFX`, `LFX Approved`, `Mentors added`,
  `Mentors listed`, `Open for Applications`, `Applications Closed`,
  `Closed`).

If a repo is not listed in `board.json` (or its `projectId` is still a
`REPLACE_...` placeholder), board sync is skipped with a warning instead of
failing, so the rest of the automation keeps working before the board exists.

To point a repo at a different board, get the board's node ID:

```graphql
query { organization(login: "cncf") { projectV2(number: 93) { id } } }
```

and set it as that repo's `projectId` in `board.json`. No workflow edits are
needed.

---

## Troubleshooting

### Validation didn't run on a new issue

Check that the issue has both `lfx mentorship` and `Proposal` labels. The
issue form template applies these automatically, but if an issue was created
manually they may be missing.

### Board didn't update after a label change

If the label was applied by a workflow using `GITHUB_TOKEN`, the standalone
board sync workflow won't trigger (GitHub prevents cascading workflow
triggers). The validation, approvals, and export workflows include inline
board sync to work around this. If the board is still out of sync, manually
drag the card or re-run the relevant workflow.

### `/approve` was rejected but the commenter is a maintainer

The approvals workflow checks maintainers in order: `.project` repo →
maintainers CSV → approvers.yml fallback. If a maintainer is missing from
all three sources, add them to the per-project `fallback_handles` in
`approvers.yml`.

### Export produced no changes

The export only picks up issues that are open, match the selected term, and
have the `CNCF Approved` label. If the export says "no changes," verify
that approved issues have the correct term value and the `CNCF Approved`
label.

### Landscape sync failed

The sync fetches from `https://landscape.cncf.io/api/items`. If the API is
down or its schema changed, the workflow will fail. Check the workflow logs
for the specific error. The project dropdown will continue working with the
last synced list until the next successful run.
