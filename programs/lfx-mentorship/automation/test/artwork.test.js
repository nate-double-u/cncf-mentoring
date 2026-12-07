'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resolveLogo, parseOverrides } = require('../lib/artwork');

const NO_OVERRIDES = { dirs: {}, files: {} };

function project(overrides = {}) {
  return {
    name: 'Falco',
    slug: 'falco',
    logo: 'https://raw.githubusercontent.com/cncf/landscape/master/hosted_logos/falco.svg',
    ...overrides,
  };
}

test('resolveLogo: the one PNG in icon/color of the directory named by the slug', () => {
  const paths = [
    'projects/falco/horizontal/color/falco-horizontal-color.png',
    'projects/falco/icon/color/falco-icon-color.png',
    'projects/falco/icon/color/falco-icon-color.svg',
  ];
  assert.deepEqual(resolveLogo({ project: project(), paths, overrides: NO_OVERRIDES }),
    { path: 'projects/falco/icon/color/falco-icon-color.png', format: 'png' });
});

const icon = (dir) => `projects/${dir}/icon/color/${dir}-icon-color.png`;

test('resolveLogo: the directory falls back to the hyphenated name, the landscape logo stem, then the bare name', () => {
  const p = project({ name: 'Cloud Custodian', slug: 'cloudcustodiansl', logo: 'https://x/hosted_logos/custodian.svg' });
  const resolve = (dirs) => resolveLogo({ project: p, paths: dirs.map(icon), overrides: NO_OVERRIDES }).path;
  assert.equal(resolve(['cloud-custodian', 'custodian', 'cloudcustodian']), icon('cloud-custodian'));
  assert.equal(resolve(['custodian', 'cloudcustodian']), icon('custodian'));
  assert.equal(resolve(['cloudcustodian']), icon('cloudcustodian'));
  // The slug still comes first.
  assert.equal(resolve(['cloudcustodiansl', 'cloud-custodian']), icon('cloudcustodiansl'));
});

test('resolveLogo: a directory override, keyed by project name, comes before any match', () => {
  const p = project({ name: 'external-secrets', slug: 'externalsecretsoperator', logo: 'https://x/external-secrets.svg' });
  const paths = [icon('external-secrets'), icon('external-secrets-operator')];
  const overrides = { dirs: { 'external-secrets': 'external-secrets-operator' }, files: {} };
  assert.equal(resolveLogo({ project: p, paths, overrides }).path, icon('external-secrets-operator'));
});

test('resolveLogo: among several PNGs, the one ending icon-color.png; otherwise a problem', () => {
  const dir = 'projects/falco/icon/color/';
  const pick = (names) => resolveLogo({ project: project(), paths: names.map((n) => dir + n), overrides: NO_OVERRIDES });
  assert.deepEqual(pick(['falco-icon-color-old.png', 'falco-icon-color.png']), { path: `${dir}falco-icon-color.png`, format: 'png' });
  assert.deepEqual(pick(['a.png', 'b.png']), { problem: 'Several icons in projects/falco/icon/color/ (a.png, b.png); add a files override.' });
  assert.deepEqual(pick(['a-icon-color.png', 'b-icon-color.png']),
    { problem: 'Several icons in projects/falco/icon/color/ (a-icon-color.png, b-icon-color.png); add a files override.' });
});

test('resolveLogo: with no PNG, an SVG in icon/color is returned for conversion', () => {
  const dir = 'projects/falco/icon/color/';
  const pick = (names) => resolveLogo({ project: project(), paths: names.map((n) => dir + n), overrides: NO_OVERRIDES });
  assert.deepEqual(pick(['falco-icon-color.svg']), { path: `${dir}falco-icon-color.svg`, format: 'svg' });
  assert.deepEqual(pick(['x.svg', 'falco-icon-color.svg']), { path: `${dir}falco-icon-color.svg`, format: 'svg' });
  assert.deepEqual(pick(['a.svg', 'b.svg']), { problem: 'Several icons in projects/falco/icon/color/ (a.svg, b.svg); add a files override.' });
});

