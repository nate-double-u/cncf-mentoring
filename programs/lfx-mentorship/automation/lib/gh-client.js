'use strict';

// gh-backed GitHub client for the local tools: the populateTerm client interface,
// plus the card status, text field and issue comment calls the LFX uploader
// uses (bin/lfx-upload.js). Comment bodies go through `-f` (a raw string, so a
// leading '@' is never read as a file). The only impure
// seam is `exec(argsArray) -> stdout string` (injected), so the unit tests assert
// the exact `gh` calls with a fake, and the bin spawns the real `gh`. Arguments
// are passed as an array (never a shell string), so issue titles and labels can
// never be shell-interpreted.

const ADD_ITEM =
  'mutation($projectId:ID!,$contentId:ID!){addProjectV2ItemById(input:{projectId:$projectId,contentId:$contentId}){item{id}}}';
const PROJECT_ITEMS =
  'query($id:ID!){node(id:$id){... on Issue{projectItems(first:50){nodes{id project{id}}}}}}';
const SET_SELECT =
  'mutation($projectId:ID!,$itemId:ID!,$fieldId:ID!,$optionId:String!){updateProjectV2ItemFieldValue(input:{projectId:$projectId,itemId:$itemId,fieldId:$fieldId,value:{singleSelectOptionId:$optionId}}){projectV2Item{id}}}';
const SET_DATE =
  'mutation($projectId:ID!,$itemId:ID!,$fieldId:ID!,$date:Date!){updateProjectV2ItemFieldValue(input:{projectId:$projectId,itemId:$itemId,fieldId:$fieldId,value:{date:$date}}){projectV2Item{id}}}';
const SET_TEXT =
  'mutation($projectId:ID!,$itemId:ID!,$fieldId:ID!,$text:String!){updateProjectV2ItemFieldValue(input:{projectId:$projectId,itemId:$itemId,fieldId:$fieldId,value:{text:$text}}){projectV2Item{id}}}';
const READ_STATUS =
  'query($itemId:ID!){node(id:$itemId){... on ProjectV2Item{fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}}}}}';

