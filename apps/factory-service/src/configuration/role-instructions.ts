import { constants, closeSync, fstatSync, fsyncSync, lstatSync, linkSync, mkdirSync, openSync, readSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync, type Stats } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isAlias, parseDocument, stringify, visit } from 'yaml';
import { roleFilenames, roleInstructionDocumentSchema, type AgentRole, type Project, type RoleInstructionDocument, type RoleInstructionState } from '../../../../packages/contracts/src/index.js';
import { fail, FactoryError } from '../workflows/engine.js';
import { captureRole, instructionDigest, roleDefaults } from '../agents/role-instructions.js';

const maximumBytes = 64 * 1024;
const activeWrites = new Set<string>();
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const identity = (stat: Stats) => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
function invalid(role: AgentRole, detail: string): never {
  return fail('ROLE_INSTRUCTIONS_INVALID', `${roleFilenames[role]}: ${detail} Repair the filesystem path and reload, or edit/restore this role in Project settings, then retry the affected stage. Existing task work is preserved.`);
}
function parents(root: string, role: AgentRole, create = false): string | null {
  try {
    if (realpathSync(root) !== root || !lstatSync(root).isDirectory()) invalid(role, 'The connected repository canonical path changed; reconnect it.');
    let path = root;
    const identities = [identity(lstatSync(root)).split(':').slice(0, 2).join(':')];
    for (const part of ['.kulumin', 'roles']) {
      path = join(path, part);
      let stat: Stats;
      try { stat = lstatSync(path); }
      catch (error) {
        if (!missing(error)) throw error;
        if (!create) return null;
        mkdirSync(path, { mode: 0o755 });
        stat = lstatSync(path);
      }
      if (stat.isSymbolicLink() || !stat.isDirectory()) invalid(role, `${path} must be a directory, never a symlink.`);
      identities.push([stat.dev, stat.ino].join(':'));
    }
    return identities.join('/');
  } catch (error) {
    if (error instanceof FactoryError) throw error;
    invalid(role, 'The repository or parent directories are unreadable.');
  }
}
type Raw = { bytes: Buffer; digest: string; identity: string };
function raw(root: string, role: AgentRole, filePath = join(root, roleFilenames[role])): Raw | null {
  const beforeParents = parents(root, role);
  if (beforeParents === null) return null;
  const path = filePath;
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) {
    if (missing(error) && parents(root, role) === beforeParents) return null;
    invalid(role, 'The document must be a readable regular file, never a symlink.');
  }
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || before.size > maximumBytes) invalid(role, 'The document must be a regular file no larger than 64 KiB.');
    const read = () => {
      const buffer = Buffer.alloc(maximumBytes + 1);
      let bytes = 0, count: number;
      while (bytes < buffer.length && (count = readSync(fd, buffer, bytes, buffer.length - bytes, bytes)) > 0) bytes += count;
      if (bytes > maximumBytes) invalid(role, 'The document exceeds 64 KiB.');
      return buffer.subarray(0, bytes);
    };
    const bytes = read(), repeated = read(), after = fstatSync(fd), final = lstatSync(path);
    if (identity(before) !== identity(after) || identity(final) !== identity(after) || !final.isFile() || !bytes.equals(repeated) || parents(root, role) !== beforeParents) invalid(role, 'The document changed during reading; reload it.');
    return { bytes, digest: instructionDigest(bytes), identity: identity(after) };
  } catch (error) {
    if (error instanceof FactoryError) throw error;
    invalid(role, 'The document could not be read stably.');
  } finally { closeSync(fd); }
}
export function parseRoleInstructions(bytes: Buffer, role: AgentRole): RoleInstructionDocument {
  try {
    if (bytes.length > maximumBytes) throw new Error();
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (text.includes('\0')) throw new Error();
    const document = parseDocument(text, { uniqueKeys: true, strict: true });
    if (document.errors.length || document.warnings.length) throw new Error();
    visit(document, (_key, node) => { if (isAlias(node) || node !== null && typeof node === 'object' && 'tag' in node && node.tag) throw new Error(); });
    return roleInstructionDocumentSchema.parse(document.toJS({ maxAliasCount: 0 }));
  } catch { invalid(role, 'Invalid document. Use UTF-8 YAML with only version: 1, general and nonessential strings. Duplicate keys, aliases, tags, NUL bytes and oversized documents are unsupported.'); }
}
export function roleInstructionState(project: Pick<Project, 'id' | 'name' | 'repo_path'>, role: AgentRole): RoleInstructionState {
  const state: RoleInstructionState = { projectId: project.id, repositoryName: project.name, repositoryPath: project.repo_path, role, relativePath: roleFilenames[role], document: null, defaults: { ...roleDefaults[role] }, source: 'error', digest: null, error: null, canRestore: false };
  try {
    const file = raw(project.repo_path, role);
    state.digest = file?.digest ?? null;
    state.canRestore = true;
    state.document = file ? parseRoleInstructions(file.bytes, role) : { ...roleDefaults[role] };
    state.source = file ? 'repository' : 'defaults';
  } catch (error) { state.error = (error as Error).message; }
  return state;
}
export function resolveRoleInstructions(root: string, role: AgentRole) {
  const file = raw(root, role);
  return captureRole(role, file ? parseRoleInstructions(file.bytes, role) : roleDefaults[role], file ? 'repository' : 'defaults', file?.digest ?? null);
}
function exclusive(path: string, bytes: Buffer) {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
}
function flushDirectory(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
// Synchronous writes serialize service callers; the digest still detects external editors.
// Checkpoints permit deterministic fault/race tests; they are not exposed through service commands.
export function writeRoleInstructions(root: string, role: AgentRole, expectedDigest: string | null, document: RoleInstructionDocument, checkpoint?: (point: 'prepared' | 'replacing' | 'installing' | 'displaced' | 'replaced') => void) {
  const parsed = roleInstructionDocumentSchema.parse(document);
  const bytes = Buffer.from(stringify(parsed, { lineWidth: 0 }));
  if (bytes.length > maximumBytes) invalid(role, 'The serialized document exceeds 64 KiB.');
  const path = join(root, roleFilenames[role]), directory = dirname(path);
  if (activeWrites.has(path)) fail('CONFLICT', `${roleFilenames[role]} is being saved. Keep the draft and reload before retrying.`);
  activeWrites.add(path);
  let temporary: string | undefined, recovery: string | undefined, displaced: string | undefined, displacedDirectory: string | undefined, replaced = false;
  let parentIdentity: string | null = null;
  const sameMovedFile = (file: Raw | null, expected: Raw) => file?.digest === expected.digest &&
    // Moving a pathname changes ctime, but not inode, size or mtime.
    file.identity.split(':').slice(0, 4).join(':') === expected.identity.split(':').slice(0, 4).join(':');
  try {
    const previous = raw(root, role);
    if ((previous?.digest ?? null) !== expectedDigest) fail('CONFLICT', `${roleFilenames[role]} changed on disk. Keep the draft; reload explicitly before saving again.`);
    parentIdentity = parents(root, role, true);
    temporary = join(directory, `.role-${randomUUID()}.tmp`);
    exclusive(temporary, bytes);
    const tempIdentity = identity(lstatSync(temporary));
    // Preserve prior bytes independently of the file's inode, including in-place external edits.
    if (previous) {
      recovery = join(directory, `.role-${role}-${randomUUID()}.recovery`);
      exclusive(recovery, previous.bytes);
      flushDirectory(directory);
    }
    checkpoint?.('prepared');
    checkpoint?.('replacing');
    const latest = raw(root, role);
    if (parents(root, role) !== parentIdentity || (latest?.digest ?? null) !== expectedDigest || latest?.identity !== previous?.identity) fail('CONFLICT', `${roleFilenames[role]} changed during save. Reload before retrying.`);
    checkpoint?.('installing');
    if (previous) {
      // Capture the actual directory entry atomically, including a replacement that
      // arrived after the last read. A private directory gives rename its own target.
      displacedDirectory = join(directory, `.role-${role}-${randomUUID()}.displaced`);
      mkdirSync(displacedDirectory, { mode: 0o700 });
      const capturedPath = join(displacedDirectory, 'document');
      try { renameSync(path, capturedPath); }
      catch (error) {
        if (missing(error)) fail('CONFLICT', `${roleFilenames[role]} was removed during save. Reload before retrying.`);
        throw error;
      }
      displaced = capturedPath;
      flushDirectory(displacedDirectory);
      flushDirectory(directory);
      if (!sameMovedFile(raw(root, role, displaced), previous)) fail('CONFLICT', `${roleFilenames[role]} changed during save. The displaced edit is preserved.`);
      checkpoint?.('displaced');
    }
    if (parents(root, role) !== parentIdentity) fail('CONFLICT', `${roleFilenames[role]} parent changed during save.`);
    // link is an atomic no-replace installation. Unlike rename, it cannot destroy
    // a file created by an external editor after checking or displacing the old one.
    try { linkSync(temporary, path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') fail('CONFLICT', `${roleFilenames[role]} was created during save. Reload before retrying.`);
      throw error;
    }
    replaced = true;
    flushDirectory(directory);
    checkpoint?.('replaced');
    const result = raw(root, role);
    // rename may change ctime; compare the inode plus the exact bytes after replacement.
    if (parents(root, role) !== parentIdentity || !result || result.digest !== instructionDigest(bytes) || result.identity.split(':').slice(0, 2).join(':') !== tempIdentity.split(':').slice(0, 2).join(':')) fail('CONFLICT', `${roleFilenames[role]} was replaced during save. Reload and inspect the current document.`);
    if (displaced && previous && !sameMovedFile(raw(root, role, displaced), previous)) fail('CONFLICT', `${roleFilenames[role]} displaced content changed during save. Inspect the preserved edit.`);
    if (displaced) {
      unlinkSync(displaced); displaced = undefined;
      rmdirSync(displacedDirectory!); displacedDirectory = undefined;
    }
    // The installed document is already flushed and verified. Cleanup failure must
    // not turn a durable save into a failed save after deleting its recovery bytes.
    if (recovery) { try { unlinkSync(recovery); recovery = undefined; } catch { /* Retain the recovery file. */ } }
    return result.digest;
  } catch (error) {
    // Restore a displaced entry only if the destination is still absent. This
    // also restores an unexpected external replacement without overwriting edits.
    if (displaced) {
      try { if (parents(root, role) === parentIdentity) { linkSync(displaced, path); flushDirectory(directory); } }
      catch { /* Keep the captured entry for explicit recovery. */ }
    }
    const suffix = (recovery ? ` Previous content is preserved at ${recovery}.` : '') +
      (displaced ? ` Displaced content is preserved at ${displaced}.` : '') +
      (recovery || displaced ? ' No newer file was overwritten during recovery.' : '');
    if (error instanceof FactoryError && error.code === 'CONFLICT') fail('CONFLICT', error.message + suffix);
    if (error instanceof FactoryError && !replaced && !recovery) throw error;
    fail('ROLE_WRITE_FAILED', `${roleFilenames[role]} could not be saved durably. Keep your draft, inspect the file and reload before retrying.${suffix}`);
  } finally {
    // Never follow a changed directory to remove a temporary file.
    if (temporary) { try { if (parents(root, role) === parentIdentity) unlinkSync(temporary); } catch { /* Leave recoverable artifacts on failure. */ } }
    activeWrites.delete(path);
  }
}
