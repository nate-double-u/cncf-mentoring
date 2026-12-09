'use strict';

// Picks a project's LFX program logo from the cncf/artwork file listing. Pure:
// the caller lists the repository (at a pinned commit) and fetches the file.
//
// resolveLogo returns { path, format } ('png' or 'jpeg' upload as is; 'svg'
// needs converting first) or { problem } when no single icon can be chosen.
// Exceptions live in artwork-overrides.yml (parseOverrides). Names are compared
// ignoring case (the bare-name candidate also ignoring punctuation, on both
// sides); there is no fuzzy matching and no fallback to the landscape logo.
// Anything that leaves a choice is a problem, never a guess.

const yaml = require('js-yaml');
const { projectSlug } = require('./landscape');

function ownValue(map, key) {
  return map && Object.hasOwn(map, key) ? map[key] : undefined;
}

const lower = (s) => String(s || '').toLowerCase();
const bare = (s) => lower(s).replace(/[^a-z0-9]/g, '');

// Candidate artwork directory names for a project, most specific first, each
// with how it is compared to a directory name: ignoring case, and for the last
// one also ignoring punctuation on both sides.
function candidateDirs(project) {
  const stem = String(project.logo || '').split('/').pop().replace(/\.[a-z0-9]+$/i, '');
  return [
    [project.slug, lower],
    [projectSlug(project.name), lower],
    [stem, lower],
    [project.name, bare],
  ].filter(([name]) => name);
}

// The directory names under projects/ in the listing.
function artworkDirs(paths) {
  const dirs = new Set();
  for (const p of paths) {
    const m = p.match(/^projects\/([^/]+)\//);
    if (m) dirs.add(m[1]);
  }
  return [...dirs];
}

// A dirs override is followed exactly, or reported; it never falls back to an
// automatic match. The exact name wins (so it can tell apart directories that
// differ only in case); otherwise a single match ignoring case is used.
function overrideDir(project, override, dirs) {
  if (dirs.includes(override)) return { dir: override };
  const found = dirs.filter((d) => lower(d) === lower(override));
  if (found.length === 1) return { dir: found[0] };
  if (found.length > 1) {
    return { problem: `The dirs override for ${project.name} (${override}) matches several artwork directories (${found.join(', ')}); spell it exactly.` };
  }
  return { problem: `The dirs override for ${project.name} (${override}) is not a directory in cncf/artwork.` };
}

// → { dir } for the first candidate that names exactly one directory, a
// { problem } when it names several, or {} when none match.
function findDir(project, overrides, paths) {
  const dirs = artworkDirs(paths);
  const override = ownValue(overrides.dirs, project.name);
  if (override) return overrideDir(project, override, dirs);
  for (const [name, norm] of candidateDirs(project)) {
    const found = dirs.filter((d) => norm(d) === norm(name));
    if (found.length === 1) return { dir: found[0] };
    if (found.length > 1) {
      return { problem: `${project.name} matches several artwork directories (${found.join(', ')}); add a dirs override.` };
    }
  }
  return {};
}

// The one file of this format among the folder's files: the only one, else the
// only one ending icon-color.<format>. null when there are none; a problem when
// that still leaves a choice.
function pickIcon(inFolder, folder, format) {
  const files = inFolder.filter((p) => lower(p).endsWith(`.${format}`));
  if (files.length === 0) return null;
  if (files.length === 1) return { path: files[0], format };
  const preferred = files.filter((p) => lower(p).endsWith(`icon-color.${format}`));
  if (preferred.length === 1) return { path: preferred[0], format };
  const names = files.map((p) => p.slice(folder.length)).join(', ');
  return { problem: `Several icons in ${folder} (${names}); add a files override.` };
}

const FORMATS = { png: 'png', svg: 'svg', jpg: 'jpeg', jpeg: 'jpeg' };

function resolveLogo({ project, paths, overrides }) {
  const file = ownValue(overrides.files, project.name);
  if (file) {
    if (!paths.includes(file)) return { problem: `The files override for ${project.name} (${file}) is not in cncf/artwork.` };
    const format = ownValue(FORMATS, file.split('.').pop().toLowerCase());
    if (!format) return { problem: `The files override for ${project.name} (${file}) is not a PNG, JPEG or SVG.` };
    return { path: file, format };
  }
  const { dir, problem } = findDir(project, overrides, paths);
  if (problem) return { problem };
  if (!dir) return { problem: `No artwork for ${project.name} in cncf/artwork.` };
  const folder = `projects/${dir}/icon/color/`;
  // Only the chosen directory, spelled exactly; its icon/color folder names
  // vary in case (Icon/Color).
  const base = `projects/${dir}/`;
  const inFolder = paths.filter((p) => p.startsWith(base) && lower(p.slice(base.length)).startsWith('icon/color/'));
  return pickIcon(inFolder, folder, 'png') || pickIcon(inFolder, folder, 'svg')
    || { problem: `No PNG or SVG in ${folder}; add a files override.` };
}

const SECTIONS = { dirs: 'directory name', files: 'path' };

function parseOverrides(text) {
  const raw = yaml.load(String(text), { schema: yaml.CORE_SCHEMA }) || {};
  const out = { dirs: {}, files: {} };
  for (const [section, value] of Object.entries(raw)) {
    if (!Object.hasOwn(SECTIONS, section)) {
      throw new Error(`artwork-overrides.yml: unknown section "${section}" (want ${Object.keys(SECTIONS).join(', ')})`);
    }
    if (value == null) continue;
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`artwork-overrides.yml: "${section}" must be a mapping of project name to ${SECTIONS[section]}`);
    }
    for (const [name, target] of Object.entries(value)) {
      if (typeof target !== 'string' || !target.trim()) {
        throw new Error(`artwork-overrides.yml: ${section}["${name}"] must be a ${SECTIONS[section]} string`);
      }
      out[section][name] = target.trim();
    }
  }
  return out;
}

module.exports = { resolveLogo, parseOverrides };
