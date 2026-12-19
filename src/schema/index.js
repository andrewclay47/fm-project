'use strict';
// Schema validation + migrations for data/stream-data.json.
const Ajv = require('ajv');
const schema = require('./stream-data.schema.json');

const CURRENT_VERSION = 1;
const ajv = new Ajv({ allErrors: true, strict: false });
const validateFn = ajv.compile(schema);

/** Returns [] when valid, otherwise a list of "path: message" strings. */
function validate(snapshot) {
  if (validateFn(snapshot)) return [];
  return validateFn.errors.map((e) => `${e.instancePath || '/'}: ${e.message}`);
}

// Each migration takes a snapshot of version N and returns version N+1.
const migrations = {
  // 1: (s) => ({ ...s, schemaVersion: 2 }),
};

function migrate(snapshot) {
  if (!snapshot) return snapshot;
  let s = snapshot;
  let v = s.schemaVersion || 1;
  while (v < CURRENT_VERSION) {
    if (!migrations[v]) throw new Error(`No migration from schema v${v}`);
    s = migrations[v](s);
    v = s.schemaVersion;
  }
  return s;
}

module.exports = { validate, migrate, CURRENT_VERSION, schema };
