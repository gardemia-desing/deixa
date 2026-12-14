// Only the user may enable automatic detection; no state is persisted.
export class Autopilot {
  constructor({ stopGraceMs = 30000, failureGraceMs = 60000 } = {}) {
    this.stopGraceMs = stopGraceMs;
    this.failureGraceMs = failureGraceMs;
    this.enabled = false;
    this.ownedCapture = false;
    this.absentSince = null;
    this.failureSince = null;
  }

  enable() { this.enabled = true; }

  disable() {
    const action = this.ownedCapture ? 'stop' : null;
    this.enabled = false;
    this.ownedCapture = false;
    this.absentSince = null;
    this.failureSince = null;
    return action;
  }

  step(active, now) {
    if (!this.enabled) return null;
    if (active === null) {
      this.absentSince = null;
      if (this.failureSince === null) this.failureSince = now;
      if (now - this.failureSince >= this.failureGraceMs) return this.disable();
      return null;
    }
    this.failureSince = null;
    if (active) {
      this.absentSince = null;
      if (!this.ownedCapture) { this.ownedCapture = true; return 'start'; }
      return null;
    }
    if (!this.ownedCapture) return null;
    if (this.absentSince === null) { this.absentSince = now; return null; }
    if (now - this.absentSince < this.stopGraceMs) return null;
    this.ownedCapture = false;
    this.absentSince = null;
    return 'stop';
  }
}

const APPS = ['net.whatsapp.', 'com.microsoft.teams', 'us.zoom.',
  'com.google.chrome', 'com.apple.safari', 'com.microsoft.edgemac'];

export function isMeetingInput(bundles) {
  if (!Array.isArray(bundles) || !bundles.every((value) => typeof value === 'string')) return null;
  return bundles.some((value) => APPS.some((prefix) => value.toLowerCase().startsWith(prefix)));
}

export class AutoDriver {
  constructor({ start, stop, capturing }) {
    this.pilot = new Autopilot();
    this.start = start;
    this.stop = stop;
    this.capturing = capturing;
    this.busy = false;
    this.inflight = null;
  }

  enable() { this.pilot.enable(); }

  async disable() {
    const action = this.pilot.disable();
    if (this.inflight) {
      try { await this.inflight; } catch { /* start failure is reported by tick */ }
    }
    if (action === 'stop') await this.stop();
  }

  async tick(active, now) {
    if (this.busy || !this.pilot.enabled) return;
    if (active && this.capturing() && !this.pilot.ownedCapture) return;
    const action = this.pilot.step(active, now);
    if (!action) return;
    this.busy = true;
    try {
      this.inflight = (async () => action === 'start' ? this.start() : this.stop())();
      await this.inflight;
    } catch (error) {
      this.pilot.disable();
      throw error;
    } finally {
      this.busy = false;
      this.inflight = null;
    }
  }
}