test('resolveLogo: no artwork directory, or nothing usable in icon/color, is a problem', () => {
  assert.deepEqual(resolveLogo({ project: project(), paths: [icon('other')], overrides: NO_OVERRIDES }),
    { problem: 'No artwork for Falco in cncf/artwork.' });
  const paths = ['projects/falco/icon/black/falco-icon-black.png', 'projects/falco/icon/color/README.md'];
  assert.deepEqual(resolveLogo({ project: project(), paths, overrides: NO_OVERRIDES }),
    { problem: 'No PNG or SVG in projects/falco/icon/color/; add a files override.' });
});

test('resolveLogo: a files override wins, and must still exist in the artwork', () => {
  const p = project({ name: 'Meshery', slug: 'meshery' });
  const file = 'projects/meshery/icon/meshery-logo-light.png';
  const overrides = { dirs: {}, files: { Meshery: file } };
  assert.deepEqual(resolveLogo({ project: p, paths: [file, icon('meshery')], overrides }), { path: file, format: 'png' });
  const jpg = { dirs: {}, files: { Meshery: 'projects/meshery/x.JPG' } };
  assert.deepEqual(resolveLogo({ project: p, paths: ['projects/meshery/x.JPG'], overrides: jpg }), { path: 'projects/meshery/x.JPG', format: 'jpeg' });
  assert.deepEqual(resolveLogo({ project: p, paths: [icon('meshery')], overrides }),
    { problem: `The files override for Meshery (${file}) is not in cncf/artwork.` });
});

test('resolveLogo: overrides are looked up by own key only', () => {
  const p = project({ name: 'constructor', slug: 'constructor', logo: '' });
  assert.deepEqual(resolveLogo({ project: p, paths: [icon('constructor')], overrides: NO_OVERRIDES }),
    { path: icon('constructor'), format: 'png' });
});

test('resolveLogo: a files override in a format that cannot become PNG or JPEG is a problem', () => {
  const p = project({ name: 'Meshery', slug: 'meshery' });
  const overrides = { dirs: {}, files: { Meshery: 'projects/meshery/logo.ai' } };
  assert.deepEqual(resolveLogo({ project: p, paths: ['projects/meshery/logo.ai'], overrides }),
    { problem: 'The files override for Meshery (projects/meshery/logo.ai) is not a PNG, JPEG or SVG.' });
});

test('parseOverrides: dirs and files, either one optional', () => {
  assert.deepEqual(parseOverrides('dirs:\n  A B: a-b\nfiles:\n  C: projects/c/c.png\n'),
    { dirs: { 'A B': 'a-b' }, files: { C: 'projects/c/c.png' } });
  assert.deepEqual(parseOverrides('# nothing yet\n'), { dirs: {}, files: {} });
  assert.deepEqual(parseOverrides('files:\n  C: projects/c/c.png\n'), { dirs: {}, files: { C: 'projects/c/c.png' } });
});

test('parseOverrides: an unknown section or a non-string value is an error', () => {
  assert.throws(() => parseOverrides('dir:\n  A: a\n'), /artwork-overrides\.yml: unknown section "dir" \(want dirs, files\)/);
  assert.throws(() => parseOverrides('files:\n  A: [x]\n'), /artwork-overrides\.yml: files\["A"\] must be a path string/);
  assert.throws(() => parseOverrides('dirs: [a]\n'), /artwork-overrides\.yml: "dirs" must be a mapping/);
});

// ── Guard: the real artwork-overrides.yml parses and names real projects, so a
// typo or a landscape rename fails here instead of silently dropping an override.
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');

