'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createBackendManifest } = require('../scripts/create-backend-manifest');
const { backendManifestProblems } = require('../scripts/check-publish');

test('release manifest generator binds every target to exact bytes and version', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cluster-watcher-release-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const bytes = Buffer.from('native artifact');
  await fs.writeFile(path.join(directory, 'cluster-watcher-linux-x86_64'), bytes);
  const manifest = await createBackendManifest({
    schema_version: 1,
    targets: [{ system: 'linux', architecture: 'x86_64', artifact: 'cluster-watcher-linux-x86_64' }],
  }, directory, '1.2.3', 'owner/repository');
  assert.equal(manifest.version, '1.2.3');
  assert.equal(manifest.base_url, 'https://github.com/owner/repository/releases/download/v1.2.3/');
  assert.equal(manifest.targets[0].size, bytes.length);
  assert.equal(manifest.targets[0].sha256, crypto.createHash('sha256').update(bytes).digest('hex'));
});

test('publish check rejects missing, stale, or incomplete backend metadata', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cluster-watcher-publish-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const missing = path.join(directory, 'missing.json');
  assert.match(backendManifestProblems({ version: '0.1.2' }, missing)[0], /generate/);
  const stale = path.join(directory, 'backend.json');
  await fs.writeFile(stale, JSON.stringify({ schema_version: 1, version: '0.1.1', targets: [] }));
  const problems = backendManifestProblems({ version: '0.1.2' }, stale);
  assert.ok(problems.some((problem) => /version/.test(problem)));
  assert.ok(problems.some((problem) => /six/.test(problem)));
});

test('release workflow publishes the CI-built VSIX with short-lived credentials', async () => {
  const workflowPath = path.join(__dirname, '..', '..', '.github', 'workflows', 'release.yml');
  const workflow = await fs.readFile(workflowPath, 'utf8');
  const marketplaceJob = workflow.match(/\n  marketplace:\n([\s\S]+)$/)?.[1];

  assert.ok(marketplaceJob, 'release workflow must define a Marketplace job');
  assert.match(marketplaceJob, /needs: \[release, vsix\]/);
  assert.match(marketplaceJob, /environment: release/);
  assert.match(marketplaceJob, /id-token: write/);
  assert.match(marketplaceJob, /uses: azure\/login@v3/);
  assert.match(marketplaceJob, /name: vsix/);
  assert.match(marketplaceJob, /--azure-credential/);
  assert.match(marketplaceJob, /--packagePath "marketplace-assets\/cluster-watcher-\$\{GITHUB_REF_NAME#v\}\.vsix"/);
  assert.match(marketplaceJob, /--skip-duplicate/);
});

test('Marketplace identity can be verified before publishing a release', async () => {
  const workflowPath = path.join(__dirname, '..', '..', '.github', 'workflows', 'marketplace-identity.yml');
  const workflow = await fs.readFile(workflowPath, 'utf8');

  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /environment: release/);
  assert.match(workflow, /id-token: write/);
  assert.match(workflow, /uses: azure\/login@v3/);
  assert.match(workflow, /app\.vssps\.visualstudio\.com\/_apis\/profile\/profiles\/me/);
  for (const name of ['AZURE_CLIENT_ID', 'AZURE_TENANT_ID']) {
    assert.match(workflow, new RegExp(`secrets\\.${name}`));
  }
});


test('Marketplace preflight accepts tenant credentials without a subscription', async () => {
  const { spawnSync } = require('node:child_process');
  for (const name of ['release.yml', 'marketplace-identity.yml']) {
    const workflow = await fs.readFile(path.join(__dirname, '..', '..', '.github', 'workflows', name), 'utf8');
    const check = workflow.match(/- name: Check (?:Marketplace )?identity configuration\n([\s\S]*?)(?=      - name:)/)?.[1];
    assert.ok(check, name);
    const script = check.split('run: |\n')[1];
    const env = { PATH: process.env.PATH, AZURE_CLIENT_ID: 'test-client', AZURE_TENANT_ID: 'test-tenant' };
    const valid = spawnSync('bash', ['-e', '-c', script], { env, encoding: 'utf8', timeout: 5000 });
    assert.equal(valid.status, 0, valid.stderr);
    const invalid = spawnSync('bash', ['-e', '-c', script], {
      env: { PATH: process.env.PATH, AZURE_CLIENT_ID: 'test-client' }, encoding: 'utf8', timeout: 5000,
    });
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stdout, /AZURE_TENANT_ID/);
    assert.match(workflow, /allow-no-subscriptions: true/);
    assert.doesNotMatch(workflow, /subscription-id:|AZURE_SUBSCRIPTION_ID/);
  }
});
