// Compile with argv arrays: node-gyp's Makefiles do not quote header paths
// containing spaces (including the packaged app's isolated dependency cache).
const { mkdtempSync, mkdirSync, copyFileSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { spawnSync } = require('node:child_process');
if (!['darwin', 'linux'].includes(process.platform)) throw new Error('Directory-relative filesystem operations require macOS or Linux.');
const temporary = mkdtempSync(join(tmpdir(), 'kulumin-directory-fs-'));
const run = (command, args) => {
  const result = spawnSync(command, args, { stdio: 'inherit', shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(command + ' failed with status ' + result.status);
};
try {
  run(process.execPath, [require.resolve('node-gyp/bin/node-gyp.js'), 'install', '--ensure', '--devdir', temporary]);
  const headers = join(temporary, process.versions.node, 'include/node');
  const output = join(temporary, 'directory_fs.node');
  run(process.env.CXX || 'c++', [
    '-std=c++17', '-shared', '-fPIC', '-I', headers,
    ...(process.platform === 'darwin' ? ['-undefined', 'dynamic_lookup'] : []),
    join(__dirname, 'directory_fs.cc'), '-o', output,
  ]);
  const destination = join(__dirname, 'build/Release');
  mkdirSync(destination, { recursive: true });
  copyFileSync(output, join(destination, 'directory_fs.node'));
} finally { rmSync(temporary, { recursive: true, force: true }); }
