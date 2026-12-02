import { z } from 'zod';

export const searchSchema = z.object({
  query: z.string().min(1).max(500), pathPrefix: z.string().max(500),
  caseSensitive: z.boolean(), maxResults: z.number().int().min(1).max(100),
}).strict();
export const linesSchema = z.object({
  path: z.string().min(1).max(500), startLine: z.number().int().min(1), endLine: z.number().int().min(1),
}).strict().refine(value => value.endLine >= value.startLine && value.endLine - value.startLine < 200, 'Read at most 200 lines at a time.');
export const searchTool = { type: 'function', name: 'search_repository', description: 'Search allowed text files for a literal string. Set pathPrefix to an empty string for the whole repository. Returns bounded, redacted line snippets; no regular expressions or shell.', inputSchema: z.toJSONSchema(searchSchema) };
// Refinements enforce runtime bounds; the provider schema describes the fields.
export const linesTool = { type: 'function', name: 'read_repository_lines', description: 'Read an inclusive range of at most 200 lines, with a file digest for patch edits. Prefer this to reading an entire large file.', inputSchema: z.toJSONSchema(linesSchema) };

export function readLines(content: string, startLine: number, endLine: number) {
  const lines = content.split('\n');
  const excerpt = lines.slice(startLine - 1, endLine).map((text, index) => `${startLine + index}: ${text}`).join('\n');
  return { startLine, endLine: Math.min(endLine, lines.length), totalLines: lines.length, content: excerpt.slice(0, 24000), truncated: excerpt.length > 24000 };
}

export function searchText(input: z.infer<typeof searchSchema>, files: string[], read: (path: string) => string | null) {
  const matches: { path: string; line: number; text: string }[] = [];
  const query = input.caseSensitive ? input.query : input.query.toLowerCase();
  let bytes = 0, output = 0, scannedFiles = 0, skippedFiles = 0, truncated = false;
  for (const path of files.filter(path => path.startsWith(input.pathPrefix))) {
    if (bytes >= 8 * 1024 * 1024) { truncated = true; break; }
    const content = read(path);
    if (content === null) { skippedFiles++; continue; }
    bytes += Buffer.byteLength(content); scannedFiles++;
    const lines = content.split('\n');
    for (let index = 0; index < lines.length; index++) {
      const at = (input.caseSensitive ? lines[index] : lines[index].toLowerCase()).indexOf(query);
      if (at < 0) continue;
      const text = lines[index].slice(Math.max(0, at - 100), Math.max(0, at - 100) + 400);
      if (matches.length >= input.maxResults || output + path.length + text.length > 24000) { truncated = true; break; }
      matches.push({ path, line: index + 1, text }); output += path.length + text.length;
    }
    if (truncated) break;
  }
  return { matches, scannedFiles, skippedFiles, truncated };
}
