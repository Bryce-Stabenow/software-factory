import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const headers = join(dirname(dirname(realpathSync(process.execPath))), 'include/node');
test('macOS directory addon is a relocatable Node bundle with only system dependencies', {
  skip: process.platform !== 'darwin' || !existsSync(join(headers, 'node_api.h')),
}, t => {
  const directory = mkdtempSync(join(tmpdir(), 'kulumin-native-package-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const build = join(directory, 'temporary build with spaces'), relocated = join(directory, 'relocated app with spaces');
  mkdirSync(build); mkdirSync(relocated);
  const original = join(build, 'directory_fs.node'), addon = join(relocated, 'directory_fs.node');
  // Exercise the production compiler invocation, not a second set of flags.
  require('../packages/directory-fs/build.cjs').compileAddon(headers, original);
  assert.match(execFileSync('/usr/bin/otool', ['-hv', original], { encoding: 'utf8' }), /\bBUNDLE\b/);
  assert.doesNotMatch(execFileSync('/usr/bin/otool', ['-l', original], { encoding: 'utf8' }), /LC_ID_DYLIB/);
  const libraries = execFileSync('/usr/bin/otool', ['-L', original], { encoding: 'utf8' }).split('\n').slice(1).filter(line => line.trim());
  for (const library of libraries) assert.match(library, /^\s*(\/usr\/lib\/|\/System\/Library\/)/);
  renameSync(original, addon); rmSync(build, { recursive: true });
  execFileSync(process.execPath, ['-e', `
    const fs = require('node:fs'), addon = require(process.argv[1]);
    const parent = fs.openSync('.', fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
    try {
      addon.mkdir(parent, 'child', 0o700);
      const child = addon.open(parent, 'child', fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
      fs.closeSync(child);
    } finally { fs.closeSync(parent); }
  `, addon], { cwd: relocated, env: { PATH: '/usr/bin:/bin' }, stdio: 'pipe' });
  assert.ok(existsSync(join(relocated, 'child')));
});
