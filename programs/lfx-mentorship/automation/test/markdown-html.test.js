'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { markdownToHtml } = require('../lib/markdown-html');

test('markdownToHtml: paragraphs, emphasis and lists become HTML', async () => {
  const html = await markdownToHtml('Hello **world**.\n\n- one\n- two\n');
  assert.equal(html, '<p>Hello <strong>world</strong>.</p>\n<ul>\n<li>one</li>\n<li>two</li>\n</ul>\n');
});

test('markdownToHtml: raw HTML is escaped, as a block and inline', async () => {
  const block = await markdownToHtml('<script>alert(1)</script>\n');
  assert.ok(!block.includes('<script'), block);
  assert.ok(block.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), block);
  const inline = await markdownToHtml('Hi <img src=x onerror=alert(1)> there');
  assert.equal(inline, '<p>Hi &lt;img src=x onerror=alert(1)&gt; there</p>\n');
});

test('markdownToHtml: http, https and mailto links are kept', async () => {
  assert.equal(await markdownToHtml('[docs](https://example.org/a?b=1&c=2)'),
    '<p><a href="https://example.org/a?b=1&amp;c=2">docs</a></p>\n');
  assert.equal(await markdownToHtml('[old](http://example.org)'), '<p><a href="http://example.org">old</a></p>\n');
  assert.equal(await markdownToHtml('[mail](mailto:a@example.org)'), '<p><a href="mailto:a@example.org">mail</a></p>\n');
});

test('markdownToHtml: a link with any other scheme, or a relative link, keeps only its text', async () => {
  for (const href of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html;base64,PHNjcmlwdD4=', 'vbscript:x', '/relative/path', 'file:///etc/passwd']) {
    const html = await markdownToHtml(`[click **me**](${href})`);
    assert.equal(html, '<p>click <strong>me</strong></p>\n', href);
  }
});

test('markdownToHtml: bare and angle-bracket URLs become links; unsafe ones do not', async () => {
  assert.equal(await markdownToHtml('See https://example.org/x for more'),
    '<p>See <a href="https://example.org/x">https://example.org/x</a> for more</p>\n');
  assert.equal(await markdownToHtml('<https://example.org>'), '<p><a href="https://example.org">https://example.org</a></p>\n');
  for (const md of ['<javascript:alert(1)>', '[x](java&#x09;script:alert(1))', '[x](java%0ascript:alert(1))', '[x]( javascript:alert(1))', '[x](<javascript:alert(1)>)']) {
    const html = await markdownToHtml(md);
    assert.ok(!/<a\s/i.test(html), `${md} -> ${html}`);
  }
});

test('markdownToHtml: a link title cannot break out of its attribute', async () => {
  const html = await markdownToHtml('[x](https://example.org "a\\" onmouseover=\\"alert(1)")');
  assert.ok(!/" onmouseover=/.test(html), html);
});

test('markdownToHtml: an image becomes its alt text, whatever its URL', async () => {
  assert.equal(await markdownToHtml('![a <b> diagram](https://example.org/d.png)'), '<p>a &lt;b&gt; diagram</p>\n');
  assert.equal(await markdownToHtml('![x](javascript:alert(1))'), '<p>x</p>\n');
});

test('markdownToHtml: a single newline is a line break, as in a GitHub issue', async () => {
  assert.equal(await markdownToHtml('line one\nline two'), '<p>line one<br>line two</p>\n');
});

test('markdownToHtml: an empty or missing description is an empty string', async () => {
  for (const md of [undefined, null, '', '  \n ']) assert.equal(await markdownToHtml(md), '', String(md));
});
