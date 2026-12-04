'use strict';

// Standing, org-wide mentee prerequisites injected onto every LFX program.
//
// Per cncf/mentoring#1866 every accepted mentee must complete LFC102 (Inclusive
// Open Source Community Orientation). This is CNCF policy, uniform across every
// program in a term, and is not authored by maintainers.
//
// An LFX prerequisite exposes exactly four fields: name (<=20 chars), a due
// date, a description, and a "requires file upload" flag. The course URL is
// carried inline in the description (LFX has no URL field). The due date is
// term-wide and stamped at upload time, so it is intentionally absent here.
// The export imports this object today; the Phase 2 upload will import it too,
// so the LFC102 copy is defined once in code. The proposal form shows its own
// hardcoded note describing this requirement; GitHub issue forms can't import a
// JS constant, so that copy is maintained separately in
// .github/ISSUE_TEMPLATE/lfx-program-proposal.yml.
const INCLUSIVE_COMMUNITY = {
  name: 'Inclusive Community',
  description:
    'Please upload the completion certificate for the Inclusive Open Source ' +
    'Community Orientation (LFC102) course: ' +
    'https://training.linuxfoundation.org/training/inclusive-open-source-community-orientation-lfc102/\n\n' +
    'Once completed you can find the certificate in your openprofile.dev ' +
    'dashboard under Training & Certifications -> Certificates of Completion.',
  file_upload: true,
};

// Returns the prerequisites added to every program automatically. Fresh copies
// are returned so callers cannot mutate the shared constant.
function standardPrerequisites() {
  return [{ ...INCLUSIVE_COMMUNITY }];
}

// The standard prerequisite toggles, as keyed in lfx-export.json, in the order
// the proposal form lists them.
const TOGGLE_KEYS = ['resume', 'cover_letter', 'school_enrollment', 'participation_permission', 'coding_challenge'];

// The LFX wording for each standard toggle, as the LFX uploader sends it:
// { name, description, requireFile } (name <= 20, description <= 500). No
// source has this copy yet; it is read off an existing program on LFX dev and
// approved before use. Until a slot is filled, lib/lfx-program.js reports a
// problem for any program that checks that toggle, so nothing is guessed.
const TOGGLE_COPY = Object.freeze({
  resume: null,
  cover_letter: null,
  school_enrollment: null,
  participation_permission: null,
  coding_challenge: null,
});

// Whether LFX marks the LFC102 course (INCLUSIVE_COMMUNITY) as required.
// Undecided (null) until it is settled from the LFX dev probe; lib/lfx-program.js
// reports a problem for any program carrying the course while it is null.
const LFC102_REQUIRED = null;

module.exports = { INCLUSIVE_COMMUNITY, standardPrerequisites, TOGGLE_KEYS, TOGGLE_COPY, LFC102_REQUIRED };
