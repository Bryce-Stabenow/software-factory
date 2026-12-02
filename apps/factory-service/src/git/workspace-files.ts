import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { z } from 'zod';
import { isUtf8 } from 'node:buffer';
import { allowedPath, redact } from '../agents/snapshot.js';
import { CodexError } from '../agents/rpc.js';
import { git } from './workspaces.js';
import { linesSchema, linesTool, readLines, searchSchema, searchText, searchTool } from './text-tools.js';

const writeSchema = z.object({ path: z.string().min(1).max(500), content: z.string().max(1024 * 1024), expectedDigest: z.string().length(64).nullable() });
const deleteSchema = z.object({ path: z.string().min(1).max(500), expectedDigest: z.string().length(64) });
const patchSchema = z.object({ path: z.string().min(1).max(500), expectedDigest: z.string().length(64), edits: z.array(z.object({ oldText: z.string().min(1).max(1024 * 1024), newText: z.string().max(1024 * 1024) }).strict()).min(1).max(50) }).strict();
const hash = (content: Buffer | string) => createHash('sha256').update(content).digest('hex');
export const implementationTools = [
  { type: 'function', name: 'list_repository_files', description: 'List readable text-file candidates in this task Git worktree.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { type: 'function', name: 'read_repository_file', description: 'Read a worktree text file and its SHA-256 digest. Read before replacing or deleting an existing file.', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } },
  searchTool, linesTool,
  { type: 'function', name: 'patch_repository_file', description: 'Apply small exact-text edits to a previously read file. Each oldText must occur exactly once in the current file; edits apply in order and all must succeed. Use the latest read digest. Unchanged text is preserved, including redacted content. Prefer this to rewriting entire files.', inputSchema: z.toJSONSchema(patchSchema) },
  { type: 'function', name: 'write_repository_file', description: 'Create or replace a text file within this task worktree only. expectedDigest is null for a new file, or the digest returned by reading the existing file. No shell or Git metadata edits.', inputSchema: z.toJSONSchema(writeSchema) },
  { type: 'function', name: 'delete_repository_file', description: 'Delete one previously read text file in this task worktree, if its digest still matches. No directory or Git metadata deletion.', inputSchema: z.toJSONSchema(deleteSchema) },
];

export class WorkspaceFiles {
  private calls = 0;
  private bytesWritten = 0;
  private written = new Set<string>();
  private reads = new Map<string, string>();
  private root: string;
  constructor(path: string, private guard: () => void) { this.root = realpathSync(path); }
  touched() { return [...this.written].sort(); }
  private files() {
    const names = git(this.root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
    return [...new Set([...names, ...this.written])].filter(name => this.permitted(name)).sort().slice(0, 3000);
  }
  private permitted(path: string) { return allowedPath(path) && !/(^|\/)(\.gitattributes|\.gitmodules)$/.test(path) && !path.includes('\\') && !path.startsWith('-') && !path.includes('\0'); }
  private target(name: string) {
    if (!this.permitted(name)) throw new CodexError('POLICY_DENIED', 'This path is outside the allowed implementation file scope.');
    const path = join(this.root, name), rel = relative(this.root, path);
    if (!rel || rel.startsWith('..' + sep) || rel === '..') throw new CodexError('POLICY_DENIED', 'Worktree path escape denied.');
    let cursor = this.root;
    for (const part of rel.split(sep)) {
      cursor = join(cursor, part);
      if (existsSync(cursor) && (lstatSync(cursor).isSymbolicLink() || realpathSync(cursor) !== cursor)) throw new CodexError('POLICY_DENIED', 'Symlinked implementation paths are not supported.');
    }
    return path;
  }
  private current(name: string, inventory?: Set<string>) {
    const path = this.target(name);
    if (!existsSync(path)) return null;
    if (!(inventory ?? new Set(this.files())).has(name)) throw new CodexError('POLICY_DENIED', 'Ignored files cannot be inspected or replaced.');
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 1024 * 1024) throw new CodexError('POLICY_DENIED', 'Implementation tools support regular text files up to 1 MiB.');
    const content = readFileSync(path);
    if (content.includes(0) || !isUtf8(content)) throw new CodexError('POLICY_DENIED', 'Binary file edits are not enabled.');
    return { digest: hash(content), content: redact(content.toString('utf8')), raw: content.toString('utf8') };
  }
  private replace(name: string, content: string, expectedDigest: string | null) {
    const path = this.target(name), before = this.current(name);
    if ((before?.digest ?? null) !== expectedDigest) throw new CodexError('WORKSPACE_CONFLICT', 'File digest changed. Read the current file before trying again.');
    if (Buffer.byteLength(content) > 1024 * 1024 || content.includes('\0')) throw new CodexError('POLICY_DENIED', 'Edits must produce a text file no larger than 1 MiB.');
    this.bytesWritten += Buffer.byteLength(content);
    if (this.bytesWritten > 10 * 1024 * 1024 || this.written.size >= 200 && !this.written.has(name)) throw new CodexError('TOOL_LIMIT', 'Implementation exceeded its file-write budget.');
    this.guard(); mkdirSync(dirname(path), { recursive: true }); this.target(name);
    const temporary = join(dirname(path), `.kulumin-${randomUUID()}.tmp`);
    try { writeFileSync(temporary, content, { flag: 'wx', mode: existsSync(path) ? lstatSync(path).mode & 0o777 : 0o644 }); renameSync(temporary, path); }
    finally { if (existsSync(temporary)) unlinkSync(temporary); }
    this.written.add(name); this.reads.delete(name);
    return JSON.stringify({ path: name, digest: hash(content), written: true });
  }
  call(tool: string, input: unknown): string {
    this.guard();
    if (++this.calls > 500) throw new CodexError('TOOL_LIMIT', 'Implementation exceeded 500 file-tool calls.');
    if (tool === 'list_repository_files') return JSON.stringify(this.files());
    if (tool === 'search_repository') {
      const value = searchSchema.parse(input);
      if (value.pathPrefix && !this.permitted(value.pathPrefix)) throw new CodexError('POLICY_DENIED', 'Search path is outside the allowed scope.');
      const files = this.files(), inventory = new Set(files);
      return JSON.stringify(searchText(value, files, path => {
        try { this.guard(); return this.current(path, inventory)?.content ?? null; }
        catch (error) { if (error instanceof CodexError && error.code === 'POLICY_DENIED') return null; throw error; }
      }));
    }
    if (tool === 'read_repository_file' || tool === 'read_repository_lines') {
      const { path } = z.object({ path: z.string().min(1) }).parse(input);
      const file = this.current(path);
      if (!file) throw new CodexError('NOT_FOUND', 'The requested worktree file does not exist.');
      this.reads.set(path, file.digest);
      if (tool === 'read_repository_lines') {
        const value = linesSchema.parse(input);
        return JSON.stringify({ path, digest: file.digest, ...readLines(file.content, value.startLine, value.endLine) });
      }
      return JSON.stringify({ path, digest: file.digest, content: file.content });
    }
    if (tool === 'patch_repository_file') {
      const value = patchSchema.parse(input), before = this.current(value.path);
      if (!before || before.digest !== value.expectedDigest || this.reads.get(value.path) !== value.expectedDigest) throw new CodexError('WORKSPACE_CONFLICT', 'File digest changed or the file has not been read. Read the current file before patching.');
      let content = before.raw;
      for (const edit of value.edits) {
        const at = content.indexOf(edit.oldText);
        if (at < 0 || content.indexOf(edit.oldText, at + 1) >= 0) throw new CodexError('WORKSPACE_CONFLICT', 'Patch text must match exactly once. Read the relevant lines and provide unique context.');
        content = content.slice(0, at) + edit.newText + content.slice(at + edit.oldText.length);
        if (Buffer.byteLength(content) > 1024 * 1024) throw new CodexError('TOOL_LIMIT', 'Patched file exceeds 1 MiB.');
      }
      return this.replace(value.path, content, value.expectedDigest);
    }
    if (tool === 'write_repository_file') {
      const value = writeSchema.parse(input);
      return this.replace(value.path, value.content, value.expectedDigest);
    }
    if (tool === 'delete_repository_file') {
      const value = deleteSchema.parse(input), before = this.current(value.path);
      if (!before || before.digest !== value.expectedDigest) throw new CodexError('WORKSPACE_CONFLICT', 'File digest changed or the file is missing.');
      this.guard(); unlinkSync(this.target(value.path)); this.written.add(value.path);
      return JSON.stringify({ path: value.path, deleted: true });
    }
    throw new CodexError('POLICY_DENIED', 'Only task-worktree file tools are permitted.');
  }
}
