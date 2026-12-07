#!/usr/bin/env node
/** Materialize the pinned full OpenMAIC source, then apply our reviewed fork overlay. */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, cp, mkdir, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const integration = join(root, 'integrations/openmaic');
const runtime = join(root, '.local/openmaic-native');
const pin = JSON.parse(await readFile(join(integration, 'upstream.json'), 'utf8'));
const args = process.argv.slice(2);
let source, dependencySource, install = true;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--source' || args[i] === '--reuse-dependencies') {
    const flag = args[i], value = args[++i];
    if (!value?.startsWith('/')) throw new Error(`${flag} requires an absolute path.`);
    if (flag === '--source') source = resolve(value);
    else { dependencySource = resolve(value); install = false; }
  }
  else if (args[i] === '--source-only') install = false;
  else throw new Error('Usage: node scripts/setup-openmaic-native.mjs [--source /existing/OpenMAIC] [--reuse-dependencies /existing/OpenMAIC | --source-only]');
}
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || major === 22 && minor < 19) throw new Error('OpenMAIC requires Node >=22.19.0.');
if (!/^[a-f0-9]{40}$/.test(pin.commit) || pin.repository !== 'https://github.com/THU-MAIC/OpenMAIC.git') throw new Error('Invalid pinned OpenMAIC source.');