function createGhClient({ repo, projectId, fields, exec }) {
  // Run a GraphQL query with string variables (all our ids/dates are strings).
  const gql = (query, vars) => {
    const args = ['api', 'graphql', '-f', `query=${query}`];
    for (const [k, v] of Object.entries(vars)) args.push('-f', `${k}=${v}`);
    return exec(args);
  };

  return {
    async createIssue({ title, labels }) {
      const args = ['api', `repos/${repo}/issues`, '-f', `title=${title}`];
      for (const label of labels || []) args.push('-f', `labels[]=${label}`);
      const issue = JSON.parse(await exec(args));
      return { number: issue.number, id: issue.id, nodeId: issue.node_id };
    },

    async addSubIssue({ parentNumber, childId }) {
      // sub_issue_id is the child's database id (integer): -F sends it typed.
      await exec(['api', `repos/${repo}/issues/${parentNumber}/sub_issues`, '-F', `sub_issue_id=${childId}`]);
    },

    async addToBoard({ contentId }) {
      try {
        const out = await gql(ADD_ITEM, { projectId, contentId });
        return { itemId: JSON.parse(out).data.addProjectV2ItemById.item.id };
      } catch (err) {
        // A board automation (e.g. "Auto-add sub-issues to project", carried
        // over when the admin copies last term's board) can add the issue
        // between our create and this call. Recover the item it created so a
        // lost race is not a failed run.
        if (!/already exists/i.test(err.message)) throw err;
        const out = await gql(PROJECT_ITEMS, { id: contentId });
        const nodes = JSON.parse(out).data.node.projectItems.nodes || [];
        const existing = nodes.find((n) => n.project && n.project.id === projectId);
        if (!existing) throw err;
        return { itemId: existing.id };
      }
    },

    async listIssues({ labels }) {
      // REST label filtering is AND-semantics, so an item's full label set
      // pins the search to this term. Open only: closing a stray is a
      // documented recovery path, so it must drop out of the search. Issues
      // only; the endpoint mixes in PRs.
      const raw = JSON.parse(await exec([
        'api', '--method', 'GET', `repos/${repo}/issues`,
        '-f', `labels=${(labels || []).join(',')}`,
        '-f', 'state=open',
        '-f', 'per_page=100',
      ]));
      return raw
        .filter((x) => !x.pull_request)
        .map((x) => ({ number: x.number, title: x.title, nodeId: x.node_id }));
    },

    async getIssue({ number }) {
      const issue = JSON.parse(await exec(['api', `repos/${repo}/issues/${number}`]));
      return { number: issue.number, id: issue.id, nodeId: issue.node_id };
    },

    async getSubIssues({ parentNumber }) {
      const subs = JSON.parse(await exec(['api', `repos/${repo}/issues/${parentNumber}/sub_issues`]));
      return subs.map((s) => s.id);
    },

    // How many runs of a workflow are queued or in progress (read-only). The LFX
    // uploader waits for none before posting the next /lfx-url.
    async activeWorkflowRuns({ workflow }) {
      let total = 0;
      for (const status of ['queued', 'in_progress']) {
        const out = await exec(['api', `repos/${repo}/actions/workflows/${workflow}/runs?status=${status}&per_page=1`, '--jq', '.total_count']);
        const text = String(out).trim();
        const n = Number(text);
        // An unreadable count must never read as "idle".
        if (text === '' || !Number.isInteger(n) || n < 0) throw new Error(`gh: could not read how many ${workflow} runs are ${status.replace('_', ' ')}.`);
        total += n;
      }
      return total;
    },

    // The runs of a workflow created at or after since (an ISO time from GitHub),
    // with how each ended. One page only: more runs than that is an error, as is
    // any answer that can't be read, so a run is never silently missed.
    async workflowRunsSince({ workflow, since }) {
      if (typeof since !== 'string' || !since) throw new Error(`gh: no time to list ${workflow} runs from.`);
      const query = `created=${encodeURIComponent(`>=${since}`)}&per_page=100`;
      const out = await exec(['api', `repos/${repo}/actions/workflows/${workflow}/runs?${query}`]);
      let page = null;
      try { page = JSON.parse(out); } catch { /* unreadable: reported below */ }
      const runs = page && Array.isArray(page.workflow_runs) ? page.workflow_runs : null;
      if (!runs || page.total_count !== runs.length) throw new Error(`gh: could not read the ${workflow} runs since ${since}.`);
      return runs.map((r) => ({ id: r.id, status: r.status, conclusion: r.conclusion, url: r.html_url }));
    },

    // The issue's label names, read live (the LFX uploader checks CNCF Approved
    // before writing to LFX). Anything but a list of names is an error.
    async issueLabels({ number }) {
      const out = await exec(['api', `repos/${repo}/issues/${number}`, '--jq', '[.labels[].name]']);
      let names = null;
      try { names = JSON.parse(out); } catch { /* unreadable: reported below */ }
      if (!Array.isArray(names) || !names.every((n) => typeof n === 'string')) throw new Error(`gh: could not read the labels on #${number}.`);
      return names;
    },

    // 'open' or 'closed', read live (the LFX uploader checks it before writing to LFX).
    async issueState({ number }) {
      return (await exec(['api', `repos/${repo}/issues/${number}`, '--jq', '.state'])).trim();
    },

    // The GraphQL data in the shape lib/board.js readStatusWithRetry reads.
    async readStatus({ itemId }) {
      return JSON.parse(await gql(READ_STATUS, { itemId })).data;
    },

    // Chronological, in the REST shape lib/lfx-url.js parseRecordedLfxUrl reads.
    async listComments({ number }) {
      const pages = JSON.parse(await exec(['api', '--paginate', '--slurp', `repos/${repo}/issues/${number}/comments?per_page=100`]));
      return pages.flat().map((c) => ({
        id: c.id,
        user: c.user ? { login: c.user.login } : null,
        body: c.body,
        created_at: c.created_at,
      }));
    },

    async postComment({ number, body }) {
      const comment = JSON.parse(await exec(['api', `repos/${repo}/issues/${number}/comments`, '-f', `body=${body}`]));
      return { id: comment.id, createdAt: comment.created_at };
    },

    async setTextField({ itemId, fieldId, text }) {
      await gql(SET_TEXT, { projectId, itemId, fieldId, text });
    },

    async setFields({ itemId, status, start, due }) {
      if (status) {
        const optionId = fields.statusOptions[status];
        if (!optionId) throw new Error(`Board "Status" field has no "${status}" option`);
        await gql(SET_SELECT, { projectId, itemId, fieldId: fields.statusFieldId, optionId });
      }
      if (start) await gql(SET_DATE, { projectId, itemId, fieldId: fields.startFieldId, date: start });
      if (due) await gql(SET_DATE, { projectId, itemId, fieldId: fields.dueFieldId, date: due });
    },
  };
}

module.exports = { createGhClient };