test('real artwork-overrides.yml: parses, and every key is a project in projects.yml', () => {
  const overrides = parseOverrides(fs.readFileSync(path.join(__dirname, '..', 'artwork-overrides.yml'), 'utf8'));
  const names = new Set(yaml.load(fs.readFileSync(path.join(__dirname, '..', 'projects.yml'), 'utf8')).map((p) => p.name));
  const keys = [...Object.keys(overrides.dirs), ...Object.keys(overrides.files)];
  assert.ok(keys.length > 0);
  assert.deepEqual(keys.filter((k) => !names.has(k)), []);
});

test('resolveLogo: directory and folder names match regardless of case', () => {
  const gemini = project({ name: 'openGemini', slug: 'opengemini', logo: '' });
  const file = 'projects/openGemini/icon/color/openGemini-icon-color.png';
  assert.deepEqual(resolveLogo({ project: gemini, paths: [file], overrides: NO_OVERRIDES }), { path: file, format: 'png' });
  const copa = project({ name: 'Copa', slug: 'copacetic', logo: 'https://x/copa.svg' });
  const copaFile = 'projects/copa/Icon/Color/copa-icon-color.png';
  assert.deepEqual(resolveLogo({ project: copa, paths: [copaFile], overrides: NO_OVERRIDES }), { path: copaFile, format: 'png' });
});

test('resolveLogo: the bare name also matches a directory once its punctuation is removed', () => {
  const p = project({ name: 'WasmEdge Runtime', slug: 'wasmedge-runtime', logo: 'https://x/wasmedge.svg' });
  const file = 'projects/wasm-edge-runtime/icon/color/wasm-edge-runtime-icon-color.png';
  assert.deepEqual(resolveLogo({ project: p, paths: [file], overrides: NO_OVERRIDES }), { path: file, format: 'png' });
});

test('resolveLogo: a name that matches two directories is a problem, not a pick', () => {
  const p = project({ name: 'K8up', slug: 'k8up', logo: '' });
  assert.deepEqual(resolveLogo({ project: p, paths: [icon('k8up'), icon('K8up')], overrides: NO_OVERRIDES }),
    { problem: 'K8up matches several artwork directories (k8up, K8up); add a dirs override.' });
});

// A dirs override is someone's explicit choice: it is followed exactly or
// reported, never quietly replaced by an automatic match.
test('resolveLogo: a dirs override naming no directory is a problem, not a fallback', () => {
  const p = project({ name: 'Falco', slug: 'falco' });
  const overrides = { dirs: { Falco: 'falco-renamed' }, files: {} };
  assert.deepEqual(resolveLogo({ project: p, paths: [icon('falco')], overrides }),
    { problem: 'The dirs override for Falco (falco-renamed) is not a directory in cncf/artwork.' });
});

test('resolveLogo: a dirs override is matched exactly first, so it can tell apart directories differing in case', () => {
  const p = project({ name: 'K8up', slug: 'k8up', logo: '' });
  const paths = [icon('k8up'), icon('K8up')];
  assert.equal(resolveLogo({ project: p, paths, overrides: { dirs: { K8up: 'K8up' }, files: {} } }).path, icon('K8up'));
  assert.equal(resolveLogo({ project: p, paths, overrides: { dirs: { K8up: 'k8up' }, files: {} } }).path, icon('k8up'));
});

test('resolveLogo: a dirs override in another case is used when exactly one directory matches it', () => {
  const p = project({ name: 'openGemini', slug: 'x', logo: '' });
  assert.equal(resolveLogo({ project: p, paths: [icon('openGemini')], overrides: { dirs: { openGemini: 'OPENGEMINI' }, files: {} } }).path, icon('openGemini'));
  const two = resolveLogo({ project: project({ name: 'K8up', slug: 'x', logo: '' }), paths: [icon('k8up'), icon('K8up')], overrides: { dirs: { K8up: 'K8UP' }, files: {} } });
  assert.deepEqual(two, { problem: 'The dirs override for K8up (K8UP) matches several artwork directories (k8up, K8up); spell it exactly.' });
});
