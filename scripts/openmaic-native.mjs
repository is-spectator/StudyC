#!/usr/bin/env node
/** Run the real OpenMAIC classroom on a separate loopback origin and isolated DB. */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { parseEnv } from 'node:util';
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { open, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const runtime = join(root, '.local/openmaic-native');
const args = process.argv.slice(2), options = {};
for (let i = 0; i < args.length; i += 2) {
  if (!['--env-file', '--config', '--bailian-secrets', '--database-name', '--port'].includes(args[i]) || !args[i + 1]) throw new Error('Usage: node scripts/openmaic-native.mjs --env-file /private/.env.local --config /private/openmaic.yml [--bailian-secrets /private/bailian.json] [--database-name studyc_openmaic_native] [--port 3312]');
  options[args[i].slice(2)] = args[i + 1];
}
async function privateText(path, strict = false) {
  if (!path?.startsWith('/')) throw new Error('Configuration paths must be absolute.');
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > 128 * 1024 || strict && (info.mode & 0o077)) throw new Error('Invalid private configuration file.');
    return await handle.readFile('utf8');
  } finally { await handle.close(); }
}
const env = { ...process.env, ...parseEnv(await privateText(options['env-file'])) };
if (!options.config?.startsWith('/') || !(await stat(options.config)).isFile()) throw new Error('An existing private OpenMAIC YAML config is required.');
const authSource = await readFile(join(runtime, 'lib/server/identity/host/studyc.ts'), 'utf8').catch(() => '');
const instrumentation = await readFile(join(runtime, 'instrumentation.ts'), 'utf8');
const nativeManifest = JSON.parse(await readFile(join(runtime, 'integrations/studyc/manifest.json'), 'utf8').catch(() => '{}'));
if (!authSource || !instrumentation.includes('configureStudyCOwnerAuthentication') || nativeManifest.schemaVersion !== 1 || nativeManifest.auth !== 'studyc-cookie-session') throw new Error('StudyC owner authentication is not installed. Run setup-openmaic-native after preparing the fork overlay.');
const receipt = JSON.parse(await readFile(join(runtime, '.studyc-source.json'), 'utf8'));
const pin = JSON.parse(await readFile(join(root, 'integrations/openmaic/upstream.json'), 'utf8'));
if (receipt.commit !== pin.commit) throw new Error('The runtime source does not match the pinned OpenMAIC version.');
// Turbopack must see both the source and explicitly reused dependency cache.
// This only broadens its compile-time resolution root; no HTTP file-serving
// allowlist changes. A normal independent install stays inside the runtime.
let compilationRoot = runtime;
const dependencyMarker = await readFile(join(runtime, '.studyc-dependency-cache'), 'utf8').then(value => value.trim()).catch(error => {
  if (error.code === 'ENOENT') return null;
  throw error;
});
if (dependencyMarker && !dependencyMarker.startsWith('/')) throw new Error('Invalid development dependency cache marker.');
if (receipt.developmentDependencyCache && dependencyMarker !== resolve(receipt.developmentDependencyCache)) throw new Error('Development dependency cache metadata does not match its marker. Run source setup again.');
// Recover a cache marker left by older source-only refreshes whose receipt
// accidentally lost this field; never silently choose a narrower source root.
const dependencyCache = dependencyMarker ?? receipt.developmentDependencyCache;
if (dependencyCache) {
  const cache = resolve(dependencyCache);
  if (!(await stat(join(cache, 'node_modules/next/package.json'))).isFile()) throw new Error('The development dependency cache is unavailable.');
  while (relative(compilationRoot, cache).startsWith('..')) {
    const parent = dirname(compilationRoot);
    if (parent === compilationRoot) throw new Error('The dependency cache has no suitable common source root.');
    compilationRoot = parent;
  }
  if (compilationRoot === '/') throw new Error('Use a dependency cache within the same project workspace.');
}
env.STUDYC_NATIVE_SOURCE_ROOT = compilationRoot;
const port = Number(options.port ?? 3312);
if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 3310) throw new Error('Choose a valid separate native runtime port (not the author trial port 3310).');
for (const name of ['OWNER_SINGLE_USER', 'OWNER_SINGLE_USER_ID', 'PERSISTENCE_SHARED_OWNER_ID', 'ACCESS_CODE']) delete env[name];
Object.assign(env, {
  NODE_ENV: 'development', NEXT_TELEMETRY_DISABLED: '1', COREPACK_ENABLE_AUTO_PIN: '0',
  OPENMAIC_CONFIG: resolve(options.config), OWNER_ANONYMOUS_PREMINT: 'false', OWNER_CLAIM_TRIGGER: 'explicit',
  OPENMAIC_AGENT_RUNTIME_ENABLED: 'false', NEXT_PUBLIC_WORKBENCH_ENABLED: 'false', NEXT_PUBLIC_PRO_WORKBENCH_ENABLED: 'false', NEXT_PUBLIC_MAIC_EDITOR_ENABLED: 'false',
  NEXT_PUBLIC_OPENMAIC_CLASSROOM_THEME: 'studyc',
  STUDYC_API_ORIGIN: process.env.STUDYC_API_ORIGIN ?? 'http://127.0.0.1:18803',
  STUDYC_WEB_ORIGIN: process.env.STUDYC_WEB_ORIGIN ?? 'http://127.0.0.1:5203',
  STUDYC_NATIVE_ORIGIN: `http://127.0.0.1:${port}`,
});
for (const name of ['STUDYC_API_ORIGIN', 'STUDYC_WEB_ORIGIN']) {
  const origin = new URL(env[name]);
  if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || origin.pathname !== '/' || origin.search || origin.hash || origin.username || origin.password) throw new Error(`${name} must be a loopback HTTP origin for this local launcher.`);
  env[name] = origin.origin;
}
env.ALLOWED_FRAME_ANCESTORS = env.STUDYC_WEB_ORIGIN;
// A local proxy can serve the native page from the validated StudyC web origin.
// The actual Next listener always stays on the separate loopback port.
if (process.env.STUDYC_NATIVE_ORIGIN === env.STUDYC_WEB_ORIGIN) {
  env.STUDYC_NATIVE_ORIGIN = env.STUDYC_WEB_ORIGIN;
}
if (options['bailian-secrets']) {
  const secrets = JSON.parse(await privateText(options['bailian-secrets'], true));
  if (typeof secrets.DASHSCOPE_API_KEY !== 'string' || !secrets.DASHSCOPE_API_KEY.trim()) throw new Error('The private Bailian configuration is missing DASHSCOPE_API_KEY.');
  env.DASHSCOPE_API_KEY = secrets.DASHSCOPE_API_KEY;
}
const secretDir = join(root, '.local/openmaic-native-private');
await mkdir(secretDir, { recursive: true, mode: 0o700 });
const secretPath = join(secretDir, 'instance-secret');
try { await writeFile(secretPath, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 }); }
catch (error) { if (error.code !== 'EEXIST') throw error; }
env.OPENMAIC_SECRET_KEY = (await privateText(secretPath, true)).trim();

