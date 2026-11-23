// Every extension source file must parse, and every named import must exist in the module it comes from.
// A syntax error in one background module stops the whole worker, and the unit tests import only some of
// them, so this checks all of them statically.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const root = new URL('../src/', import.meta.url).pathname;

async function files(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...await files(p));
    else if (p.endsWith('.js')) out.push(p);
  }
  return out;
}

test('every source file parses', async () => {
  const bad = [];
  for (const f of await files(root)) {
    try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); } catch (e) { bad.push(`${f}: ${String(e.stderr).split('\n').slice(0, 4).join(' ')}`); }
  }
  assert.deepEqual(bad, []);
});

test('every named import exists in the imported module', async () => {
  const exportsOf = new Map();
  const exported = async (file) => {
    if (!exportsOf.has(file)) {
      const src = await readFile(file, 'utf8');
      const names = new Set();
      for (const m of src.matchAll(/^export\s+(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
      for (const m of src.matchAll(/^export\s*\{([^}]*)\}/gm)) for (const n of m[1].split(',')) { const x = n.trim().split(/\s+as\s+/).pop(); if (x) names.add(x); }
      exportsOf.set(file, names);
    }
    return exportsOf.get(file);
  };
  const missing = [];
  for (const f of await files(root)) {
    const src = await readFile(f, 'utf8');
    for (const m of src.matchAll(/^import\s*\{([^}]*)\}\s*from\s*'(\.[^']+)'/gm)) {
      const target = resolve(dirname(f), m[2]);
      const have = await exported(target).catch(() => null);
      if (!have) { missing.push(`${f}: module ${m[2]} not found`); continue; }
      for (const n of m[1].split(',')) {
        const name = n.trim().split(/\s+as\s+/)[0];
        if (name && !have.has(name)) missing.push(`${f.slice(root.length)}: ${name} is not exported by ${m[2]}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});
