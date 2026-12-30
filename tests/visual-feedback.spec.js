import { expect, test } from '@playwright/test';

async function getTestState(page) {
  return page.evaluate(() => window.__CATAN_TEST_API.getState());
}

async function sceneStats(page) {
  return page.evaluate(() => window.__CATAN_SCENE_STATS);
}

async function startLocalGame(page, count = 3) {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__CATAN_TEST_API?.getState));
  await page.getByTestId('settings-toggle').click();
  await page.getByTestId('enable-local-test-mode').click();
  await page.getByTestId('player-count-' + count).click();
  await page.getByTestId('start-game').click();
  const placements = count * 2;
  for (let step = 0; step < placements; step += 1) {
    const before = await getTestState(page);
    await page.evaluate((v) => window.__CATAN_TEST_API.placeSettlement(v), before.settlementOptions[0]);
    await expect.poll(async () => (await getTestState(page)).setupSettlementId).not.toBeNull();
    const mid = await getTestState(page);
    await page.evaluate((e) => window.__CATAN_TEST_API.placeRoad(e), mid.roadOptions[0]);
    await expect.poll(async () => (await getTestState(page)).setupSettlementId).toBeNull();
  }
  await expect.poll(async () => (await getTestState(page)).phase).toBe('roll');
}

function diceForTotal(total) {
  const first = Math.max(1, total - 6);
  return [first, total - first];
}

/** Roll a number that produces resources for at least one player. */
async function rollForProduction(page) {
  const candidates = (await getTestState(page)).productionCandidates;
  for (const candidate of candidates) {
    await page.evaluate((dice) => window.__CATAN_TEST_API.rollDice(dice), diceForTotal(candidate.total));
    await expect.poll(async () => (await getTestState(page)).phase).toBe('action');
    const gains = (await getTestState(page)).lastProduction?.gains ?? {};
    if (Object.keys(gains).length > 0) return candidate;
    await page.getByTestId('end-turn').click();
    await expect.poll(async () => (await getTestState(page)).phase).toBe('roll');
  }
  throw new Error('No producing roll found');
}

async function boardVisibleFraction(page, panelTestId) {
  // Share of the canvas that is not covered by the trade panel.
  return page.evaluate((id) => {
    const canvas = document.querySelector('.catan-scene canvas').getBoundingClientRect();
    const panel = document.querySelector('[data-testid="' + id + '"]').getBoundingClientRect();
    const overlapW = Math.max(0, Math.min(canvas.right, panel.right) - Math.max(canvas.left, panel.left));
    const overlapH = Math.max(0, Math.min(canvas.bottom, panel.bottom) - Math.max(canvas.top, panel.top));
    return 1 - (overlapW * overlapH) / (canvas.width * canvas.height);
  }, panelTestId);
}

