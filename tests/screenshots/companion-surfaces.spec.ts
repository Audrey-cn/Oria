import { expect, test, type Locator } from '@playwright/test';

const clear = 'rgba(0, 0, 0, 0)';

test('desktop stage and its reminder controls fit the native 96px window', async ({ page }) => {
  await page.setViewportSize({ width: 96, height: 96 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const reminder = 'A new idea for the constellation map';
  await page.addInitScript((text) => {
    Object.defineProperty(window, 'electronAPI', {
      value: {
        companion: {
          surface: 'companion',
          getMissionState: async () => ({
            chiefBotAppearance: { name: 'Oria', silhouette: 'paper-boat', accentColor: '#ccc' },
            items: [],
            runningCount: 0,
            deliveredCount: 0,
            pendingApprovalCount: 0,
            dreamBubble: { id: 'constellations', text },
          }),
        },
      },
    });
  }, reminder);
  await page.goto('/quick.html?mode=companion');
  const figure = page.getByRole('button', { name: 'Oria' });
  const plinth = figure.locator('.companion-plinth');
  await expect(plinth).toBeInViewport({ ratio: 1 });
  await expect(plinth).toHaveCSS('pointer-events', 'none');
  const bubble = page.locator('.companion-dream-bubble');
  const idea = bubble.getByRole('button', { name: reminder });
  await expect(idea).toBeInViewport({ ratio: 1 });
  await expect(idea).toHaveText(/^(新灵感|New idea)$/);
  expect(await idea.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  const mute = bubble.locator('.companion-dream-bubble-mute');
  await expect(mute).toBeInViewport({ ratio: 1 });
  await mute.click();
  await expect(bubble).toHaveCount(0);
  await figure.hover();
  await expect(figure.locator('.companion-figure')).toHaveCSS('translate', 'none');
});

test('compact mission labels fit without exposing long task titles or covering the portrait', async ({
  page,
}) => {
  await page.setViewportSize({ width: 96, height: 96 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    localStorage.setItem('oria-settings', JSON.stringify({ language: 'zh' }));
    Object.defineProperty(window, 'electronAPI', {
      value: {
        companion: {
          surface: 'companion',
          onMissionState: (publish: (snapshot: unknown) => void) => {
            const update = (event: Event) => publish((event as CustomEvent).detail);
            window.addEventListener('test:orb-mission', update);
            document.documentElement.dataset.orbListening = 'true';
            return () => window.removeEventListener('test:orb-mission', update);
          },
        },
      },
    });
  });
  await page.goto('/quick.html?mode=companion');
  await expect(page.locator('html')).toHaveAttribute('data-orb-listening', 'true');
  for (const [status, label] of [
    ['pending-approval', '等待审批'],
    ['running', '执行中'],
    ['delivered', '已完成'],
  ]) {
    await page.evaluate((kind) => {
      window.dispatchEvent(
        new CustomEvent('test:orb-mission', {
          detail: {
            chiefBotAppearance: { name: 'Oria', silhouette: 'sky-moon', accentColor: '#ccc' },
            runningCount: kind === 'running' ? 13 : 0,
            pendingApprovalCount: kind === 'pending-approval' ? 12 : 0,
            deliveredCount: kind === 'delivered' ? 123 : 0,
            items: [{ id: 'a', title: '不应该被放到原生小窗上方的任务长标题', status: kind }],
          },
        })
      );
    }, status);
    const pill = page.locator('.companion-status');
    await expect(pill).toHaveText(label);
    await expect(pill).toBeInViewport({ ratio: 1 });
    expect(
      await pill.locator('span').evaluate((node) => node.scrollWidth <= node.clientWidth)
    ).toBe(true);
    const portrait = await page.locator('.companion-figure svg .body').boundingBox();
    const chip = await pill.boundingBox();
    expect(portrait!.y).toBeGreaterThanOrEqual(chip!.y + chip!.height);
    expect(portrait!.y + portrait!.height).toBeLessThanOrEqual(96);
  }
});

async function expectTransparentPortrait(portrait: Locator) {
  await expect(portrait).toBeVisible();
  await expect(portrait).toHaveCSS('background-color', clear);
  await expect(portrait).toHaveCSS('background-image', 'none');
}

test('a background configuration read keeps the standby preview fully visible', async ({
  page,
}) => {
  await page.goto('/tests/screenshots/fixtures/object-bots.html');
  await page.locator('.bot-header-identity:visible').click();
  const standby = page.locator('.bot-drawer:visible .bot-env-card-standby');
  await expect(standby).toBeEnabled();
  await expect(standby).toHaveAttribute('data-visible', 'true');
  await page.evaluate(() => {
    const runtime = window.electronAPI.oriaCoreRuntime;
    const read = runtime.getWorkspaceConfig.bind(runtime);
    const gate = new Promise<void>((resolve) => {
      window.addEventListener('test:release-workspace-read', () => resolve(), { once: true });
    });
    runtime.getWorkspaceConfig = async (input) => {
      await gate;
      return read(input);
    };
    window.dispatchEvent(new Event('oria:default-companion-changed'));
  });
  await expect(standby).toBeDisabled();
  // The shell's generic disabled-button dimming must not affect preview pixels.
  await expect(standby).toHaveCSS('opacity', '1');
  await page.evaluate(() => window.dispatchEvent(new Event('test:release-workspace-read')));
  await expect(standby).toBeEnabled();
});

test('all three sidebar palettes light the same sculpture consistently through selection', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.goto('/tests/screenshots/fixtures/object-bots.html');
  const chief = page.locator('.bot-rail .bot-card[data-bot-primary]');
  const plane = page.locator('.bot-rail .bot-card').filter({
    has: page.locator('[data-object-companion="paper-plane"]'),
  });
  const plate = chief.locator('.bot-orb--hero .object-companion');
  const hull = plate.locator('linearGradient[id$="boat-hull"] stop').first();
  const palettes = [];
  for (const brand of ['obsidian', 'lunar', 'atelier']) {
    await page.locator('html').evaluate((html, value) => {
      html.dataset.brandTheme = value;
    }, brand);
    await chief.click();
    const material = await hull.evaluate((stop) => getComputedStyle(stop).stopColor);
    const surface = await plate.evaluate((art) => getComputedStyle(art).backgroundColor);
    await plane.click();
    await expect(hull).toHaveCSS('stop-color', material);
    await expect(plate).toHaveCSS('background-color', surface);
    await expectTransparentPortrait(plane.locator('.object-companion'));
    palettes.push({
      material,
      surface,
      marker: await plane.evaluate((row) => getComputedStyle(row, '::before').backgroundColor),
    });
  }
  for (const key of ['material', 'surface', 'marker'] as const) {
    expect(new Set(palettes.map((palette) => palette[key])).size).toBe(3);
  }
});

for (const [theme, colorScheme] of [
  ['light', 'dark'],
  ['dark', 'light'],
  ['auto', 'light'],
  ['auto', 'dark'],
] as const) {
  test(`partner portraits use their host surface in ${theme} mode on a ${colorScheme} OS`, async ({
    page,
  }) => {
    const effective = theme === 'auto' ? colorScheme : theme;
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.addInitScript((theme) => {
      localStorage.setItem(
        'oria-settings',
        JSON.stringify({ theme, language: 'en', defaultLandingMode: 'bots' })
      );
      localStorage.setItem('new-cc-language-default-migrated-v1', '1');
    }, theme);
    await page.goto('/tests/screenshots/fixtures/object-bots.html');
    await expect(page.locator('html')).toHaveCSS('color-scheme', effective);
    const chief = page.locator('.bot-rail .bot-card[data-bot-primary]');
    const partner = page.locator('.bot-rail .bot-card').filter({
      has: page.locator('[data-object-companion="desk-cup"]'),
    });
    await chief.click();
    const hero = chief.locator('.bot-orb--hero .object-companion');
    await expect(hero).toBeVisible();
    if (effective === 'light') {
      await expect(hero).not.toHaveCSS('background-color', clear);
      await expect(hero).toHaveCSS('background-image', 'none');
    } else {
      await expect(hero).toHaveCSS('background-image', /radial-gradient/);
    }
    expect(await chief.evaluate((row) => getComputedStyle(row, '::before').content)).toBe('none');

    await partner.click();
    await expect(partner).toHaveAttribute('aria-current', 'true');
    expect(await partner.evaluate((row) => getComputedStyle(row, '::before').width)).toBe('3px');
    await expectTransparentPortrait(partner.locator('.object-companion'));
    await expectTransparentPortrait(page.locator('.bot-header-identity:visible .object-companion'));
    await expectTransparentPortrait(
      page.locator('.bot-turn-object-portrait:visible .object-companion').first()
    );
    await page.locator('.bot-header-identity:visible').click();
    const drawer = page.locator('.bot-drawer:visible');
    await drawer.getByRole('tab', { name: 'Settings' }).click();
    await expectTransparentPortrait(drawer.locator('.bot-drawer-hero .bot-orb'));
    await expectTransparentPortrait(drawer.locator('.bot-drawer-hero .object-companion'));

    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent('oria:open-onboarding-preview'))
    );
    const wizard = page.locator('.onboarding-overlay');
    await expectTransparentPortrait(
      wizard.locator('.onboarding-companion-stage .object-companion')
    );
    const choices = wizard.locator('.onboarding-avatar-choice .object-companion');
    await expect(choices).toHaveCount(9);
    await expectTransparentPortrait(choices.first());
    const canvas = await wizard.evaluate((overlay) => {
      const probe = document.createElement('span');
      probe.style.backgroundColor = 'var(--oria-surface-canvas)';
      overlay.append(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    });
    expect(canvas).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
    await expect(wizard).toHaveCSS('background-color', canvas);
  });
}

test('idle portraits respond beyond their drawing without moving adjacent rows', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'dark' });
  await page.goto('/tests/screenshots/fixtures/object-bots.html');
  const rows = page.locator('.bot-rail .bot-card');
  const chief = rows.first().locator('.bot-orb');
  const second = rows.nth(1).locator('.object-companion');
  const gaze = (figure: Locator) =>
    figure.evaluate((el) => (el as HTMLElement).style.getPropertyValue('--object-gaze'));
  await expect(chief).toHaveCSS('opacity', '1');
  await rows.nth(1).locator('.bot-card-name').hover();
  await expect.poll(() => gaze(second)).toMatch(/^translate\([1-9]/);
  expect(await gaze(chief.locator('.object-companion'))).toBe('');
  await rows.first().locator('.bot-card-name').hover();
  await expect.poll(() => gaze(second)).toBe('');
  await expect.poll(() => gaze(chief.locator('.object-companion'))).not.toBe('');
  await page.locator('[data-shell-mode-toggle="workbench"]:visible').click();
  const area = page.locator('[data-oria-core-welcome]:visible');
  const boat = area.locator('.object-companion').first();
  await expect(boat).toBeVisible();
  const pose = boat.locator('.object-companion-pose');
  await expect(pose).toHaveCSS('animation-name', 'object-idle-sway');
  await expect(pose).toHaveCSS('animation-duration', '12s');
  await expect(boat.locator('.gaze')).toHaveCSS('animation-name', 'object-idle-blink');
  // The sidebar can still be sliding open when the portrait first mounts.
  // Wait for the welcome region to settle before sampling its left edge.
  await area.hover({ trial: true });
  const box = (await area.boundingBox())!;
  const visual = (await boat.boundingBox())!;
  const y = visual.y + visual.height / 2;
  await page.mouse.move(box.x + box.width - 60, y);
  await expect.poll(() => gaze(boat)).toMatch(/^translate\([1-9]/);
  await area.hover({ position: { x: 35, y: y - box.y } });
  await expect.poll(() => gaze(boat)).toMatch(/^translate\(-/);
  await page.mouse.move(5, y);
  await expect.poll(() => gaze(boat)).toBe('');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.mouse.move(box.x + box.width - 60, y);
  await expect(pose).toHaveCSS('animation-name', 'none');
  await expect(boat.locator('.gaze')).toHaveCSS('animation-name', 'none');
  expect(await gaze(boat)).toBe('');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('[data-shell-mode-toggle="bots"]:visible').click();
  await expect(chief).toBeVisible();
  await expect(chief).toHaveCSS('opacity', '1');
  await expect(chief).toHaveCSS('filter', 'none');
});

for (const width of [1440, 890]) {
  test(`Chief lands on the live portrait before the crossfade at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(
      `/tests/screenshots/fixtures/object-bots.html?chief&lateRecommendations=${width === 1440 ? 'during' : 'after'}`
    );
    await expect(page.locator('.bot-rail [data-bot-chief] .object-companion')).toBeVisible();

    if (width === 890) {
      await page.locator('.bot-rail [data-bot-sidebar-toggle]').click();
      await expect(page.locator('.bot-rail [data-bot-chief] .object-companion')).toHaveCSS(
        'width',
        '52px'
      );
    }

    for (const mode of ['workbench', 'bots', 'workbench']) {
      const toggle = page.locator(`[data-shell-mode-toggle="${mode}"]:visible`);
      await expect(toggle).toBeVisible();
      const samples = await toggle.evaluate(async (button, mode) => {
        const target =
          mode === 'workbench'
            ? '[data-oria-core-welcome] .object-companion'
            : '.bot-rail [data-bot-chief] .object-companion';
        const errors: number[] = [];
        const path: { x: number; y: number; t: number }[] = [];
        const source = document.querySelector('.bot-rail [data-bot-chief] .object-companion .body');
        let duplicate = false;
        let landingY: number | undefined;
        let drift = 0;
        let cardArrived = false;
        const deadline = performance.now() + 2500;
        (button as HTMLButtonElement).click();
        while (performance.now() < deadline) {
          await new Promise(requestAnimationFrame);
          const moving = document.querySelector('.bot-companion-portal .object-companion');
          const landing = document.querySelector(target);
          if (mode === 'workbench' && landing) {
            const top = landing.getBoundingClientRect().top;
            landingY ??= top;
            drift = Math.max(drift, Math.abs(top - landingY));
            cardArrived ||= Boolean(document.querySelector('.wb-context-card'));
            if (moving && moving.checkVisibility()) {
              duplicate ||= Boolean(source?.checkVisibility({ visibilityProperty: true }));
              const rect = moving.querySelector('.body')!.getBoundingClientRect();
              const animation = moving.closest('.bot-companion-portal')!.getAnimations()[0];
              path.push({
                x: rect.left + rect.width / 2,
                y: rect.top + rect.height / 2,
                t: Number(animation?.currentTime ?? 0),
              });
            }
          }
          if (!moving && errors.length && (mode === 'bots' || cardArrived)) break;
          if (!moving || !landing) continue;
          const opacity = Number(getComputedStyle(landing.closest('.bot-orb')!).opacity);
          if (opacity <= 0 || opacity >= 1) continue;
          const a = moving.getBoundingClientRect();
          const b = landing.getBoundingClientRect();
          errors.push(
            Math.max(
              Math.abs(a.left - b.left),
              Math.abs(a.top - b.top),
              Math.abs(a.right - b.right),
              Math.abs(a.bottom - b.bottom)
            )
          );
        }
        return { errors, path, duplicate, drift, cardArrived };
      }, mode);
      expect(samples.errors.length, mode).toBeGreaterThan(0);
      expect(Math.max(...samples.errors), mode).toBeLessThan(1);
      if (mode === 'workbench') {
        expect(samples.cardArrived).toBe(true);
        expect(samples.drift).toBeLessThan(1);
        expect(samples.duplicate).toBe(false);
        const { path } = samples;
        expect(path.length).toBeGreaterThan(3);
        const distance = Math.hypot(path.at(-1)!.x - path[0].x, path.at(-1)!.y - path[0].y);
        for (const [i, point] of path.entries()) {
          if (!i) continue;
          const previous = path[i - 1];
          // The actual hull must not reverse or teleport, even at the compact breakpoint.
          expect(point.x).toBeGreaterThanOrEqual(previous.x - 1);
          expect(point.y).toBeGreaterThanOrEqual(previous.y - 1);
          const displacement = Math.hypot(point.x - previous.x, point.y - previous.y);
          expect(displacement).toBeLessThan(2 + (distance * 1.8 * (point.t - previous.t)) / 280);
        }
      }
      await expect(page.locator('.bot-companion-portal')).toHaveCount(0);
    }
  });
}

test('a rapid reversal continues from the painted Chief in both directions', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/tests/screenshots/fixtures/object-bots.html?chief');
  await expect(page.locator('.bot-rail [data-bot-chief] .object-companion')).toBeVisible();
  const interruptions = await page.evaluate(async () => {
    const click = (mode: string) =>
      document
        .querySelector<HTMLButtonElement>(
          `[data-shell-surface][aria-hidden="false"] [data-shell-mode-toggle="${mode}"]`
        )!
        .click();
    const bounds = (portal: Element) => {
      const r = portal.querySelector('.body')!.getBoundingClientRect();
      return [r.left, r.top, r.right, r.bottom];
    };
    const samples: number[] = [];
    const deadline = performance.now() + 3000;
    click('workbench');
    for (const next of ['bots', 'workbench']) {
      while (performance.now() < deadline) {
        await new Promise(requestAnimationFrame);
        const portal = document.querySelector('.bot-companion-portal[data-flight-direction]');
        const animation = portal?.getAnimations()[0];
        if (!portal || !animation || Number(animation.currentTime) < 110) continue;
        const previous = bounds(portal);
        click(next);
        while (performance.now() < deadline) {
          await new Promise(requestAnimationFrame);
          const replacement = document.querySelector(
            `.bot-companion-portal[data-flight-direction="to-${next}"]`
          );
          if (!replacement?.getAnimations().length) continue;
          samples.push(Math.max(...bounds(replacement).map((v, i) => Math.abs(v - previous[i]))));
          break;
        }
        break;
      }
    }
    return samples;
  });
  expect(interruptions).toHaveLength(2);
  expect(Math.max(...interruptions)).toBeLessThan(2);
  await expect(page.locator('.bot-companion-portal')).toHaveCount(0);
  await expect(page.locator('[data-chief-flight-source]')).toHaveCount(0);
  await expect(page.locator('[data-oria-core-welcome] .object-companion')).toBeVisible();
});
