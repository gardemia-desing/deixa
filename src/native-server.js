import { homedir } from 'node:os';
import { nativeEnvironment } from './native-config.js';

Object.assign(process.env, nativeEnvironment(homedir(), process.env.MEETLY_BUNDLE_RESOURCES || ''));
const launcherPid = Number(process.env.MEETLY_PARENT_PID || 0);
if (Number.isSafeInteger(launcherPid) && launcherPid > 1) {
  setInterval(() => {
    if (process.ppid !== launcherPid) process.kill(process.pid, 'SIGTERM');
  }, 500).unref();
}
await import('./server.js');