const databaseName = options['database-name'] ?? 'studyc_openmaic_native';
if (!/^[a-z][a-z0-9_]{0,62}$/.test(databaseName)) throw new Error('Invalid isolated database name.');
let databaseUrl;
try { databaseUrl = new URL(env.DATABASE_URL); } catch { throw new Error('The private environment must configure DATABASE_URL.'); }
if (!['postgres:', 'postgresql:'].includes(databaseUrl.protocol) || !['127.0.0.1', 'localhost'].includes(databaseUrl.hostname)) throw new Error('This local launcher requires a loopback PostgreSQL server.');
if (decodeURIComponent(databaseUrl.pathname.slice(1)) === databaseName) throw new Error('The source environment must name the existing author database; choose a separate native database name.');
const require = createRequire(join(runtime, 'package.json'));
const { Client } = require('pg');
const admin = new Client({ connectionString: databaseUrl.href, connectionTimeoutMillis: 5000 });
try {
  await admin.connect();
  const found = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [databaseName]);
  if (!found.rowCount) {
    try { await admin.query(`CREATE DATABASE "${databaseName}"`); }
    catch (error) { if (error.code !== '42P04') throw error; }
  }
} catch (error) { throw new Error(`Could not initialize the isolated native database (${error.code ?? 'connection failure'}).`); }
finally { await admin.end(); }
databaseUrl.pathname = `/${databaseName}`;
env.DATABASE_URL = databaseUrl.href;
// Metadata is intentionally credential-free; Next receives secrets only in its environment.
await writeFile(join(secretDir, 'runtime.json'), `${JSON.stringify({ sourceCommit: receipt.commit, database: databaseName, port, apiOrigin: env.STUDYC_API_ORIGIN, webOrigin: env.STUDYC_WEB_ORIGIN }, null, 2)}\n`, { mode: 0o600 });
console.log(`Starting native OpenMAIC classroom on 127.0.0.1:${port} (browser origin: ${env.STUDYC_NATIVE_ORIGIN}, isolated database: ${databaseName}).`);
const child = spawn(process.execPath, [join(runtime, 'node_modules/next/dist/bin/next'), 'dev', '--hostname', '127.0.0.1', '--port', String(port)], { cwd: runtime, env, stdio: 'inherit' });
let stopping = false;
function stop() { if (stopping) return; stopping = true; child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 12000).unref(); }
process.on('SIGINT', stop); process.on('SIGTERM', stop);
child.on('error', () => process.exitCode = 1);
child.on('exit', (code, signal) => process.exit(code ?? (stopping || signal === 'SIGTERM' ? 0 : 1)));
