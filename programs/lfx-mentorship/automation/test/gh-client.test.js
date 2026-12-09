'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createGhClient } = require('../lib/gh-client');

// A fake exec records the arg arrays and returns canned stdout strings in order,
// so we assert the exact `gh` calls without touching GitHub. An Error entry is
// thrown instead of returned, for failure-recovery tests.
function fakeExec(responses = []) {
  let i = 0;
  const exec = async (args) => {
    exec.calls.push(args);
    const r = responses[i++];
    if (r instanceof Error) throw r;
    return r ?? '{}';
  };
  exec.calls = [];
  return exec;
}

const FIELDS = {
  statusFieldId: 'F_status',
  statusOptions: { Todo: 'opt_todo' },
  startFieldId: 'F_start',
  dueFieldId: 'F_due',
};

const client = (exec) => createGhClient({ repo: 'o/r', projectId: 'PVT_1', fields: FIELDS, exec });

test('createIssue: posts title + labels and returns {number,id,nodeId}', async () => {
  const exec = fakeExec(['{"number":42,"id":420,"node_id":"N42"}']);
  const r = await client(exec).createIssue({ title: 'Hello', labels: ['lfx mentorship', 'administration'] });
  assert.deepEqual(r, { number: 42, id: 420, nodeId: 'N42' });
  const args = exec.calls[0];
  assert.deepEqual(args.slice(0, 2), ['api', 'repos/o/r/issues']);
  assert.ok(args.includes('title=Hello'));
  assert.ok(args.includes('labels[]=lfx mentorship'));
  assert.ok(args.includes('labels[]=administration'));
});

test('addSubIssue: posts a typed sub_issue_id to the parent', async () => {
  const exec = fakeExec(['{}']);
  await client(exec).addSubIssue({ parentNumber: 7, childId: 420 });
  const args = exec.calls[0];
  assert.deepEqual(args.slice(0, 2), ['api', 'repos/o/r/issues/7/sub_issues']);
  assert.ok(args.includes('-F')); // typed field -> integer, not string
  assert.ok(args.includes('sub_issue_id=420'));
});

test('addToBoard: adds the content to the project and returns itemId', async () => {
  const exec = fakeExec(['{"data":{"addProjectV2ItemById":{"item":{"id":"ITEM1"}}}}']);
  const r = await client(exec).addToBoard({ contentId: 'N42' });
  assert.deepEqual(r, { itemId: 'ITEM1' });
  const args = exec.calls[0];
  assert.deepEqual(args.slice(0, 2), ['api', 'graphql']);
  assert.ok(args.some((a) => a.includes('addProjectV2ItemById')));
  assert.ok(args.includes('projectId=PVT_1'));
  assert.ok(args.includes('contentId=N42'));
});

test('addToBoard: recovers the existing itemId when the content is already on the board', async () => {
  // A board automation (e.g. "Auto-add sub-issues to project" on a copied
  // board) can add the issue first; the add then fails and the client must
  // find the item the automation created.
  const exec = fakeExec([
    new Error('gh api graphql\nGraphQL: Content already exists in this project'),
    '{"data":{"node":{"projectItems":{"nodes":[{"id":"ITEM_OTHER","project":{"id":"PVT_9"}},{"id":"ITEM_X","project":{"id":"PVT_1"}}]}}}}',
  ]);
  const r = await client(exec).addToBoard({ contentId: 'N42' });
  assert.deepEqual(r, { itemId: 'ITEM_X' });
  assert.ok(exec.calls[1].some((a) => a.includes('projectItems')));
  assert.ok(exec.calls[1].includes('id=N42'));
});

test('addToBoard: rethrows when recovery cannot find the item on this board', async () => {
  const exec = fakeExec([
    new Error('Content already exists in this project'),
    '{"data":{"node":{"projectItems":{"nodes":[{"id":"ITEM_OTHER","project":{"id":"PVT_9"}}]}}}}',
  ]);
  await assert.rejects(() => client(exec).addToBoard({ contentId: 'N42' }), /already exists/i);
});

test('addToBoard: rethrows unrelated errors without a recovery query', async () => {
  const exec = fakeExec([new Error('boom')]);
  await assert.rejects(() => client(exec).addToBoard({ contentId: 'N42' }), /boom/);
  assert.equal(exec.calls.length, 1);
});

test('getIssue: fetches an issue by number and returns {number,id,nodeId}', async () => {
  const exec = fakeExec(['{"number":7,"id":70,"node_id":"N7"}']);
  const r = await client(exec).getIssue({ number: 7 });
  assert.deepEqual(r, { number: 7, id: 70, nodeId: 'N7' });
  assert.deepEqual(exec.calls[0], ['api', 'repos/o/r/issues/7']);
});

