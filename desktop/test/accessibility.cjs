'use strict';

const assert = require('node:assert/strict');

/** Use real Tab events in the shared frame, including collapsed-cluster behavior. */
async function assertClusterKeyboardNavigation(contents) {
  const evaluate = (source) => contents.executeJavaScript(`(() => {
    const doc = document.getElementById('status-frame').contentDocument;
    ${source}
  })()`);
  const key = async (keyCode, modifiers = []) => {
    contents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    contents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await new Promise(resolve => setTimeout(resolve, 150));
  };
  // Let initial iframe height/width notifications settle before focusing a
  // tooltip target: those resize events intentionally dismiss open tooltips.
  await new Promise(resolve => setTimeout(resolve, 500));
  contents.focus();
  await evaluate("doc.querySelector('.cluster-group').open = true; doc.querySelector('.cluster-job-running').focus();");
  await key('Tab');
  const warning = await evaluate(`const target = doc.activeElement;
    const tooltip = doc.getElementById('cluster-watcher-tooltip');
    return { focused: target.matches('.cluster-warning'),
      tooltip: tooltip.textContent, visible: doc.defaultView.getComputedStyle(tooltip).display,
      outline: doc.defaultView.getComputedStyle(target).outlineStyle };`);
  assert.equal(warning.focused, true, 'Tab must reach a warning in the cluster summary');
  assert.match(warning.tooltip, /Cluster refresh timed out/);
  assert.equal(warning.visible, 'block');
  assert.equal(warning.outline, 'solid');
  await key('Escape');
  assert.equal(await evaluate("return doc.defaultView.getComputedStyle(doc.getElementById('cluster-watcher-tooltip')).display;"), 'none');
  await key('Tab');
  assert.equal(await evaluate("return doc.activeElement.matches('.storage-scan');"), true);
  await key('Tab');
  assert.equal(await evaluate("return doc.activeElement.matches('.storage-text');"), true);
  assert.match(await evaluate("return doc.getElementById('cluster-watcher-tooltip').textContent;"), /Available: 58\.8 TB/);
  await key('Tab');
  assert.equal(await evaluate("return doc.activeElement.matches('.partition-card');"), true,
    'Tab must reach the partition article without clicking it');
  assert.equal(await evaluate("return doc.defaultView.getComputedStyle(doc.activeElement).outlineStyle;"), 'solid');
  await key('Tab', ['shift']);
  assert.equal(await evaluate("return doc.activeElement.matches('.storage-text');"), true);
  await key('Tab', ['shift']);
  assert.equal(await evaluate("return doc.activeElement.matches('.storage-scan');"), true);
  await key('Tab', ['shift']);
  assert.equal(await evaluate("return doc.activeElement.matches('.cluster-warning');"), true);
  await evaluate("doc.querySelector('.cluster-group').open = false;");
  await key('Tab');
  assert.equal(await evaluate("return doc.activeElement.matches('.storage-scan');"), true);
  await key('Tab');
  assert.equal(await evaluate("return doc.activeElement.matches('.storage-text');"), true,
    'Collapsed clusters must keep their storage rows accessible');
  await key('Tab');
  assert.equal(await evaluate("return Boolean(doc.activeElement.closest('.partition-card'));"), false,
    'Collapsed partitions must stay out of the Tab order');
  await evaluate("doc.querySelector('.cluster-group').open = true;");
}

module.exports = { assertClusterKeyboardNavigation };
