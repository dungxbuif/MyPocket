import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(appRoot, '..');
const ci = await readFile(path.join(repoRoot, '.gitlab-ci.yml'), 'utf8');
const pkg = JSON.parse(await readFile(path.join(appRoot, 'package.json'), 'utf8'));

const jobs = parseJobs(ci);
const scriptCache = new Map();
const SELF = 'scripts/ci-chrome-placement.test.mjs';

function parseJobs(source) {
  const found = new Map();
  let current;
  for (const raw of source.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim() || line.trimStart().startsWith('#')) {
      current?.lines.push(line);
      continue;
    }
    const topLevel = /^([A-Za-z0-9_.:-]+):/.exec(line);
    if (topLevel) {
      current = { name: topLevel[1], lines: [line] };
      found.set(topLevel[1], current);
      continue;
    }
    current?.lines.push(line);
  }
  for (const job of found.values()) job.script = listValue(job.lines, 'script');
  return found;
}

function indentOf(line) {
  return line.length - line.trimStart().length;
}

function listValue(lines, key) {
  const header = lines.findIndex(line => new RegExp(`^\\s{2}${key}:\\s*$`).test(line));
  if (header === -1) return [];
  const items = [];
  const itemIndent = indentOf(lines[header]) + 2;
  for (let i = header + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    const indent = indentOf(line);
    if (indent <= itemIndent - 2) break;
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (!item) continue;
    let text = item[1];
    if (/^[>|][+-]?$/.test(text)) {
      const joiner = text.startsWith('>') ? ' ' : '\n';
      const parts = [];
      for (i += 1; i < lines.length && (indentOf(lines[i]) > indent || !lines[i].trim()); i += 1) {
        if (lines[i].trim()) parts.push(lines[i].trim());
      }
      i -= 1;
      text = parts.join(joiner);
    }
    items.push(text);
  }
  return items;
}

function variablesOf(job) {
  const header = job.lines.findIndex(line => /^\s{2}variables:\s*$/.test(line));
  const vars = {};
  if (header === -1) return vars;
  for (let i = header + 1; i < job.lines.length; i += 1) {
    const line = job.lines[i];
    if (!line.trim()) continue;
    if (indentOf(line) <= 2) break;
    const entry = /^\s*([A-Za-z0-9_]+):\s*(.+)$/.exec(line);
    if (entry) vars[entry[1]] = entry[2].trim();
  }
  return vars;
}

function needsOf(job) {
  return listValue(job.lines, 'needs').map(item => item.replace(/^job:\s*/, '').split(/\s+/)[0]);
}

function splitCommands(text) {
  return text.split(/&&|\|\||;/).map(part => part.trim()).filter(Boolean);
}

function referencedScripts(commands, seen = new Set()) {
  const files = new Set();
  for (const command of commands) {
    for (const part of splitCommands(command)) {
      const npmRun = /^npm run ([A-Za-z0-9:._-]+)/.exec(part);
      if (npmRun) {
        const script = pkg.scripts?.[npmRun[1]];
        if (script && !seen.has(npmRun[1])) {
          seen.add(npmRun[1]);
          for (const nested of referencedScripts([script], seen)) files.add(nested);
        }
        continue;
      }
      const node = /(?:^|\s)node(?:\s+--test(?:\s+--test-concurrency=1)?)?(?:\s+)([^|&;\s]+)/.exec(part);
      if (!node) continue;
      for (const match of node[1].matchAll(/scripts\/[A-Za-z0-9._-]+/g)) files.add(match[0]);
      for (const match of part.matchAll(/scripts\/[A-Za-z0-9._-]+/g)) files.add(match[0]);
    }
  }
  return files;
}

async function requiresChrome(scriptFile) {
  if (!scriptCache.has(scriptFile)) {
    const source = await readFile(path.join(appRoot, scriptFile), 'utf8').catch(() => '');
    scriptCache.set(scriptFile, /CHROME_BIN|Google Chrome\.app/.test(source));
  }
  return scriptCache.get(scriptFile);
}

async function chromeScripts(job) {
  const files = [];
  for (const file of referencedScripts(job.script)) {
    if (file === SELF) continue;
    if (await requiresChrome(file)) files.push(file);
  }
  return files;
}

