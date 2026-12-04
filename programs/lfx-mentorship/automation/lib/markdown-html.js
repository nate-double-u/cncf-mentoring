'use strict';

// Proposal descriptions are Markdown written in a GitHub issue; LFX takes HTML.
// The text is untrusted, so the conversion is deliberately narrow:
// - raw HTML (block or inline) comes out as visible text, never as markup;
// - links keep only http, https and mailto targets; any other link, relative
//   ones included, keeps its text and loses the link;
// - images become their alt text, so nothing is loaded from another host;
// - a single newline is a line break, as GitHub shows it in an issue.
// marked is ESM-only and installed ad hoc (see .gitignore), hence import().

const LINK_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Parsed as a browser would (WHATWG URL); relative links have no scheme and fail.
function allowedHref(href) {
  try {
    return LINK_SCHEMES.has(new URL(href).protocol);
  } catch {
    return false;
  }
}

async function markdownToHtml(md) {
  const { Marked } = await import('marked');
  const renderer = {
    html({ text }) {
      return escapeHtml(text);
    },
    link(token) {
      if (allowedHref(token.href)) return false; // marked's own rendering
      return this.parser.parseInline(token.tokens);
    },
    image({ text }) {
      return escapeHtml(text);
    },
  };
  return new Marked({ gfm: true, breaks: true, renderer }).parse(md == null ? '' : String(md));
}

module.exports = { markdownToHtml };
