import test from 'node:test';
import assert from 'node:assert/strict';
import { bashPath } from '../db/bash-path.mjs';

test('Windows rejects WSL launchers and non-Git Bash on PATH', () => {
  const available = new Set(['C:/Windows/System32/bash.exe', 'C:/msys64/usr/bin/bash.exe']);
  assert.throws(() => bashPath('win32', { PATH: 'C:/Windows/System32;C:/msys64/usr/bin' }, path => {
    return available.has(path.replaceAll('\\', '/'));
  }), /WSL launchers are unsupported/);
});

test('native Git Bash discovery covers standard and per-user installations and Git on PATH', () => {
  for (const [env, expected] of [
    [{ ProgramFiles: 'C:/Native' }, 'C:/Native/Git/bin/bash.exe'],
    [{ 'ProgramFiles(x86)': 'C:/Apps (x86)' }, 'C:/Apps (x86)/Git/bin/bash.exe'],
    [{ LOCALAPPDATA: 'C:/User/AppData/Local' }, 'C:/User/AppData/Local/Programs/Git/bin/bash.exe'],
    [{ Path: '"D:\\Tools\\Git\\cmd"' }, 'D:/Tools/Git/bin/bash.exe'],
    [{ PATH: 'D:/PortableGit/usr/bin' }, 'D:/PortableGit/bin/bash.exe'],
  ]) {
    const available = [expected, expected.replace('/bin/bash.exe', '/git-bash.exe')];
    const found = bashPath('win32', env, path => available.includes(path.replaceAll('\\', '/')));
    assert.equal(found.replaceAll('\\', '/'), expected);
  }
  assert.equal(bashPath('linux', {}, () => { throw new Error('unexpected lookup'); }), 'bash');
});
