import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = html.indexOf("AFRAME.registerComponent('stereo-sbs'");
const end = html.indexOf("AFRAME.registerComponent('perf-tune'", start);
assert.ok(start >= 0 && end > start);
const flush = () => new Promise(resolve => setImmediate(resolve));

function setup(screen = {}) {
  const document = new EventTarget();
  const button = Object.assign(new EventTarget(), {style: {}, setAttribute() {}});
  const pending = [];
  const navigator = {wakeLock: {request: () => new Promise(resolve => pending.push(resolve))}};
  Object.assign(document, {
    visibilityState: 'visible', createElement: () => button,
    body: {appendChild() {}}, documentElement: {},
  });
  let component;
  class Stub {}
  const context = {
    document, navigator, screen, window: new EventTarget(),
    THREE: {StereoCamera:Stub, Vector3:Stub, Euler:Stub, Quaternion:Stub, MathUtils:{degToRad:n=>n}},
    AFRAME: {registerComponent: (_, definition) => {component = definition;}},
  };
  vm.runInNewContext(html.slice(start, end), context);
  component.init();
  return {document, component, pending, context,
    click: () => button.dispatchEvent(new Event('click')),
    visibility(state) {
      document.visibilityState = state;
      document.dispatchEvent(new Event('visibilitychange'));
    },
  };
}

test('exit releases a late screen lock and cannot reenter fullscreen', async () => {
  const ui = setup();
  const lock = {released:false, async release(){this.released = true;}};
  ui.click();
  ui.click();
  ui.pending[0](lock);
  await flush();
  assert.equal(ui.component.enabled, false);
  assert.equal(lock.released, true);
});

test('visibility changes cannot acquire overlapping locks', async () => {
  const ui = setup();
  const lock = {released:false, async release(){this.released = true;}};
  ui.click();
  ui.pending[0](lock);
  await flush();
  ui.visibility('hidden');
  ui.visibility('visible');
  ui.visibility('visible');
  await flush();
  assert.equal(lock.released, true);
  assert.equal(ui.pending.length, 2);
  ui.click();
});

test('permission resolving after exit cannot toggle stereo back on', async () => {
  const ui = setup();
  const pending = [];
  ui.context.DeviceOrientationEvent = {
    requestPermission: () => new Promise(resolve => pending.push(resolve)),
  };
  ui.click();
  assert.equal(ui.component.enabled, true);
  ui.click();
  pending[0]('granted');
  await flush();
  assert.equal(ui.component.enabled, false);
});

test('exit undoes delayed fullscreen without closing pre-existing fullscreen', async () => {
  const ui = setup();
  const root = ui.document.documentElement;
  let complete, exits = 0;
  root.requestFullscreen = () => new Promise(resolve => {complete = resolve;});
  ui.document.exitFullscreen = async () => {exits++; ui.document.fullscreenElement = null;};
  ui.click();
  ui.click();
  ui.document.fullscreenElement = root;
  complete();
  await flush();
  assert.equal(exits, 1);
  ui.document.fullscreenElement = root;
  ui.click();
  ui.click();
  assert.equal(exits, 1);
});

test('partial sensor readings cannot replace the last valid pose', () => {
  const {component, context} = setup();
  const send = (alpha, beta, gamma) => context.window.dispatchEvent(
    Object.assign(new Event('deviceorientation'), {alpha, beta, gamma}));
  send(0, 0, 0);
  assert.equal(component.gyro.a, 0);
  const pose = component.gyro;
  send(4, null, 8);
  send(1, 2, undefined);
  send(NaN, 2, 3);
  assert.equal(component.gyro, pose);
});

test('modern orientation changes include a return to zero degrees', () => {
  const orientation = Object.assign(new EventTarget(), {angle: 90});
  const {component, context} = setup({orientation});
  context.window.orientation = 90;
  assert.equal(component.screenOrient, 90);
  orientation.angle = 0;
  orientation.dispatchEvent(new Event('change'));
  assert.equal(component.screenOrient, 0);
});

test('reopening while a stale wake lock releases starts a fresh request', async () => {
  const ui = setup();
  let finish;
  ui.click();
  ui.click();
  ui.pending[0]({release: () => new Promise(resolve => { finish = resolve; })});
  await flush();
  ui.click();
  finish();
  await flush();
  assert.equal(ui.pending.length, 2);
});
