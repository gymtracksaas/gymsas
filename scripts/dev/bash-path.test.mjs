import test from 'node:test';
import assert from 'node:assert/strict';
import { bashPath } from '../db/bash-path.mjs';

test('Windows never falls back to a PATH Bash launcher', () => {
  const checked = [];
  assert.throws(() => bashPath('win32', { ProgramFiles: 'C:/Native', PATH: 'C:/Windows/System32' }, path => {
    checked.push(path);
    return false;
  }), /WSL launchers are unsupported/);
  assert.equal(checked.length, 1);
  assert.match(checked[0], /Git[\\/]bin[\\/]bash.exe$/);
});

test('native Git Bash is selected explicitly and Linux keeps its shell', () => {
  assert.match(bashPath('win32', { ProgramFiles: 'C:/Native' }, () => true), /Git[\\/]bin[\\/]bash.exe$/);
  assert.equal(bashPath('linux', {}, () => { throw new Error('unexpected lookup'); }), 'bash');
});