async function run(command, commandArgs, cwd, capture = false) {
  return new Promise((yes, no) => {
    const child = spawn(command, commandArgs, { cwd, stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit', env: { ...process.env, COREPACK_ENABLE_AUTO_PIN: '0' } });
    let text = '';
    child.stdout?.on('data', chunk => { text += chunk; });
    child.once('error', no);
    child.once('exit', code => code === 0 ? yes(text.trim()) : no(new Error(`${command} failed with exit ${code}`)));
  });
}
async function exists(path) { try { await stat(path); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } }
async function files(directory, prefix = '') {
  if (!await exists(directory)) return [];
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name), name = join(prefix, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Symlinks are not allowed in fork overlays: ${name}`);
    if (entry.isDirectory()) result.push(...await files(path, name));
    else if (entry.isFile()) result.push(name);
  }
  return result.sort();
}
await mkdir(join(root, '.local'), { recursive: true });
if (!source) {
  source = join(root, '.local/openmaic-upstream.git');
  if (!await exists(source)) await run('git', ['init', '--bare', source], root);
  try { await run('git', ['cat-file', '-e', `${pin.commit}^{commit}`], source, true); }
  catch { await run('git', ['fetch', '--depth=1', '--filter=blob:none', pin.repository, pin.commit], source); }
}
await run('git', ['cat-file', '-e', `${pin.commit}^{commit}`], source, true);
const packageInfo = JSON.parse(await run('git', ['show', `${pin.commit}:package.json`], source, true));
if (packageInfo.version !== pin.version || !packageInfo.packageManager.startsWith(`${pin.packageManager}+`)) throw new Error('Pinned source metadata does not match.');

await mkdir(runtime, { recursive: true });
// This directory is generated. A refresh restores upstream files before applying
// overlays; data/, .next/ and dependencies are never deleted by this operation.
const receiptPath = join(runtime, '.studyc-source.json');
const dependencyMarker = join(runtime, '.studyc-dependency-cache');
// A source-only refresh retains installed modules, including external links.
// Preserve their origin too: the launcher needs it for Turbopack's source root.
let retainedDependencySource;
if (!dependencySource && !install && await exists(dependencyMarker)) {
  retainedDependencySource = (await readFile(dependencyMarker, 'utf8')).trim();
  if (!retainedDependencySource.startsWith('/')) throw new Error('Invalid development dependency cache marker.');
  retainedDependencySource = resolve(retainedDependencySource);
  if (await run('git', ['rev-parse', 'HEAD'], retainedDependencySource, true) !== pin.commit || !await exists(join(retainedDependencySource, 'node_modules/next/package.json'))) throw new Error('The retained development dependency cache does not match the pinned installed source.');
}
if (await exists(receiptPath)) {
  const prior = JSON.parse(await readFile(receiptPath, 'utf8'));
  if (retainedDependencySource && prior.developmentDependencyCache && resolve(prior.developmentDependencyCache) !== retainedDependencySource) throw new Error('Development dependency cache metadata does not match its marker.');
  for (const name of prior.overlayFiles ?? []) {
    const target = resolve(runtime, name);
    if (!target.startsWith(`${runtime}/`)) throw new Error('Invalid previous source receipt.');
    await rm(target, { force: true });
  }
}
// git archive prefetches even excluded blobs from a partial clone. Read only
// the runtime's selected objects, so unrelated promotional videos are never
// downloaded merely to embed a classroom player.
const entries = (await run('git', ['ls-tree', '-rz', '--full-tree', pin.commit], source, true)).split('\0').filter(Boolean).map(line => {
  const [meta, ...path] = line.split('\t'), [mode, type, object] = meta.split(' ');
  return { mode, type, object, path: path.join('\t') };
}).filter(entry => !entry.path.startsWith('assets/') && !/^public\/guide-course\/[^/]+\/audio\//.test(entry.path));
const objects = spawn('git', ['cat-file', '--batch'], { cwd: source, stdio: ['pipe', 'pipe', 'inherit'] });
const objectExit = new Promise((yes, no) => { objects.once('error', no); objects.once('exit', code => code === 0 ? yes() : no(new Error('Could not read pinned upstream objects.'))); });
objects.stdin.end(entries.map(entry => `${entry.object}\n`).join(''));
let buffered = Buffer.alloc(0), entryIndex = 0, objectSize = null;
for await (const chunk of objects.stdout) {
  buffered = Buffer.concat([buffered, chunk]);
  while (entryIndex < entries.length) {
    if (objectSize === null) {
      const end = buffered.indexOf(10);
      if (end < 0) break;
      const [object, type, size] = buffered.subarray(0, end).toString('utf8').split(' ');
      if (object !== entries[entryIndex].object || type !== 'blob' || !/^\d+$/.test(size)) throw new Error('Unexpected upstream Git object.');
      objectSize = Number(size); buffered = buffered.subarray(end + 1);
    }
    if (buffered.length < objectSize + 1) break;
    const entry = entries[entryIndex], output = resolve(runtime, entry.path), bytes = buffered.subarray(0, objectSize);
    if (!output.startsWith(`${runtime}/`)) throw new Error('Invalid upstream source path.');
    await mkdir(dirname(output), { recursive: true });
    await rm(output, { force: true });
    if (entry.mode === '120000') await symlink(bytes.toString('utf8'), output);
    else { await writeFile(output, bytes); await chmod(output, entry.mode === '100755' ? 0o755 : 0o644); }
    buffered = buffered.subarray(objectSize + 1); objectSize = null; entryIndex++;
  }
}
await objectExit;
if (entryIndex !== entries.length || buffered.length) throw new Error('Incomplete upstream source extraction.');
const patches = (await files(join(integration, 'patches'))).filter(path => path.endsWith('.patch'));
// Apply from the enclosing StudyC root with an explicit prefix. Running git
// apply inside an ignored child of a worktree silently skips unprefixed paths.
for (const patch of patches) await run('git', ['apply', '--whitespace=nowarn', `--directory=${relative(root, runtime)}`, join(integration, 'patches', patch)], root);
const overlayFiles = await files(join(integration, 'overlay'));
for (const name of overlayFiles) {
  await mkdir(dirname(join(runtime, name)), { recursive: true });
  await cp(join(integration, 'overlay', name), join(runtime, name));
}

if (dependencySource) {
  const dependencyCommit = await run('git', ['rev-parse', 'HEAD'], dependencySource, true);
  if (dependencyCommit !== pin.commit) throw new Error('The development dependency cache must use the same pinned upstream commit.');
  if (!await exists(join(dependencySource, 'node_modules/next/package.json'))) throw new Error('The dependency cache is not installed.');
  const packages = ['mathml2omml', 'pptxgenjs', ...['dsl', 'geometry', 'generation', 'storage', 'importer', 'renderer', 'editor'].map(name => `@openmaic/${name}`)];
  const workspaceTargets = new Map();
  for (const name of packages) workspaceTargets.set(await realpath(join(dependencySource, 'packages', name)), join(runtime, 'packages', name));
  // Only dependency files are shared. Each workspace package resolves to THIS
  // checkout and its own copied dist; no build writes into the author checkout.
  async function linkModules(from, to) {
    await mkdir(to, { recursive: true });
    for (const entry of await readdir(from, { withFileTypes: true })) {
      if (entry.name === '.cache' || entry.name === '.modules.yaml') continue;
      const input = join(from, entry.name), output = join(to, entry.name);
      await rm(output, { recursive: true, force: true });
      if (entry.name.startsWith('@') && entry.isDirectory()) await linkModules(input, output);
      else {
        const target = await realpath(input);
        await symlink(workspaceTargets.get(target) ?? target, output);
      }
    }
  }
  // Refuse to overwrite an ordinary install with a development cache.
  const nm = join(runtime, 'node_modules');
  if (await exists(nm) && !await exists(join(runtime, '.studyc-dependency-cache'))) throw new Error('A normal dependency install already exists. Omit --reuse-dependencies.');
  await writeFile(join(runtime, '.studyc-dependency-cache'), `${dependencySource}\n`);
  await linkModules(join(dependencySource, 'node_modules'), nm);
  for (const name of packages) {
    const from = join(dependencySource, 'packages', name), to = join(runtime, 'packages', name);
    if (await exists(join(from, 'node_modules'))) await linkModules(join(from, 'node_modules'), join(to, 'node_modules'));
    await cp(join(from, 'dist'), join(to, 'dist'), { recursive: true, force: true });
  }
  for (const asset of ['public/vendor', 'public/code-editor']) if (await exists(join(dependencySource, asset))) await cp(join(dependencySource, asset), join(runtime, asset), { recursive: true, force: true });
  console.log('Linked an installed development dependency cache; author source and configuration remain untouched.');
} else if (install) {
  if (await exists(join(runtime, '.studyc-dependency-cache'))) throw new Error('This runtime uses a development dependency cache. Use that option again or create a fresh runtime directory for a normal install.');
  await run('corepack', ['pnpm', 'install', '--frozen-lockfile'], runtime);
}
const digest = createHash('sha256');
for (const name of patches) digest.update(name).update(await readFile(join(integration, 'patches', name)));
for (const name of overlayFiles) digest.update(name).update(await readFile(join(integration, 'overlay', name)));
await writeFile(receiptPath, `${JSON.stringify({ ...pin, source, overlayFiles, patches, overlaySha256: digest.digest('hex'), developmentDependencyCache: dependencySource ?? retainedDependencySource ?? null }, null, 2)}\n`);
console.log(`Prepared OpenMAIC ${pin.version} (${pin.commit.slice(0, 12)}) at ${runtime}`);