test("getSubIssues: lists the database ids of a parent's sub-issues", async () => {
  const exec = fakeExec(['[{"id":10},{"id":20}]']);
  const r = await client(exec).getSubIssues({ parentNumber: 7 });
  assert.deepEqual(r, [10, 20]);
  assert.deepEqual(exec.calls[0], ['api', 'repos/o/r/issues/7/sub_issues']);
});

test('setFields: sets status and both dates (three mutations)', async () => {
  const exec = fakeExec(['{}', '{}', '{}']);
  await client(exec).setFields({ itemId: 'ITEM1', status: 'Todo', start: '2026-07-01', due: '2026-07-28' });
  assert.equal(exec.calls.length, 3);
  assert.ok(exec.calls[0].some((a) => a.includes('singleSelectOptionId')));
  assert.ok(exec.calls[0].includes('fieldId=F_status'));
  assert.ok(exec.calls[0].includes('optionId=opt_todo'));
  assert.ok(exec.calls[1].includes('fieldId=F_start'));
  assert.ok(exec.calls[1].includes('date=2026-07-01'));
  assert.ok(exec.calls[2].includes('fieldId=F_due'));
  assert.ok(exec.calls[2].includes('date=2026-07-28'));
});

test('setFields: skips date mutations when dates are null (dateless issue)', async () => {
  const exec = fakeExec(['{}']);
  await client(exec).setFields({ itemId: 'ITEM1', status: 'Todo', start: null, due: null });
  assert.equal(exec.calls.length, 1);
  assert.ok(exec.calls[0].includes('fieldId=F_status'));
});

test('setFields: throws when the board lacks the requested status option', async () => {
  const exec = fakeExec([]);
  await assert.rejects(
    () => client(exec).setFields({ itemId: 'ITEM1', status: 'Nope', start: null, due: null }),
    /Nope/,
  );
});

test('listIssues: queries open issues with every label and maps them, skipping PRs', async () => {
  // Open only: the gap-recovery instruction is "close the stray and re-run",
  // so a closed issue must drop out of the search instead of refusing forever.
  const exec = fakeExec([JSON.stringify([
    { number: 42, title: 'Approve stipends', node_id: 'N42' },
    { number: 43, title: 'A pull request', node_id: 'N43', pull_request: { url: 'x' } },
  ])]);
  const found = await client(exec).listIssues({ labels: ['lfx mentorship', '2026'] });
  assert.deepEqual(exec.calls[0], [
    'api', '--method', 'GET', 'repos/o/r/issues',
    '-f', 'labels=lfx mentorship,2026',
    '-f', 'state=open',
    '-f', 'per_page=100',
  ]);
  assert.deepEqual(found, [{ number: 42, title: 'Approve stipends', nodeId: 'N42' }]);
});

test('readStatus: reads the card Status in the shape readStatusWithRetry expects', async () => {
  const exec = fakeExec([JSON.stringify({ data: { node: { fieldValueByName: { name: 'Exported' } } } })]);
  assert.deepEqual(await client(exec).readStatus({ itemId: 'PVTI_1' }), { node: { fieldValueByName: { name: 'Exported' } } });
  const [args] = exec.calls;
  assert.deepEqual(args.slice(0, 2), ['api', 'graphql']);
  assert.match(args[3], /fieldValueByName\(name:"Status"\)\{\.\.\. on ProjectV2ItemFieldSingleSelectValue\{name\}\}/);
  assert.deepEqual(args.slice(4), ['-f', 'itemId=PVTI_1']);
});

test('setTextField: writes a text value to the given field on the card', async () => {
  const exec = fakeExec();
  await client(exec).setTextField({ itemId: 'PVTI_1', fieldId: 'F_lfx', text: 'https://example.org/p' });
  const [args] = exec.calls;
  assert.match(args[3], /updateProjectV2ItemFieldValue\(input:\{projectId:\$projectId,itemId:\$itemId,fieldId:\$fieldId,value:\{text:\$text\}\}\)/);
  assert.deepEqual(args.slice(4), ['-f', 'projectId=PVT_1', '-f', 'itemId=PVTI_1', '-f', 'fieldId=F_lfx', '-f', 'text=https://example.org/p']);
});

test('listComments: every page of an issue\'s comments, in the REST shape', async () => {
  const pages = [
    [{ id: 1, user: { login: 'a' }, body: 'one', created_at: 't1', extra: 'x' }],
    [{ id: 2, user: { login: 'github-actions[bot]' }, body: 'two', created_at: 't2' }],
  ];
  const exec = fakeExec([JSON.stringify(pages)]);
  assert.deepEqual(await client(exec).listComments({ number: 12 }), [
    { id: 1, user: { login: 'a' }, body: 'one', created_at: 't1' },
    { id: 2, user: { login: 'github-actions[bot]' }, body: 'two', created_at: 't2' },
  ]);
  assert.deepEqual(exec.calls[0], ['api', '--paginate', '--slurp', 'repos/o/r/issues/12/comments?per_page=100']);
});

