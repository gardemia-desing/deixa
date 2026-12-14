import test from 'node:test';
import assert from 'node:assert/strict';
import { Autopilot, AutoDriver, isMeetingInput } from '../src/autopilot.js';

test('abre desligado e não captura sem ativação explícita', () => {
  const pilot = new Autopilot();
  assert.equal(pilot.step(true, 0), null);
  assert.equal(pilot.enabled, false);
});

test('detecta início e aguarda perda persistente antes de parar', () => {
  const pilot = new Autopilot({ stopGraceMs: 30000 });
  pilot.enable();
  assert.equal(pilot.step(true, 0), 'start');
  assert.equal(pilot.step(true, 2), null);
  assert.equal(pilot.step(false, 10), null);
  assert.equal(pilot.step(false, 30010), 'stop');
});

test('falha do detector encerra captura e não religa sem nova escolha', () => {
  const pilot = new Autopilot({ failureGraceMs: 60000 });
  pilot.enable();
  pilot.step(true, 0);
  assert.equal(pilot.step(null, 1), null);
  assert.equal(pilot.step(null, 60001), 'stop');
  assert.equal(pilot.enabled, false);
  assert.equal(pilot.step(true, 60002), null);
});

test('desligar o piloto para apenas a captura iniciada pelo piloto', () => {
  const pilot = new Autopilot();
  pilot.enable();
  assert.equal(pilot.disable(), null);
  pilot.enable();
  pilot.step(true, 0);
  assert.equal(pilot.disable(), 'stop');
  assert.equal(pilot.enabled, false);
});

test('o sinal de uma call aceita WhatsApp, Teams, Zoom e navegador', () => {
  assert.equal(isMeetingInput(['net.whatsapp.WhatsApp']), true);
  assert.equal(isMeetingInput(['com.google.Chrome']), true);
  assert.equal(isMeetingInput(['com.apple.finder']), false);
  assert.equal(isMeetingInput(null), null);
});

test('piloto não assume uma captura iniciada manualmente', async () => {
  let starts = 0;
  const driver = new AutoDriver({ start: async () => { starts += 1; }, stop: () => {}, capturing: () => true });
  driver.enable();
  await driver.tick(true, 0);
  assert.equal(starts, 0);
  assert.equal(driver.pilot.ownedCapture, false);
});

test('falha ao iniciar desativa piloto e não retenta repetidamente', async () => {
  let starts = 0;
  const driver = new AutoDriver({ start: async () => { starts += 1; throw Error('permissão'); }, stop: () => {}, capturing: () => false });
  driver.enable();
  await assert.rejects(driver.tick(true, 0));
  await driver.tick(true, 1);
  assert.equal(starts, 1);
  assert.equal(driver.pilot.enabled, false);
});

test('desligar durante inicialização aguarda e encerra a captura', async () => {
  let resume;
  let stops = 0;
  const driver = new AutoDriver({
    start: () => new Promise((resolve) => { resume = resolve; }),
    stop: async () => { stops += 1; }, capturing: () => false,
  });
  driver.enable();
  const starting = driver.tick(true, 0);
  const stopping = driver.disable();
  assert.equal(stops, 0);
  resume();
  await Promise.all([starting, stopping]);
  assert.equal(stops, 1);
  assert.equal(driver.pilot.enabled, false);
});