test.describe('visual feedback upgrades', () => {
  test('production roll highlights number tokens, not hex borders, and shows +N card gains', async ({ page }) => {
    test.setTimeout(120_000);
    await startLocalGame(page);
    await rollForProduction(page);
    await expect.poll(async () => (await sceneStats(page)).productionTokenHighlights).toBeGreaterThan(0);
    expect((await sceneStats(page)).productionHexOutlines).toBe(0);
    // +N badges appear on the viewer's resource icons and over decks on the table.
    await expect(page.locator('.resource-chip .card-gain-badge, .player-tile-gain').locator('visible=true').first()).toBeVisible({ timeout: 4000 });
    await expect.poll(async () => (await sceneStats(page)).cardGainLabels).toBeGreaterThan(0);
    // A later action without card gains must not leave the badges stuck on screen.
    if ((await getTestState(page)).phase === 'action') {
      await page.getByTestId('end-turn').click({ timeout: 5000 });
    }
    await expect(page.locator('.card-gain-badge')).toHaveCount(0, { timeout: 6000 });
  });

  test('award banner announces Longest Road and Largest Army for a few seconds', async ({ page }) => {
    test.setTimeout(120_000);
    await startLocalGame(page);
    await page.evaluate(() => window.__CATAN_TEST_API.setAwards({ longestRoad: 'blue' }));
    const banner = page.getByTestId('award-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toHaveAttribute('data-award', 'longestRoad');
    await expect(banner).toContainText('Blue receives Longest Road');
    await expect(banner).toHaveCount(0, { timeout: 5000 });

    await page.evaluate(() => window.__CATAN_TEST_API.setAwards({ largestArmy: 'red' }));
    await expect(banner).toContainText('receives Largest Army');
    await page.waitForTimeout(1200);
    await expect(banner).toBeVisible();
    await expect(banner).toHaveCount(0, { timeout: 4000 });

    // Changing hands names the new holder.
    await page.evaluate(() => window.__CATAN_TEST_API.setAwards({ longestRoad: 'white' }));
    await expect(banner).toContainText('White receives Longest Road');
    await expect(banner).toContainText('Taken from Blue');
  });

  test('robber hops to its new hex instead of teleporting', async ({ page }) => {
    test.setTimeout(120_000);
    await startLocalGame(page);
    await page.evaluate(() => window.__CATAN_TEST_API.rollDice([3, 4]));
    await expect.poll(async () => ['discard', 'robber'].includes((await getTestState(page)).phase)).toBe(true);
    if ((await getTestState(page)).phase === 'discard') {
      // Nobody should need to discard with starting hands of 5 or fewer; guard anyway.
      test.skip(true, 'discard required');
    }
    await expect.poll(async () => (await getTestState(page)).phase).toBe('robber');
    const before = (await getTestState(page)).robberTileId;
    const target = (await getTestState(page)).robberOptions.find((option) => option.tileId !== before);
    await page.evaluate((tileId) => window.__CATAN_TEST_API.selectTarget(tileId), target.tileId);
    await page.waitForTimeout(200);
    if ((await getTestState(page)).selectedRobberTileId) {
      const victim = (await getTestState(page)).eligibleRobberVictims[0];
      await page.getByTestId('rob-victim-' + victim).click();
    }
    await expect.poll(async () => (await getTestState(page)).robberTileId).toBe(target.tileId);
    await expect.poll(async () => (await sceneStats(page)).robberAnimating).toBe(true);
    await expect.poll(async () => (await sceneStats(page)).robberAnimating, { timeout: 4000 }).toBe(false);
    expect((await sceneStats(page)).robberTileId).toBe(target.tileId);
  });
});

test.describe('trade panels keep the board visible', () => {
  test('composing a trade leaves most of the board visible and can collapse', async ({ page }) => {
    test.setTimeout(120_000);
    await startLocalGame(page);
    await page.evaluate(() => window.__CATAN_TEST_API.rollDice([2, 3]));
    await expect.poll(async () => (await getTestState(page)).phase).toBe('action');
    await page.getByTestId('toggle-trades').click();
    const panel = page.getByTestId('trade-flow');
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute('aria-modal', 'false');
    const backdrop = await page.getByTestId('trade-flow-backdrop').evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(backdrop).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
    expect(await boardVisibleFraction(page, 'trade-flow')).toBeGreaterThan(0.45);
    await page.getByTestId('trade-collapse').click();
    await expect(page.getByTestId('trade-flow-backdrop')).toHaveAttribute('data-collapsed', 'true');
    expect(await boardVisibleFraction(page, 'trade-flow')).toBeGreaterThan(0.9);
    await page.getByTestId('trade-collapse').click();
    await expect(page.getByTestId('trade-next')).toBeVisible();
  });

  test('incoming offers show the offering player colour and username, board visible', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.__CATAN_TEST_API?.getState));
    await page.getByTestId('settings-toggle').click();
    await page.getByTestId('settings-start-solo').click();
    for (let placement = 0; placement < 2; placement += 1) {
      await expect.poll(async () => {
        const current = await getTestState(page);
        return current.phase === 'setup' && current.currentPlayerId === 'red' && !current.setupSettlementId;
      }, { timeout: 20000 }).toBe(true);
      const before = await getTestState(page);
      await page.evaluate((id) => window.__CATAN_TEST_API.placeSettlement(id), before.settlementOptions[0]);
      await expect.poll(async () => (await getTestState(page)).setupSettlementId).not.toBeNull();
      const mid = await getTestState(page);
      await page.evaluate((id) => window.__CATAN_TEST_API.placeRoad(id), mid.roadOptions[0]);
    }
    await expect.poll(async () => (await getTestState(page)).phase, { timeout: 20000 }).toBe('roll');
    await page.evaluate(() => window.__CATAN_TEST_API.rollDice([2, 3]));
    await expect.poll(async () => (await getTestState(page)).phase).toBe('action');
    await page.evaluate(() => window.__CATAN_TEST_API.queueBotTradeOffer({ ore: 1 }, { wood: 1 }));
    await page.getByTestId('end-turn').click();
    const incoming = page.getByTestId('incoming-trade');
    await expect(incoming).toBeVisible({ timeout: 20000 });
    const from = page.getByTestId('incoming-trade-from');
    await expect(from).toContainText('Blue (bot)');
    await expect(from.locator('.trade-swatch')).toHaveCount(1);
    await expect(incoming).toHaveAttribute('aria-modal', 'false');
    expect(await boardVisibleFraction(page, 'incoming-trade')).toBeGreaterThan(0.45);
    await page.getByTestId('reject-trade-red').click();
  });
});