test('listComments: a comment without a user (a deleted account) is kept with user null', async () => {
  const exec = fakeExec([JSON.stringify([[{ id: 3, user: null, body: 'orphan', created_at: 't3' }]])]);
  assert.deepEqual(await client(exec).listComments({ number: 12 }), [{ id: 3, user: null, body: 'orphan', created_at: 't3' }]);
});

test('postComment: posts the body as one argument and returns the comment id and GitHub\'s time for it', async () => {
  const exec = fakeExec([JSON.stringify({ id: 99, body: 'x', created_at: '2026-12-10T12:00:00Z' })]);
  const body = '/lfx-url https://example.org/p; $(rm -rf /) `x`';
  assert.deepEqual(await client(exec).postComment({ number: 12, body }), { id: 99, createdAt: '2026-12-10T12:00:00Z' });
  assert.deepEqual(exec.calls[0], ['api', 'repos/o/r/issues/12/comments', '-f', `body=${body}`]);
});

test('issueLabels: reads an issue\'s label names live', async () => {
  const exec = fakeExec([JSON.stringify(['lfx mentorship', 'CNCF Approved'])]);
  assert.deepEqual(await client(exec).issueLabels({ number: 12 }), ['lfx mentorship', 'CNCF Approved']);
  assert.deepEqual(exec.calls[0], ['api', 'repos/o/r/issues/12', '--jq', '[.labels[].name]']);
});

test('issueLabels: an answer that is not a list of names is an error', async () => {
  for (const bad of ['', 'null', '{}', '[1]']) {
    await assert.rejects(client(fakeExec([bad])).issueLabels({ number: 12 }), /could not read the labels on #12/, bad);
  }
});

test('issueState: reads whether an issue is open or closed', async () => {
  const exec = fakeExec(['closed\n']);
  assert.equal(await client(exec).issueState({ number: 12 }), 'closed');
  assert.deepEqual(exec.calls[0], ['api', 'repos/o/r/issues/12', '--jq', '.state']);
});

test('activeWorkflowRuns: counts a workflow\'s queued and in-progress runs', async () => {
  const exec = fakeExec(['1\n', '2\n']);
  assert.equal(await client(exec).activeWorkflowRuns({ workflow: 'lfx-proposal-approvals.yml' }), 3);
  assert.deepEqual(exec.calls, [
    ['api', 'repos/o/r/actions/workflows/lfx-proposal-approvals.yml/runs?status=queued&per_page=1', '--jq', '.total_count'],
    ['api', 'repos/o/r/actions/workflows/lfx-proposal-approvals.yml/runs?status=in_progress&per_page=1', '--jq', '.total_count'],
  ]);
});

// The runs a workflow started at or after a time (GitHub's clock), to check how
// the runs an /lfx-url post triggered ended.
test('workflowRunsSince: lists the runs created since a time, with how each ended', async () => {
  const runs = [
    { id: 1, status: 'completed', conclusion: 'success', html_url: 'https://github.com/o/r/actions/runs/1', extra: 'x' },
    { id: 2, status: 'completed', conclusion: 'failure', html_url: 'https://github.com/o/r/actions/runs/2' },
  ];
  const exec = fakeExec([JSON.stringify({ total_count: 2, workflow_runs: runs })]);
  assert.deepEqual(await client(exec).workflowRunsSince({ workflow: 'lfx-proposal-approvals.yml', since: '2026-12-10T12:00:00Z' }), [
    { id: 1, status: 'completed', conclusion: 'success', url: 'https://github.com/o/r/actions/runs/1' },
    { id: 2, status: 'completed', conclusion: 'failure', url: 'https://github.com/o/r/actions/runs/2' },
  ]);
  assert.deepEqual(exec.calls, [['api', 'repos/o/r/actions/workflows/lfx-proposal-approvals.yml/runs?created=%3E%3D2026-12-10T12%3A00%3A00Z&per_page=100']]);
});

// Every failure to read the runs must surface: a missed run would hide a failed rebuild.
test('workflowRunsSince: no time, an unreadable answer, or more runs than one page is an error', async () => {
  await assert.rejects(client(fakeExec()).workflowRunsSince({ workflow: 'w.yml', since: undefined }), /no time to list w\.yml runs from/);
  await assert.rejects(client(fakeExec(['{}'])).workflowRunsSince({ workflow: 'w.yml', since: 'T' }), /could not read the w\.yml runs/);
  const many = JSON.stringify({ total_count: 101, workflow_runs: [] });
  await assert.rejects(client(fakeExec([many])).workflowRunsSince({ workflow: 'w.yml', since: 'T' }), /could not read the w\.yml runs/);
});

test('activeWorkflowRuns: a count that cannot be read is an error, never "idle"', async () => {
  await assert.rejects(client(fakeExec(['\n'])).activeWorkflowRuns({ workflow: 'w.yml' }), /could not read how many w\.yml runs are queued/);
});
