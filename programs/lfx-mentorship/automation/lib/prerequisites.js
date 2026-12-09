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
// { name, description, requireFile }. The LFX API has no default text (the
// LFX website fills its own in, from lfx-self-serve
// mentorship-enroll.constants.ts), so the uploader sends these. They are the
// website's texts, approved 2026-12-04; Cover Letter's topics are written out
// because the website stores only its first line. The coding challenge's URL is
// appended by lib/lfx-program.js. School Enrollment and Participation have no
// wording on purpose: CNCF does not use them, so a program that checks either is
// reported as a problem instead of being sent.
const TOGGLE_COPY = Object.freeze({
  resume: Object.freeze({
    name: 'Resume',
    description: 'Upload the most recent version of your resume.',
    requireFile: true,
  }),
  cover_letter: Object.freeze({
    name: 'Cover Letter',
    description: 'A letter to the program covering the following topics:\n\n'
      + '- How did you find out about our mentorship program?\n'
      + '- Why are you interested in this program?\n'
      + '- What experience and knowledge/skills do you have that are applicable to this program?\n'
      + '- What do you hope to get out of this mentorship experience?',
    requireFile: true,
  }),
  school_enrollment: null,
  participation_permission: null,
  coding_challenge: Object.freeze({
    name: 'Coding Challenge',
    description: 'Complete a code challenge',
    requireFile: false,
  }),
});

// Sent as the LFC102 course's `required`. LFX silently skips any prerequisite
// not sent with required: true, so this must stay true. On LFX the course is a
// prerequisite with a file upload: the certificate PDF the course generates.
const LFC102_REQUIRED = true;

module.exports = { INCLUSIVE_COMMUNITY, standardPrerequisites, TOGGLE_KEYS, TOGGLE_COPY, LFC102_REQUIRED };
