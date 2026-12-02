// Compile with argv arrays: node-gyp's Makefiles do not quote header paths
// containing spaces (including the packaged app's isolated dependency cache).
const { mkdtempSync, mkdirSync, copyFileSync, rmSync, existsSync, realpathSync } = require('node:fs');
const { dirname, join } = require('node:path');
const { tmpdir } = require('node:os');
const { spawnSync } = require('node:child_process');
const run = (command, args) => {
  const result = spawnSync(command, args, { stdio: 'inherit', shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(command + ' failed with status ' + result.status);
};
function compileAddon(headers, output) {
  run(process.env.CXX || 'c++', [
    // Node loads an MH_BUNDLE on macOS. -shared creates an MH_DYLIB whose
    // LC_ID_DYLIB contains the temporary output path, breaking relocatability
    // checks even when every real dependency is a system library.
    '-std=c++17', process.platform === 'darwin' ? '-bundle' : '-shared', '-fPIC', '-I', headers,
    ...(process.platform === 'darwin' ? ['-undefined', 'dynamic_lookup'] : []),
    join(__dirname, 'directory_fs.cc'), '-o', output,
  ]);
}
function build() {
  if (!['darwin', 'linux'].includes(process.platform)) throw new Error('Directory-relative filesystem operations require macOS or Linux.');
  const temporary = mkdtempSync(join(tmpdir(), 'kulumin-directory-fs-'));
  try {
    // Official Node installations already include the matching headers. Keep
    // the node-gyp fallback for installations that ship only the executable.
    let headers = join(dirname(dirname(realpathSync(process.execPath))), 'include/node');
    if (!existsSync(join(headers, 'node_api.h'))) {
      run(process.execPath, [require.resolve('node-gyp/bin/node-gyp.js'), 'install', '--ensure', '--devdir', temporary]);
      headers = join(temporary, process.versions.node, 'include/node');
    }
    const output = join(temporary, 'directory_fs.node');
    compileAddon(headers, output);
    const destination = join(__dirname, 'build/Release');
    mkdirSync(destination, { recursive: true });
    copyFileSync(output, join(destination, 'directory_fs.node'));
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}
module.exports = { compileAddon };
if (require.main === module) build();
