// Browser checks never install a browser. Use the system Chrome or opt in
// to a locally installed Playwright WebKit build.
import { chromium, webkit } from 'playwright-core';

const choice = process.env.RADAR_BROWSER || 'chromium';
if (!['chromium', 'webkit'].includes(choice)) throw new Error('RADAR_BROWSER must be chromium or webkit.');

export const engine = choice === 'webkit' ? webkit : chromium;

export function launchBrowser() {
  const executablePath = engine === webkit ? process.env.WEBKIT_PATH : process.env.CHROME_PATH;
  const options = executablePath ? { executablePath } : engine === chromium ? { channel: 'chrome' } : {};
  return engine.launch({ ...options, headless: true, timeout: 120000 });
}
