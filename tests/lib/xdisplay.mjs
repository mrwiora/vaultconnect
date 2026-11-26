// A virtual X display (Xvfb) for browsers with their UI, and xdotool to type into native browser dialogs (the
// security-key PIN prompt is browser UI: neither CDP nor WebDriver BiDi can fill it).
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { sleep } from './common.mjs';

const onPath = (cmd) => spawnSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' }).status === 0;

/** null when Xvfb and xdotool are installed, otherwise the reason. */
export function xdisplayUnavailable() {
  const missing = ['Xvfb', 'xdotool'].filter((c) => !onPath(c));
  return missing.length ? `${missing.join(' and ')} not installed` : null;
}

/**
 * Starts Xvfb on a free display. Returns { display, type(text), key(name), shot(file), stop() }; shot needs ffmpeg
 * (skipped without it).
 */
export async function startXvfb({ width = 1280, height = 800 } = {}) {
  let n = 90;
  while (existsSync(`/tmp/.X${n}-lock`) || existsSync(`/tmp/.X11-unix/X${n}`)) n++;
  const display = `:${n}`;
  const proc = spawn('Xvfb', [display, '-screen', '0', `${width}x${height}x24`, '-nolisten', 'tcp'], { stdio: 'ignore' });
  for (let i = 0; i < 50 && !existsSync(`/tmp/.X11-unix/X${n}`); i++) await sleep(100);
  if (!existsSync(`/tmp/.X11-unix/X${n}`)) { proc.kill(); throw new Error(`Xvfb did not start on ${display}`); }
  const env = { ...process.env, DISPLAY: display };
  const xdotool = (...args) => execFileSync('xdotool', args, { env });
  return {
    display,
    /** Types into the focused window (the browser's dialog has the focus when it opens). */
    type: (text) => xdotool('type', '--delay', '60', text),
    key: (name) => xdotool('key', name),
    shot: (file) => {
      if (!onPath('ffmpeg')) return;
      try { execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'x11grab', '-video_size', `${width}x${height}`, '-i', display, '-frames:v', '1', file]); } catch {}
    },
    stop: async () => {
      proc.kill();
      await new Promise((r) => { if (proc.exitCode != null) r(); else proc.once('exit', r); setTimeout(r, 2000); });
    },
  };
}
