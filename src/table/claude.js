'use strict';
// Read a league-table screenshot with Claude (vision + structured output). Used by table scans when
// secrets.json has anthropicApiKey; otherwise the local reader in ocr/table_ocr.py is used.
// Roughly $0.03–0.05 a scan.

const fs = require('fs');
const path = require('path');

const ROW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['pos', 'team', 'played', 'w', 'd', 'l', 'gf', 'ga', 'gd', 'pts'],
  properties: {
    pos: { type: 'integer' },
    team: { type: 'string' },
    played: { type: 'integer' },
    w: { type: 'integer' },
    d: { type: 'integer' },
    l: { type: 'integer' },
    gf: { type: 'integer' },
    ga: { type: 'integer' },
    gd: { type: 'integer' },
    pts: { type: 'integer' },
  },
};
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['rows', 'complete'],
  properties: {
    rows: { type: 'array', items: ROW_SCHEMA },
    complete: { type: 'boolean', description: 'false if part of the table is cut off or hidden' },
  },
};

function prompt(teams) {
  return [
    'This is a screenshot of a league table from Football Manager.',
    'Transcribe every row exactly as shown: position, team, played, won, drawn, lost, goals for, goals against, goal difference, points.',
    teams?.length ? `The teams in this league are: ${teams.join('; ')}. Use these exact spellings for the team names.` : '',
    'Copy the numbers as they appear on screen, even if they look inconsistent; do not correct them.',
    'Set complete to false if any rows are cut off or hidden.',
  ].filter(Boolean).join('\n');
}

/** Turn an SDK error into something to show on the phone. */
function friendlyError(e, Anthropic) {
  if (Anthropic) {
    if (e instanceof Anthropic.AuthenticationError) return 'Claude rejected the API key in secrets.json (anthropicApiKey)';
    if (e instanceof Anthropic.PermissionDeniedError) return 'That API key is not allowed to use this model';
    if (e instanceof Anthropic.RateLimitError) return 'Claude rate limit reached: try again in a minute';
    if (e instanceof Anthropic.APIConnectionTimeoutError) return 'Claude took too long to answer';
    if (e instanceof Anthropic.APIConnectionError) return 'Could not reach Claude (no internet?)';
    if (e instanceof Anthropic.BadRequestError) return `Claude refused the request: ${e.message}`;
    if (e instanceof Anthropic.APIError) return `Claude error ${e.status ?? ''}: ${e.message}`.trim();
  }
  return e.message || String(e);
}

/**
 * Build a reader. `client` is injectable for tests; otherwise the SDK client is made from apiKey.
 * reader({ image: base64, mediaType, teams }) → { rows, complete, model, usage }
 */
function createClaudeReader({ apiKey, client = null, model = 'claude-opus-5-5', effort = 'low', timeoutMs = 90000 } = {}) {
  let Anthropic = null;
  if (!client) {
    Anthropic = require('@anthropic-ai/sdk');
    client = new Anthropic({ apiKey, timeout: timeoutMs, maxRetries: 1 });
  }
  return async function readTable({ image, mediaType = 'image/png', teams = [] }) {
    let res;
    try {
      res = await client.beta.messages.create({
        model,
        max_tokens: 8000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort, format: { type: 'json_schema', schema: SCHEMA } },
        messages: [{
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: mediaType, data: image } },
            { type: 'text', text: prompt(teams) },
          ],
        }],
      });
    } catch (e) {
      const err = new Error(friendlyError(e, Anthropic));
      err.cause = e;
      throw err;
    }
    if (res.stop_reason === 'refusal') throw new Error(`Claude declined to read the image${res.stop_details?.explanation ? `: ${res.stop_details.explanation}` : ''}`);
    if (res.stop_reason === 'max_tokens') throw new Error('Claude ran out of room before finishing the table');
    const text = (res.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    let data;
    try { data = JSON.parse(text); } catch { throw new Error('Claude returned something that is not a table'); }
    if (!Array.isArray(data?.rows)) throw new Error('Claude returned no rows');
    return { rows: data.rows, complete: data.complete !== false, model: res.model || model, usage: res.usage || null };
  };
}

/** The reader to use right now: secrets.json is re-read each time, so adding a key needs no restart. */
function claudeFromSecrets(root, config = {}) {
  let secrets = null;
  try { secrets = JSON.parse(fs.readFileSync(path.join(root, 'secrets.json'), 'utf8')); } catch { return null; }
  const apiKey = String(secrets?.anthropicApiKey || '').trim();
  if (!apiKey) return null;
  const c = config.tableScan || {};
  return createClaudeReader({ apiKey, model: c.model || 'claude-opus-5-5', effort: c.effort || 'low' });
}

module.exports = { createClaudeReader, claudeFromSecrets, SCHEMA, prompt };