function installsChromium(job) {
  return job.script.some(command => /apt-get install[^\n]*\bchromium\b/.test(command));
}

test('local test runner keeps non-browser PWA, AI and browser release gates', async () => {
  const localRunner = await readFile(path.join(repoRoot, 'scripts/test-local.sh'), 'utf8');
  for (const gate of [
    'npm run check:design',
    'npm run test:design',
    'npm run build',
    'npm audit --audit-level=high',
    'scripts/pwa-release-gate.test.mjs',
    'scripts/ai-entry.test.mjs',
    'scripts/ai-entry-browser.test.mjs',
    'scripts/portfolio-owner-switch.test.mjs',
    'scripts/wallet-management-owner-switch-ui.test.mjs',
  ]) {
    assert.ok(localRunner.includes(gate), `scripts/test-local.sh must keep ${gate}`);
  }
});

test('browser-dependent scripts only run in CI jobs that provide Chromium', async () => {
  const missing = [];
  for (const job of jobs.values()) {
    if (!job.script.length) continue;
    const browsers = await chromeScripts(job);
    if (!browsers.length) continue;
    const chromeBin = variablesOf(job).CHROME_BIN;
    if (!chromeBin || !installsChromium(job)) {
      missing.push(`${job.name} runs ${browsers.join(', ')} without installing Chromium/CHROME_BIN`);
    }
  }
  assert.deepEqual(missing, [], `Chrome-dependent tests must run in a Chromium-enabled job:\n${missing.join('\n')}`);
});

test('AI entry browser launcher sandboxes Chromium only for root Linux', async () => {
  const raw = await readFile(path.join(appRoot, 'scripts/ai-entry-browser.test.mjs'), 'utf8');
  const source = raw.replace(/^\s*\/\/.*$/gm, ''); // ignore prose that names the flags
  const sandboxFlag = source.indexOf('--no-sandbox');
  const shmFlag = source.indexOf('--disable-dev-shm-usage');
  const guard = source.indexOf('process.getuid');
  const remoteDebug = source.indexOf('--remote-debugging-port');
  assert.ok(sandboxFlag !== -1, 'AI entry browser launcher must pass --no-sandbox for root Linux');
  assert.ok(shmFlag !== -1, 'AI entry browser launcher must pass --disable-dev-shm-usage for root Linux');
  assert.match(source, /process\.platform\s*===\s*['"]linux['"]/, 'sandbox flags must be gated on Linux');
  assert.ok(guard !== -1, 'sandbox flags must be gated on process.getuid');
  assert.match(source, /process\.getuid\s*\(\)\s*===\s*0/, 'sandbox flags must be gated on running as root');
  assert.ok(guard < sandboxFlag && sandboxFlag < remoteDebug, 'sandbox flags carry the root-Linux guard, not the base launch args');
  assert.ok(shmFlag < remoteDebug, 'dev-shm flag is part of the guarded launch args');
  const base = source.slice(source.indexOf('const chromeArgs'), guard);
  assert.ok(!base.includes('--no-sandbox') && !base.includes('--disable-dev-shm-usage'), 'macOS base launch args must keep the standard sandbox');
  assert.ok(raw.includes('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'), 'macOS default Chrome path must remain');
});

test('CI skips test jobs and gates build + promote directly on release:main', () => {
  for (const skipped of ['test:backend', 'test:promotion', 'test:web', 'test:web:browser']) {
    assert.ok(!jobs.has(skipped), `${skipped} should not run in CI when local pre-push testing is used`);
  }
  for (const buildJobName of ['build:image', 'build:web:image']) {
    const job = jobs.get(buildJobName);
    assert.ok(job, `${buildJobName} job must exist`);
    assert.ok(needsOf(job).includes('release:main'), `${buildJobName} must need release:main`);
  }
  const promote = jobs.get('promote:homelab-ops');
  assert.ok(promote, 'promote:homelab-ops job must exist');
  const promoteNeeds = needsOf(promote);
  assert.ok(promoteNeeds.includes('build:image'), 'promote:homelab-ops must need build:image');
  assert.ok(promoteNeeds.includes('build:web:image'), 'promote:homelab-ops must need build:web:image');
});
