// One real, ephemeral model turn; no user task, edits, commands, or installs.
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexPlanner, serverArgs } from '../apps/factory-service/src/agents/codex.js';
import { WorkspaceFiles } from '../apps/factory-service/src/git/workspace-files.js';

const directory = realpathSync(mkdtempSync(join(tmpdir(), 'kulumin-builder-protocol-')));
try {
  const protocol = new CodexPlanner(process.env.FACTORY_CODEX_BINARY ?? 'codex', serverArgs, 60000, message => console.error('Provider diagnostic:', message));
  const result = await protocol.execute({ cwd: directory, files: [], model: 'gpt-6-astra', signal: AbortSignal.timeout(65000),
    prompt: 'This is a disposable protocol smoke test, not an implementation task. Do not invoke tools, edit files, install packages, or run verification. Return blocked: true, summary: "Protocol accepted", and limitations: ["Smoke probe stops intentionally."].', onEvent() {} },
    'implement', new WorkspaceFiles(directory, () => {}), async () => { throw new Error('The probe must not execute verification.'); }, async () => { throw new Error('The probe must not install dependencies.'); });
  assert.equal('blocked' in result && result.blocked, true);
  assert.equal(result.summary, 'Protocol accepted');
  console.log('Real builder turn accepted the dependency tool and structured output schema; returned an intentional blocked result. No tools, edits, installs, or task attempts.');
} finally { rmSync(directory, { recursive: true, force: true }); }
