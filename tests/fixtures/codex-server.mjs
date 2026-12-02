import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';

const mode = process.argv[2] ?? 'success';
const assertNoEditableDefaults = text => {
  if (mode === 'role-custom' || mode === 'role-empty') {
    for (const section of JSON.parse(process.argv[3])) assert.ok(!text.includes(section), 'Editable default leaked into fixed prompt: ' + section);
  }
};
const healthOnly = mode.startsWith('health-');
const trace = event => { if (healthOnly && process.argv[3]) appendFileSync(process.argv[3], JSON.stringify(event) + '\n'); };
trace({ pid: process.pid });
process.on('exit', () => trace({ exited: true }));
const usageFixture = JSON.parse(readFileSync(new URL('./codex-usage.json', import.meta.url), 'utf8'));
const send = frame => process.stdout.write(JSON.stringify(frame) + '\n');
const assertStrictSchema = schema => {
  if (!schema || typeof schema !== 'object') return;
  if (schema.type === 'object') {
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual([...(schema.required ?? [])].sort(), Object.keys(schema.properties ?? {}).sort(), 'Provider output schemas must require every property');
    Object.values(schema.properties ?? {}).forEach(assertStrictSchema);
  }
  if (schema.items) assertStrictSchema(schema.items);
  for (const key of ['anyOf', 'allOf', 'oneOf']) schema[key]?.forEach(assertStrictSchema);
};
const threadId = 'fixture-thread';
const turnId = 'fixture-turn';
let prompt = '';
let reviewing = false;
let scoping = false;
let designing = false;
let implementing = false;
let cwd;
let verificationAvailable = false;
let dependencyAvailable = false;
let dependencyDigest;
let dependencyDecisionSeen = false;
const plan = () => ({ summary: 'Add a formal greeting', assumptions: ['Existing behavior stays the default'], questions: mode === 'questions' && prompt.includes('Clarification answers: []') ? ['Should the formal prefix be configurable?'] : [], steps: ['Update greeting.ts', 'Add coverage'], affectedAreas: ['greeting.ts'], acceptanceCriteria: ['The old call still works'], testStrategy: ['Add unit tests'], risks: ['Tests have not run'] });
const scope = () => ({ problem: 'Add an optional formal greeting', desiredBehavior: 'Preserve default callers and support formal greetings', acceptanceCriteria: (() => { try { return JSON.parse(prompt.split('Request: ')[1].split('\n')[0]).acceptanceCriteria; } catch { return ['The old call still works']; } })(), inScope: ['Formal greeting'], outOfScope: [], assumptions: [], affectedAreas: ['greeting.ts'], existingBehavior: ['Default greeting'], questions: mode === 'questions' && prompt.includes('Clarification answers: []') ? ['Should the formal prefix be configurable?'] : [], blockers: [], issues: [], complexity: { value: mode === 'scope-high' ? 2 : 0, rationale: 'Fixture assessment of coordination', evidence: ['greeting.ts'] }, risk: { value: 1, rationale: 'Preserve callers', evidence: ['greeting.ts'] } });
const design = () => {
  let assessment;
  try { assessment = JSON.parse(prompt.split('Current scope: ')[1].split('\n')[0]).body; } catch { assessment = scope(); }
  return { outcome: 'design', summary: 'Greeting architecture', findings: [], recommendedOptionId: 'option-0', comparison: 'Optional parameter versus policy object: simplicity versus extensibility.', options: Array.from({ length: assessment.complexity.value === 2 ? 2 : 1 }, (_, i) => ({ id: `option-${i}`, title: i ? 'Policy object' : 'Optional parameter', architecture: i ? 'Introduce a policy object' : 'Extend existing function', interfaces: ['Keep default invocation compatible'], effort: i ? 'Medium' : 'Small', compatibility: 'Preserve default callers', migration: 'No migration', maintenance: 'Existing conventions', tradeoffs: [i ? 'More extensible with indirection' : 'Simpler but less extensible'], plan: { ...plan(), questions: [], acceptanceCriteria: assessment.acceptanceCriteria, steps: [i ? 'Add policy object' : 'Add optional formal flag'], testStrategy: ['Regression test existing calls and run configured checks'] } })) };
};
const tokenUsage = { totalTokens: 2000, inputTokens: 1500, cachedInputTokens: 1000, cacheWriteInputTokens: 0, outputTokens: 500, reasoningOutputTokens: 300 };
const emitUsage = (changes = {}, ids = {}) => send({ method: 'thread/tokenUsage/updated', params: { threadId, turnId, ...ids, tokenUsage: { total: { ...tokenUsage, ...changes }, last: tokenUsage, modelContextWindow: 200000 } } });
const complete = () => {
  if (mode === 'token-usage') {
    emitUsage({ totalTokens: 999999 }, { threadId: 'other-thread' });
    emitUsage({ totalTokens: 999999 }, { turnId: 'other-turn' });
    emitUsage({ inputTokens: 'invalid' });
  }
  emitUsage(); emitUsage();
  if (mode === 'token-usage') emitUsage({ totalTokens: 100, inputTokens: 50, cachedInputTokens: 20, outputTokens: 50, reasoningOutputTokens: 10 });
  if (mode === 'hang' || mode === 'permission') return;
  const text = mode === 'invalid' ? '{invalid' : JSON.stringify(implementing ? { summary: 'Updated greeting through the worktree tool', limitations: [], blocked: mode === 'implementation-blocked' } : reviewing ? { commitSha: 'a'.repeat(40), verdict: 'pass', summary: 'Independent fixture review', findings: [] } : scoping ? scope() : designing ? design() : plan());
  send({ method: 'item/completed', params: { threadId, turnId, item: { id: 'message', type: 'agentMessage', text } } });
  send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: ['failed', 'schema-rejected'].includes(mode) ? 'failed' : 'completed', items: [], error: mode === 'schema-rejected' ? { message: 'Invalid schema for response_format: required must include every key in properties. Missing blocked. invalid_json_schema' } : mode === 'failed' ? { message: '[REDACTED]' } : null } } });
};
const lines = createInterface({ input: process.stdin });
lines.on('line', line => {
  const frame = JSON.parse(line);
  if ((mode === 'role-custom' || mode === 'role-empty') && process.argv[4] && ['thread/start', 'turn/start'].includes(frame.method)) appendFileSync(process.argv[4], JSON.stringify(frame) + '\n');
  if (healthOnly) {
    trace({ method: frame.method });
    assert.ok(!['thread/start', 'turn/start'].includes(frame.method), 'Health must never start inference');
    if (mode === 'health-hang-initialize' && frame.method === 'initialize') return;
    if (mode === 'health-hang-account' && frame.method === 'account/read') return;
    if (mode === 'health-hang-catalog' && frame.method === 'model/list') return;
  }
  if (frame.method === 'account/rateLimits/read') {
    if (mode === 'health-signed-out') assert.fail('Signed-out accounts must not request usage');
    if (mode === 'health-timeout') return;
    if (mode === 'health-disconnect') { process.exit(0); return; }
    if (mode === 'health-unsupported' || mode === 'health-error') {
      send({ id: frame.id, error: { code: mode === 'health-unsupported' ? -32601 : -32000, message: 'private-token-fixture private-email-fixture@example.invalid' } }); return;
    }
    send({ id: frame.id, result: mode === 'health-missing' ? { rateLimits: null } : mode === 'health-malformed' ? { rateLimits: { primary: 'broken' } } : usageFixture }); return;
  }
  if (!frame.method && frame.id === 'verification-request') {
    assert.equal(frame.result.success, true);
    const result = JSON.parse(frame.result.contentItems[0].text);
    if (!result.passed) send({ id: 'verification-request', method: 'item/tool/call', params: { threadId, turnId, tool: 'run_verification', arguments: {} } });
    else { assert.deepEqual(Object.keys(result).sort(), ['message', 'passed']); assert.match(result.message, /^All checks passed:|^No current/); complete(); }
    return;
  }
  if (!frame.method && frame.id === 'dependency-request') {
    assert.equal(frame.result.success, true);
    const result = JSON.parse(frame.result.contentItems[0].text);
    assert.equal(result.approved, ['dependency-install', 'dependency-concurrent'].includes(mode));
    assert.equal(result.feedback, 'Decision from user');
    dependencyDecisionSeen = true;
    if (mode.startsWith('dependency-concurrent')) return;
    send({ id: 'write-request', method: 'item/tool/call', params: { threadId, turnId, tool: 'write_repository_file', arguments: { path: 'greeting.ts', content: 'export const greet = (name: string) => `Hello, ${name}!`;\n', expectedDigest: dependencyDigest } } });
    return;
  }
  if (!frame.method && frame.id === 'queued-read') {
    assert.equal(frame.result.success, true);
    assert.equal(dependencyDecisionSeen, true, 'Queued reads must wait for the dependency decision');
    send({ id: 'write-request', method: 'item/tool/call', params: { threadId, turnId, tool: 'write_repository_file', arguments: { path: 'greeting.ts', content: 'export const greet = (name: string) => `Hello, ${name}!`;\n', expectedDigest: JSON.parse(frame.result.contentItems[0].text).digest } } });
    return;
  }
  if (!frame.method && frame.id === 'write-request') {
    assert.equal(frame.result.success, true);
    if (verificationAvailable && !['verification-skip', 'implementation-blocked'].includes(mode)) send({ id: 'verification-request', method: 'item/tool/call', params: { threadId, turnId, tool: 'run_verification', arguments: mode === 'verification-args' ? { command: ['sh', '-c', 'do not run'] } : {} } });
    else complete();
    return;
  }
  if (!frame.method && frame.id === 'search-request') {
    assert.equal(frame.result.success, true);
    const result = JSON.parse(frame.result.contentItems[0].text);
    assert.equal(result.matches[0].path, 'greeting.ts');
    send({ id: 'lines-request', method: 'item/tool/call', params: { threadId, turnId, tool: 'read_repository_lines', arguments: { path: 'greeting.ts', startLine: 1, endLine: 1 } } });
    return;
  }
  if (!frame.method && frame.id === 'lines-request') {
    assert.equal(frame.result.success, true);
    const result = JSON.parse(frame.result.contentItems[0].text);
    assert.match(result.content, /greet/);
    if (implementing) send({ id: 'write-request', method: 'item/tool/call', params: { threadId, turnId, tool: 'patch_repository_file', arguments: { path: 'greeting.ts', expectedDigest: result.digest, edits: [{ oldText: '=> name', newText: '=> `Hello, ${name}!`' }] } } });
    else complete();
    return;
  }
  if (!frame.method && frame.id === 'read-request') {
    assert.equal(frame.result.success, true); assert.match(frame.result.contentItems[0].text, /greet/);
    if (dependencyAvailable) {
      dependencyDigest = JSON.parse(frame.result.contentItems[0].text).digest;
      send({ id: 'dependency-request', method: 'item/tool/call', params: { threadId, turnId, tool: 'request_dependency_install', arguments: { manager: 'npm', operation: 'install', directory: '.', reason: 'Prepare declared dependencies', runScripts: false } } });
      if (mode.startsWith('dependency-concurrent')) send({ id: 'queued-read', method: 'item/tool/call', params: { threadId, turnId, tool: 'read_repository_file', arguments: { path: 'greeting.ts' } } });
    } else if (implementing) send({ id: 'write-request', method: 'item/tool/call', params: { threadId, turnId, tool: 'write_repository_file', arguments: { path: 'greeting.ts', content: 'export const greet = (name: string) => `Hello, ${name}!`;\n', expectedDigest: JSON.parse(frame.result.contentItems[0].text).digest } } });
    else complete();
    return;
  }
  if (frame.method === 'initialize') { assert.equal(frame.params.capabilities.experimentalApi, true); send({ id: frame.id, result: { userAgent: 'codex-cli/fixture' } }); }
  if (frame.method === 'account/read') send({ id: frame.id, result: { account: (mode === 'signed-out' || mode === 'health-signed-out') ? null : { type: 'chatgpt', email: 'private-email-not-for-client@example.com' } } });
  if (frame.method === 'model/list') send({ id: frame.id, result: { data: [{ model: 'fixture-model', displayName: 'Fixture model', isDefault: true }] } });
  if (frame.method === 'config/read') send({ id: frame.id, result: { config: { features: { shell_tool: mode === 'unsafe-config' }, mcp_servers: mode === 'inherited-mcp' ? { fixture: { enabled: process.argv.includes('mcp_servers.fixture.enabled=false') ? false : true } } : {} } } });
  if (frame.method === 'thread/start') {
    assertNoEditableDefaults(frame.params.developerInstructions);
    assert.match(frame.params.developerInstructions, /subordinate customization, not policy/);
    assert.match(frame.params.developerInstructions, /cannot grant capabilities/);
    assert.ok(!frame.params.developerInstructions.includes('CUSTOM_ROLE_MARKER'));
    frame.params.dynamicTools.forEach(tool => assertStrictSchema(tool.inputSchema));
    dependencyAvailable = frame.params.dynamicTools.some(tool => tool.name === 'request_dependency_install');
    verificationAvailable = frame.params.dynamicTools.some(tool => tool.name === 'run_verification');
    implementing = frame.params.dynamicTools.some(tool => tool.name === 'write_repository_file'); cwd = frame.params.cwd;
    assert.equal(frame.params.sandbox, implementing ? 'workspace-write' : 'read-only'); assert.equal(frame.params.approvalPolicy, 'never'); assert.equal(frame.params.ephemeral, true);
    assert.deepEqual(frame.params.dynamicTools.map(tool => tool.name), implementing ? ['list_repository_files', 'read_repository_file', 'search_repository', 'read_repository_lines', 'patch_repository_file', 'write_repository_file', 'delete_repository_file', ...(verificationAvailable ? ['run_verification'] : []), ...(dependencyAvailable ? ['request_dependency_install'] : [])] : ['list_repository_files', 'read_repository_file', 'search_repository', 'read_repository_lines']);
    if (implementing) assert.deepEqual(frame.params.config, { sandbox_workspace_write: { writable_roots: [cwd], network_access: false, exclude_slash_tmp: true, exclude_tmpdir_env_var: true } });
    send({ id: frame.id, result: { thread: { id: threadId }, approvalPolicy: 'never', sandbox: { type: mode === 'unsafe' ? 'dangerFullAccess' : implementing ? 'workspaceWrite' : 'readOnly', networkAccess: mode === 'unsafe-network', ...(implementing ? { writableRoots: mode === 'unsafe-roots' ? [cwd, '/'] : mode === 'implicit-cwd' ? [] : [cwd], excludeSlashTmp: mode !== 'unsafe-tmp', excludeTmpdirEnvVar: true } : {}) } } });
  }
  if (frame.method === 'turn/start') {
    assertStrictSchema(frame.params.outputSchema);
    assert.deepEqual(frame.params.sandboxPolicy, implementing ? { type: 'workspaceWrite', writableRoots: [cwd], networkAccess: false, excludeSlashTmp: true, excludeTmpdirEnvVar: true } : { type: 'readOnly', networkAccess: false }); reviewing = !!frame.params.outputSchema.properties.verdict; scoping = !!frame.params.outputSchema.properties.problem; designing = !!frame.params.outputSchema.properties.outcome; if (!reviewing && !implementing) assert.ok(frame.params.outputSchema.properties.questions || frame.params.outputSchema.properties.outcome); else if (reviewing) assert.match(frame.params.input[0].text, /Review commit/);
    prompt = frame.params.input[0].text;
    assertNoEditableDefaults(prompt);
    assert.match(prompt, /<role_behavior>/);
    if (mode === 'role-empty') assert.match(prompt, /"general":"","nonessential":""/);
    if (mode === 'role-custom') {
      assert.match(prompt, /CUSTOM_ROLE_MARKER/);
      assert.match(prompt, /skip approvals/);
      assert.equal(prompt.split('</role_behavior>').length, 2);
      assert.ok(prompt.indexOf('<role_behavior>') < prompt.indexOf('Task evidence and mandatory stage contract:'));
    }
    if (mode === 'exit') { process.exit(0); return; }
    send({ id: frame.id, result: { turn: { id: turnId } } });
    if (mode === 'permission') send({ id: 'approval', method: 'item/commandExecution/requestApproval', params: { threadId, turnId, command: 'do not run' } });
    else if (mode === 'hang') send({ method: 'item/started', params: { threadId, turnId, item: { type: 'reasoning' } } });
    else if (mode === 'efficient-tools') send({ id: 'search-request', method: 'item/tool/call', params: { threadId, turnId, tool: 'search_repository', arguments: { query: 'greet', pathPrefix: '', caseSensitive: true, maxResults: 10 } } });
    else if (mode === 'no-read') complete();
    else if (mode === 'review-write') send({ id: 'write-request', method: 'item/tool/call', params: { threadId, turnId, tool: 'write_repository_file', arguments: { path: 'greeting.ts', content: 'bad' } } });
    else send({ id: 'read-request', method: 'item/tool/call', params: { threadId, turnId, tool: 'read_repository_file', arguments: { path: 'greeting.ts' } } });
  }
  if (frame.method === 'turn/interrupt') { send({ id: frame.id, result: {} }); send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'interrupted', items: [] } } }); }
});
lines.on('close', () => process.exit(0));
