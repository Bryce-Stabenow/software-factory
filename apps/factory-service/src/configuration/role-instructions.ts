import { constants, closeSync, fstatSync, fsyncSync, lstatSync, openSync, readSync, realpathSync, writeFileSync, type Stats } from 'node:fs';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import directoryFs from '@factory/directory-fs';
import { isAlias, parseDocument, stringify, visit } from 'yaml';
import { roleFilenames, roleInstructionDocumentSchema, type AgentRole, type Project, type RoleInstructionDocument, type RoleInstructionState } from '../../../../packages/contracts/src/index.js';
import { fail, FactoryError } from '../workflows/engine.js';
import { captureRole, instructionDigest, roleDefaults } from '../agents/role-instructions.js';

const maximumBytes = 64 * 1024;
const activeWrites = new Set<string>();
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const identity = (stat: Stats) => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
const inode = (stat: Stats) => [stat.dev, stat.ino].join(':');
type Checkpoint = (point: 'created-kulumin' | 'created-roles' | 'flushing-root' | 'flushing-kulumin' | 'parents-validated' | 'prepared' | 'replacing' | 'installing' | 'displacement-validated' | 'displaced' | 'replaced' | 'cleanup') => void;
function invalid(role: AgentRole, detail: string): never {
  return fail('ROLE_INSTRUCTIONS_INVALID', `${roleFilenames[role]}: ${detail} Repair the filesystem path and reload, or edit/restore this role in Project settings, then retry the affected stage. Existing task work is preserved.`);
}

