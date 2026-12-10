import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = join(__dirname, '../..');

describe('Scenario & Criteria Config Validation', () => {
  it('custom-scenarios.json has no UTF-8 BOM and all scenarios have valid structure', () => {
    const raw = readFileSync(join(WEB_DIR, 'custom-scenarios.json'), 'utf-8');
    assert.equal(raw.charCodeAt(0) === 0xfeff, false, 'UTF-8 BOM must not be present');

    const scenarios = JSON.parse(raw);
    assert.ok(Array.isArray(scenarios) && scenarios.length >= 5, 'Expected at least 5 scenarios');

    for (const sc of scenarios) {
      assert.ok(typeof sc.title === 'string' && sc.title.trim().length > 0, 'Scenario missing title');
      assert.ok(sc.caller && typeof sc.caller.name === 'string' && sc.caller.name.trim().length > 0, `Missing caller.name in ${sc.title}`);
      assert.ok(typeof sc.caller.background === 'string' && sc.caller.background.length > 10, `Missing caller.background in ${sc.title}`);
      assert.ok(sc.caseData && typeof sc.caseData === 'object', `Missing caseData in ${sc.title}`);
      assert.ok(Array.isArray(sc.steps), `steps must be an array in ${sc.title}`);
    }
  });

  it('cms-angry-deo-and-hold scenario enforces non-abusive escalation and complete caseData', () => {
    const scenarios = JSON.parse(readFileSync(join(WEB_DIR, 'custom-scenarios.json'), 'utf-8'));
    const deo = scenarios.find((s) => s.id === 'cms-angry-deo-and-hold');
    assert.ok(deo, 'cms-angry-deo-and-hold must exist');
    assert.equal(deo.caller.tone, 'angry');
    assert.match(deo.caller.background, /never swears/i);
    assert.ok(deo.caseData.niNumber && deo.caseData.dob && deo.caseData.address);
    assert.ok(deo.steps.length >= 4);
  });

  it('evaluation-criteria.json parses cleanly as an array of criteria', () => {
    const raw = readFileSync(join(WEB_DIR, 'evaluation-criteria.json'), 'utf-8');
    const criteria = JSON.parse(raw);
    assert.ok(Array.isArray(criteria) && criteria.length >= 1);
    for (const c of criteria) {
      assert.ok(c.key && c.label && c.description, 'Criterion must have key, label, description');
    }
  });
});
