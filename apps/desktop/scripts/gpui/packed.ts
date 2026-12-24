/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, copyFile, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { launch, type Locator } from '@kgx/react/automation';
import { sidebarWidths } from '@haus/ui/components';
import { demoLamp } from '../../src/gpui/preview.js';
import { requireGpuiBun } from '../../src/gpui/bun.js';

requireGpuiBun();
const [input, screenshot] = process.argv.slice(2);
assert(input, 'Supply a compiled Haus GPUIX executable and optionally a screenshot path.');

async function waitUntil(check: () => Promise<boolean>, message: string, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    assert(Date.now() < deadline, message);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const directory = await mkdtemp(join(tmpdir(), 'haus-gpui-packed-'));
const binary = join(directory, process.platform === 'win32' ? 'Haus.exe' : 'Haus');
const env: NodeJS.ProcessEnv = {
  ...process.env,
  HAUS_GPUI_DEMO: '1',
  GPUIX_BACKGROUND: '1',
  KAZUMIGX_TERMINAL: '0',
  NAPI_RS_NATIVE_LIBRARY_PATH: '',
  NODE_PATH: '',
  NODE_OPTIONS: '',
};

try {
  await copyFile(resolve(input), binary);
  await chmod(binary, 0o755);
  const { stdout } = await promisify(execFile)(binary, ['--check-native'], {
    cwd: directory,
    env,
    timeout: 10_000,
  });
  assert.equal(stdout.trim(), `Haus GPUIX native ${process.platform}/${process.arch}`);
  console.log(
    `Standalone executable loaded its native addon on ${process.platform}/${process.arch}.`,
  );

  if (screenshot) {
    const app = await launch({ command: binary, cwd: directory, env });
    /** A layer that still opens is drawn beside where it says that it is, and a press misses it. */
    const rest = async () => {
      const picture = async (name: string) => {
        await app.screenshot({ path: join(directory, name) });
        return readFile(join(directory, name));
      };
      let before = await picture('rest.png');
      await waitUntil(async () => {
        const now = await picture('rest.png');
        const same = now.equals(before);
        before = now;
        return same;
      }, 'The window did not come to rest.');
    };
    const press = async (target: Locator) => {
      await rest();
      await target.click();
    };
    let checking = 'the Home overview';
    try {
      await app.getByText('Welcome home.').waitFor({ timeoutMs: 10_000 });
      const output = resolve(screenshot);
      await app.screenshot({ path: output });
      assert((await stat(output)).size > 0, 'The standalone window did not produce a screenshot.');
      checking = 'the camera preview tile (open)';
      await press(app.getByTestId('preview-camera.front_door'));
      const picker = app.getByTestId('camera-modal-tabs');
      const camera = app.getByTestId('dialog-panel');
      checking = 'the camera modal tabs';
      await picker.waitFor({ timeoutMs: 5000 });
      await camera.getByTestId('camera-back-live').waitFor({ timeoutMs: 5000 });
      checking = 'the camera events tab';
      await press(picker.getByTestId('camera-view-events'));
      await camera.getByText('Choose a recorded moment').waitFor({ timeoutMs: 5000 });
      checking = 'the shared camera calendar';
      const calendarToggle = camera.getByTestId('camera-calendar-toggle');
      const todayLabel = (await calendarToggle.textContent()).trim();
      await press(camera.getByTestId('camera-day-prev'));
      const prevLabel = (await calendarToggle.textContent()).trim();
      assert.notEqual(prevLabel, todayLabel);
      await press(camera.getByTestId('camera-day-next'));
      assert.equal((await calendarToggle.textContent()).trim(), todayLabel);
      await press(calendarToggle);
      const popover = camera.getByTestId('camera-calendar-popover');
      await popover.getByText('Days with recordings').waitFor({ timeoutMs: 5000 });
      await rest();
      const now = new Date();
      let pickDay: string;
      let expectedDay: Date;
      if (now.getDate() > 1) {
        pickDay = String(now.getDate() - 1);
        expectedDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
      } else {
        await press(popover.getByText('‹'));
        pickDay = '15';
        expectedDay = new Date(now.getFullYear(), now.getMonth() - 1, 15);
      }
      // Substring matching can also find the year (for example day 26 in 2026).
      const dates = (await popover.getByText(pickDay).all()).filter(
        (node) => node.text === pickDay,
      );
      assert.equal(dates.length, 1, 'The calendar date must identify one day cell.');
      const { bounds } = await app.call('getBounds', { elementId: dates[0].id });
      assert(bounds && bounds.width > 0 && bounds.height > 0, 'The day cell is not visible.');
      await app.mouse.click({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 });
      const expectedDateLabel = expectedDay.toLocaleDateString([], {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      });
      await waitUntil(
        async () => (await calendarToggle.textContent()).includes(expectedDateLabel),
        `Calendar label did not update to ${expectedDateLabel}.`,
      );
      await waitUntil(
        async () => (await camera.getByTestId('camera-calendar-popover').count()) === 0,
        'The calendar popover remained open.',
        2000,
      );
      checking = 'the camera live tab';
      await press(picker.getByTestId('camera-view-live'));
      await camera.getByTestId('camera-back-live').waitFor({ timeoutMs: 5000 });
      checking = 'the camera toolbar';
      for (const id of ['camera-fill-toggle', 'camera-mute-toggle', 'camera-fullscreen-toggle']) {
        const bounds = await camera.getByTestId(id).bounds();
        assert(bounds.width > 0 && bounds.height > 0, `Missing toolbar bounds for ${id}`);
      }
      await press(camera.getByTestId('camera-fill-toggle'));
      await press(camera.getByTestId('camera-fill-toggle'));
      checking = 'the shared camera settings';
      await press(camera.getByTestId('camera-settings-toggle'));
      await camera.getByText('Viewing & recording').waitFor({ timeoutMs: 5000 });
      await press(camera.getByTestId('camera-settings-toggle'));
      await press(app.getByTestId('dialog-close'));
      await waitUntil(
        async () => (await app.getByTestId('dialog-panel').count()) === 0,
        'The camera dialog remained open after clicking close.',
        2000,
      );
      await app.getByText('Welcome home.').waitFor({ timeoutMs: 5000 });
      checking = 'the Home scene';
      const away = app.getByTestId('scene-scene.away');
      await away.getByText('Away').waitFor({ timeoutMs: 5000 });
      await press(away);
      checking = 'the demo lamp after applying Away';
      await press(app.getByTestId('sidebar-category:lights'));
      const lamp = app.getByTestId(`device-${demoLamp}`);
      await lamp.getByText('Corner lamp').waitFor({ timeoutMs: 5000 });
      await lamp.getByText('Off').waitFor({ timeoutMs: 5000 });
      checking = 'the demo lamp quick control';
      await press(app.getByTestId(`device-${demoLamp}-quick`));
      await lamp.getByText('60% brightness').waitFor({ timeoutMs: 5000 });
      const sidebar = app.getByTestId('sidebar');
      const expanded = (await sidebar.bounds()).width;
      assert([215, sidebarWidths.expanded].includes(expanded));
      checking = 'sidebar navigation';
      await press(app.getByTestId('sidebar-scenes'));
      await app.getByTestId('desktop-page-title').getByText('Scenes').waitFor({ timeoutMs: 5000 });
      const movie = app
        .getByTestId('scene-group-living_room')
        .getByTestId('scene-scene.movie_time');
      await movie.getByText('Movie time').waitFor({ timeoutMs: 5000 });
      await press(app.getByTestId('sidebar-home'));
      await app.getByText('Welcome home.').waitFor({ timeoutMs: 5000 });
      assert.equal((await sidebar.bounds()).width, expanded);
      checking = 'appearance settings';
      await press(app.getByTestId('home-settings'));
      await app.getByTestId('theme-light').waitFor({ timeoutMs: 5000 });
      await press(app.getByTestId('theme-light'));
      await press(app.getByTestId('theme-dark'));
      checking = 'the room list';
      await sidebar.wheel(0, -1200);
      await press(app.getByTestId('sidebar-rooms'));
      await app.getByTestId('create-room').waitFor({ timeoutMs: 5000 });
      checking = 'the room name editor';
      await press(app.getByTestId('create-room'));
      await app.getByTestId('room-name').waitFor({ timeoutMs: 5000 });
      await app.getByTestId('room-name').fill('Fixture reading room');
      await press(app.getByTestId('room-save'));
      await app
        .getByTestId('desktop-page-title')
        .getByText('Fixture reading room')
        .waitFor({ timeoutMs: 5000 });
      console.log(
        `Standalone native window rendered and accepted input. Screenshot saved to ${output}.`,
      );
    } catch (cause) {
      throw new Error(`The standalone window check failed while verifying ${checking}.`, { cause });
    } finally {
      await app.close();
    }
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