// Each parent is opened relative to the preceding pinned directory, with no
// symlink traversal. All subsequent I/O uses these handles, never repository paths.
function parents(root: string, role: AgentRole, create = false, checkpoint?: Checkpoint) {
  const handles: number[] = [];
  const ids: string[] = [];
  const parts = ['.kulumin', 'roles'];
  const close = () => { for (const fd of handles.reverse()) closeSync(fd); };
  const valid = () => {
    try {
      if (realpathSync(root) !== root || inode(lstatSync(root)) !== ids[0]) return false;
      for (let index = 0; index < parts.length; index++) {
        const fd = directoryFs.open(handles[index], parts[index], constants.O_RDONLY | constants.O_DIRECTORY);
        try { if (inode(fstatSync(fd)) !== ids[index + 1]) return false; } finally { closeSync(fd); }
      }
      return true;
    } catch { return false; }
  };
  try {
    if (realpathSync(root) !== root) invalid(role, 'The connected repository canonical path changed; reconnect it.');
    const rootFd = openSync(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    handles.push(rootFd); ids.push(inode(fstatSync(rootFd)));
    if (realpathSync(root) !== root || inode(lstatSync(root)) !== ids[0]) invalid(role, 'The connected repository canonical path changed; reconnect it.');
    for (let index = 0; index < parts.length; index++) {
      const parentFd = handles[index], part = parts[index];
      let fd: number;
      try { fd = directoryFs.open(parentFd, part, constants.O_RDONLY | constants.O_DIRECTORY); }
      catch (error) {
        if (!missing(error)) throw error;
        if (!create) { close(); return null; }
        directoryFs.mkdir(parentFd, part, 0o755);
        checkpoint?.(index === 0 ? 'created-kulumin' : 'created-roles');
        // Flush the containing directory, not just the new directory's contents.
        checkpoint?.(index === 0 ? 'flushing-root' : 'flushing-kulumin');
        fsyncSync(parentFd);
        fd = directoryFs.open(parentFd, part, constants.O_RDONLY | constants.O_DIRECTORY);
      }
      handles.push(fd); ids.push(inode(fstatSync(fd)));
      // Also flush existing entries: a previous failed flush may have left them.
      if (create) fsyncSync(parentFd);
    }
    if (!valid()) invalid(role, 'The repository parent directories changed; reload.');
    return { fd: handles[2], valid, close };
  } catch (error) {
    close();
    if (error instanceof FactoryError) throw error;
    if (create && !['ENOENT', 'ENOTDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      fail('ROLE_WRITE_FAILED', `${roleFilenames[role]} parent directories could not be saved durably. Keep the draft and reload before retrying.`);
    }
    invalid(role, 'The repository or parent directories must be readable directories, never symlinks.');
  }
}
type Raw = { bytes: Buffer; digest: string; identity: string };
function rawAt(directory: number, name: string, role: AgentRole): Raw | null {
  let fd: number;
  try { fd = directoryFs.open(directory, name, constants.O_RDONLY); }
  catch (error) {
    if (missing(error)) return null;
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
    const bytes = read(), repeated = read(), after = fstatSync(fd);
    const finalFd = directoryFs.open(directory, name, constants.O_RDONLY);
    try {
      const final = fstatSync(finalFd);
      if (identity(before) !== identity(after) || identity(final) !== identity(after) || !final.isFile() || !bytes.equals(repeated)) invalid(role, 'The document changed during reading; reload it.');
    } finally { closeSync(finalFd); }
    return { bytes, digest: instructionDigest(bytes), identity: identity(after) };
  } catch (error) {
    if (error instanceof FactoryError) throw error;
    invalid(role, 'The document could not be read stably.');
  } finally { closeSync(fd); }
}
function raw(root: string, role: AgentRole): Raw | null {
  const directory = parents(root, role);
  if (!directory) return null;
  try {
    const file = rawAt(directory.fd, basename(roleFilenames[role]), role);
    if (!directory.valid()) invalid(role, 'The document parents changed during reading; reload it.');
    return file;
  } finally { directory.close(); }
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
function exclusive(directory: number, name: string, bytes: Buffer) {
  const fd = directoryFs.open(directory, name, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try { writeFileSync(fd, bytes); fsyncSync(fd); return identity(fstatSync(fd)); } finally { closeSync(fd); }
}
// Synchronous writes serialize service callers; the digest still detects external editors.
// Checkpoints permit deterministic fault/race tests; they are not exposed through service commands.
export function writeRoleInstructions(root: string, role: AgentRole, expectedDigest: string | null, document: RoleInstructionDocument, checkpoint?: Checkpoint) {
  const parsed = roleInstructionDocumentSchema.parse(document);
  const bytes = Buffer.from(stringify(parsed, { lineWidth: 0 }));
  if (bytes.length > maximumBytes) invalid(role, 'The serialized document exceeds 64 KiB.');
  const path = join(root, roleFilenames[role]), name = basename(path);
  if (activeWrites.has(path)) fail('CONFLICT', `${roleFilenames[role]} is being saved. Keep the draft and reload before retrying.`);
  activeWrites.add(path);
  let temporary: string | undefined, recovery: string | undefined, displacedDirectory: string | undefined;
  let displacedFd: number | undefined, displaced = false, replaced = false;
  let directory: ReturnType<typeof parents> = null;
  const sameMovedFile = (file: Raw | null, expected: Raw) => file?.digest === expected.digest &&
    // Moving a pathname changes ctime, but not inode, size or mtime.
    file.identity.split(':').slice(0, 4).join(':') === expected.identity.split(':').slice(0, 4).join(':');
  const checkParents = () => {
    if (!directory?.valid()) fail('CONFLICT', `${roleFilenames[role]} parent changed during save. Reload before retrying.`);
  };
  const checkDisplacement = () => {
    if (displacedFd === undefined || !displacedDirectory) return;
    const fd = directoryFs.open(directory!.fd, displacedDirectory, constants.O_RDONLY | constants.O_DIRECTORY);
    try { if (inode(fstatSync(fd)) !== inode(fstatSync(displacedFd))) fail('CONFLICT', `${roleFilenames[role]} recovery directory changed during save.`); }
    finally { closeSync(fd); }
  };
  try {
    const previous = raw(root, role);
    if ((previous?.digest ?? null) !== expectedDigest) fail('CONFLICT', `${roleFilenames[role]} changed on disk. Keep the draft; reload explicitly before saving again.`);
    directory = parents(root, role, true, checkpoint)!;
    checkpoint?.('parents-validated');
    temporary = `.role-${randomUUID()}.tmp`;
    const tempIdentity = exclusive(directory.fd, temporary, bytes);
    if (previous) {
      recovery = `.role-${role}-${randomUUID()}.recovery`;
      exclusive(directory.fd, recovery, previous.bytes);
      fsyncSync(directory.fd);
    }
    checkpoint?.('prepared');
    checkpoint?.('replacing');
    checkParents();
    const latest = rawAt(directory.fd, name, role);
    if ((latest?.digest ?? null) !== expectedDigest || latest?.identity !== previous?.identity) fail('CONFLICT', `${roleFilenames[role]} changed during save. Reload before retrying.`);
    checkpoint?.('installing');
    if (previous) {
      // Rename captures a late external replacement; linkat below never overwrites.
      displacedDirectory = `.role-${role}-${randomUUID()}.displaced`;
      directoryFs.mkdir(directory.fd, displacedDirectory, 0o700);
      displacedFd = directoryFs.open(directory.fd, displacedDirectory, constants.O_RDONLY | constants.O_DIRECTORY);
      fsyncSync(directory.fd);
      checkpoint?.('displacement-validated');
      try { directoryFs.rename(directory.fd, name, displacedFd, 'document'); }
      catch (error) {
        if (missing(error)) fail('CONFLICT', `${roleFilenames[role]} was removed during save. Reload before retrying.`);
        throw error;
      }
      displaced = true;
      fsyncSync(displacedFd);
      fsyncSync(directory.fd);
      checkDisplacement();
      if (!sameMovedFile(rawAt(displacedFd, 'document', role), previous)) fail('CONFLICT', `${roleFilenames[role]} changed during save. The displaced edit is preserved.`);
      checkpoint?.('displaced');
    }
    checkParents();
    try { directoryFs.link(directory.fd, temporary, directory.fd, name); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') fail('CONFLICT', `${roleFilenames[role]} was created during save. Reload before retrying.`);
      throw error;
    }
    replaced = true;
    fsyncSync(directory.fd);
    checkpoint?.('replaced');
    const result = rawAt(directory.fd, name, role);
    checkParents();
    if (!result || result.digest !== instructionDigest(bytes) || result.identity.split(':').slice(0, 2).join(':') !== tempIdentity.split(':').slice(0, 2).join(':')) fail('CONFLICT', `${roleFilenames[role]} was replaced during save. Reload and inspect the current document.`);
    checkDisplacement();
    if (displaced && previous && !sameMovedFile(rawAt(displacedFd!, 'document', role), previous)) fail('CONFLICT', `${roleFilenames[role]} displaced content changed during save. Inspect the preserved edit.`);
    checkpoint?.('cleanup');
    checkParents();
    checkDisplacement();
    if (displaced) {
      directoryFs.unlink(displacedFd!, 'document'); displaced = false;
      directoryFs.unlink(directory.fd, displacedDirectory!, true); displacedDirectory = undefined;
    }
    if (recovery) { try { directoryFs.unlink(directory.fd, recovery); recovery = undefined; } catch { /* Retain the recovery file. */ } }
    return result.digest;
  } catch (error) {
    if (displaced && directory) {
      // Both ends remain anchored even if an external process renamed a parent.
      try { directoryFs.link(displacedFd!, 'document', directory.fd, name); fsyncSync(directory.fd); }
      catch { /* Keep the captured entry for explicit recovery. */ }
    }
    const artifact = (entry: string) => join(root, '.kulumin', 'roles', entry);
    const suffix = (recovery ? ` Previous content is preserved at ${artifact(recovery)}.` : '') +
      (displaced ? ` Displaced content is preserved at ${artifact(displacedDirectory!)}/document.` : '') +
      (recovery || displaced ? ' If a parent was moved, locate these entries in that original directory. No newer file was overwritten during recovery.' : '');
    if (error instanceof FactoryError && error.code === 'CONFLICT') fail('CONFLICT', error.message + suffix);
    if (error instanceof FactoryError && !replaced && !recovery) throw error;
    fail('ROLE_WRITE_FAILED', `${roleFilenames[role]} could not be saved durably. Keep your draft, inspect the file and reload before retrying.${suffix}`);
  } finally {
    if (temporary && directory) { try { directoryFs.unlink(directory.fd, temporary); } catch { /* Retain on failure. */ } }
    if (displacedFd !== undefined) closeSync(displacedFd);
    directory?.close();
    activeWrites.delete(path);
  }
}
