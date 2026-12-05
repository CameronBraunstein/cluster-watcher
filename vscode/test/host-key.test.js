'use strict';

const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');

const vscode = {
  workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
  window: {},
};
const originalLoad = Module._load;
let ServiceController;
try {
  Module._load = function load(request, parent, isMain) {
    if (request === 'vscode') return vscode;
    return originalLoad.call(this, request, parent, isMain);
  };
  ({ ServiceController } = require('../extension'));
} finally {
  Module._load = originalLoad;
}

test('host confirmation shows the full fingerprint and requires the Trust Host action', async () => {
  const prompt = "The authenticity of host 'cluster.example (192.0.2.1)' can't be established.\n"
    + 'ED25519 key fingerprint is SHA256:example.\nAre you sure you want to continue connecting (yes/no/[fingerprint])?';
  const controller = new ServiceController({}, () => {}, {}, { updateServer() {} });
  vscode.window.showInputBox = () => assert.fail('host keys must not use a password box');
  for (const choice of ['Trust Host', undefined, 'Cancel']) {
    vscode.window.showWarningMessage = async (message, options, ...actions) => {
      assert.equal(message, 'Trust this SSH host?');
      assert.equal(options.modal, true);
      assert.ok(options.detail.includes(prompt));
      assert.match(options.detail, /cluster administrator/);
      assert.deepEqual(actions, ['Trust Host']);
      return choice;
    };
    const answer = await controller.requestCredential({ kind: 'host_key', prompt });
    assert.equal(answer, choice === 'Trust Host' ? 'yes' : 'no');
    assert.match(controller.lifecycle.activity, choice === 'Trust Host' ? /Continuing/ : /cancelled/);
  }
});

test('password, OTP, and private key passphrase prompts remain masked', async () => {
  const controller = new ServiceController({}, () => {}, {}, { updateServer() {} });
  vscode.window.showWarningMessage = () => assert.fail('credentials must not use host trust dialogs');
  for (const kind of ['password', 'otp', 'passphrase']) {
    vscode.window.showInputBox = async (options) => {
      assert.equal(options.password, true);
      assert.equal(options.ignoreFocusOut, true);
      return 'secret';
    };
    assert.equal(await controller.requestCredential({ kind, prompt: 'Credential' }), 'secret');
  }
});

test('stopping cancels the visible credential prompt and rejects later prompts', async () => {
  let dismiss;
  let prompts = 0;
  let killed = false;
  const token = { isCancellationRequested: false };
  const controller = new ServiceController({ post: async () => {} }, async () => {}, {}, { updateServer() {} });
  controller.lifecycle.state = 'attached';
  controller.startedSessionName = 'owned-session';
  controller.loginProcess = { stop: () => { killed = true; } };
  controller.credentialCancellation = { cancel: () => { token.isCancellationRequested = true; dismiss(undefined); } };
  vscode.window.showInformationMessage = () => {};
  vscode.window.showInputBox = (_options, suppliedToken) => {
    prompts += 1;
    assert.equal(suppliedToken, token);
    return new Promise((resolve) => { dismiss = resolve; });
  };
  const generation = controller.loginGeneration;
  const pending = controller.requestCredential({ kind: 'password', prompt: 'Password' }, generation, token);
  await controller.stop();
  assert.equal(await pending, undefined);
  assert.equal(await controller.requestCredential({ kind: 'otp', prompt: 'Code' }, generation, token), undefined);
  assert.equal(prompts, 1);
  assert.equal(killed, true);
  assert.equal(controller.lifecycle.state, 'offline');
  assert.equal(controller.lifecycle.activity, undefined);
});

test('a late readiness response cannot reattach after the user stops the service', async () => {
  let ready;
  const controller = new ServiceController({
    post: async () => {},
    isClusterWatcherService: () => new Promise((resolve) => { ready = resolve; }),
  }, async () => {}, {}, { updateServer() {} });
  controller.lifecycle.state = 'attached';
  controller.startedSessionName = 'owned-session';
  vscode.window.showInformationMessage = () => {};
  const waiting = controller.waitUntilReady('owned-session');
  await controller.stop();
  ready(true);
  await waiting;
  assert.equal(controller.lifecycle.state, 'offline');
});