test.describe('mobile player strip', () => {
  test('portrait phones show players in a compact row at the top, without the card-count chip row', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await startLocalGame(page, 4);
    const strip = page.getByTestId('player-strip');
    await expect(strip).toBeVisible();
    await expect(page.locator('.hud-players')).toHaveCount(0);
    const boxes = await page.locator('.player-tile').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
    expect(boxes).toHaveLength(4);
    for (const box of boxes) {
      expect(box.top).toBeLessThan(60);
      expect(box.height).toBeLessThan(56);
    }
    const ys = boxes.map((box) => Math.round(box.top));
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(4);
    await expect(page.getByTestId('player-tile-red')).toContainText('VP');
  });

  test('landscape phones stack players along the right edge', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 844, height: 390 });
    await startLocalGame(page, 4);
    await expect(page.getByTestId('player-strip')).toBeVisible();
    await expect(page.locator('.hud-players')).toHaveCount(0);
    const boxes = await page.locator('.player-tile').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
    expect(boxes).toHaveLength(4);
    for (const box of boxes) expect(box.left).toBeGreaterThan(844 - 140);
    const xs = boxes.map((box) => Math.round(box.left));
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(4);
    const tops = boxes.map((box) => box.top).sort((a, b) => a - b);
    for (let i = 1; i < tops.length; i += 1) expect(tops[i]).toBeGreaterThan(tops[i - 1] + 10);
  });

  test('the floating mic button is gone; call controls live in settings when in a call', async ({ page }) => {
    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.__CATAN_TEST_API?.getState));
    await expect(page.getByTestId('open-voice-controls')).toHaveCount(0);
    await expect(page.locator('.livekit-collapse-toggle')).toHaveCount(0);
  });
});

test.describe('landscape trade panels keep the board visible', () => {
  test('landscape compose and incoming offer leave the board visible, with colour + username', async ({ page }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.__CATAN_TEST_API?.getState));
    await page.getByTestId('settings-toggle').click();
    await page.getByTestId('settings-start-solo').click();
    for (let placement = 0; placement < 2; placement += 1) {
      await expect.poll(async () => {
        const current = await getTestState(page);
        return current.phase === 'setup' && current.currentPlayerId === 'red' && !current.setupSettlementId;
      }, { timeout: 20000 }).toBe(true);
      const before = await getTestState(page);
      await page.evaluate((id) => window.__CATAN_TEST_API.placeSettlement(id), before.settlementOptions[0]);
      await expect.poll(async () => (await getTestState(page)).setupSettlementId).not.toBeNull();
      const mid = await getTestState(page);
      await page.evaluate((id) => window.__CATAN_TEST_API.placeRoad(id), mid.roadOptions[0]);
    }
    await expect.poll(async () => (await getTestState(page)).phase, { timeout: 20000 }).toBe('roll');
    await page.evaluate(() => window.__CATAN_TEST_API.rollDice([2, 3]));
    await expect.poll(async () => (await getTestState(page)).phase).toBe('action');
    await page.getByTestId('toggle-trades').click();
    await expect(page.getByTestId('trade-flow')).toBeVisible();
    expect(await boardVisibleFraction(page, 'trade-flow')).toBeGreaterThan(0.5);
    const composeBox = await page.getByTestId('trade-flow').boundingBox();
    expect(composeBox.x + composeBox.width).toBeLessThan(844 * 0.55);
    await page.getByTestId('trade-close').click();
    await expect(page.getByTestId('trade-flow')).toBeHidden();

    await page.evaluate(() => window.__CATAN_TEST_API.queueBotTradeOffer({ ore: 1 }, { wood: 1 }));
    await page.getByTestId('end-turn').click();
    const incoming = page.getByTestId('incoming-trade');
    await expect(incoming).toBeVisible({ timeout: 20000 });
    expect(await boardVisibleFraction(page, 'incoming-trade')).toBeGreaterThan(0.5);
    const from = page.getByTestId('incoming-trade-from');
    await expect(from).toContainText('Blue (bot)');
    await expect(from.locator('.trade-swatch')).toHaveCount(1);
    // The trade toast names the offerer with that player's colour swatch.
    const tradeToast = page.getByTestId('game-toast').filter({ hasText: 'offered a trade' });
    if (await tradeToast.count()) {
      await expect(tradeToast.first().locator('.game-toast-player[data-player-id="blue"] .game-toast-swatch')).toHaveCount(1);
    }
  });
});

test('each player road uses the same color and material as their settlements and cities', async ({ page }) => {
  test.setTimeout(120_000);
  await startLocalGame(page, 4);
  const expected = { red: '#c84335', blue: '#2f68b8', white: '#f4f1e8', orange: '#d98324' };
  await expect.poll(async () => (await sceneStats(page)).pieceMaterials.length).toBe(16);
  const pieces = (await sceneStats(page)).pieceMaterials;
  for (const [playerId, color] of Object.entries(expected)) {
    const own = pieces.filter((piece) => piece.playerId === playerId);
    expect(own.filter((piece) => piece.type === 'road')).toHaveLength(2);
    expect(own.filter((piece) => piece.type === 'settlement')).toHaveLength(2);
    for (const piece of own) {
      expect(piece).toMatchObject({ color, textured: false, roughness: 0.3, metalness: 0.06, outline: '#14100c' });
    }
  }
});
