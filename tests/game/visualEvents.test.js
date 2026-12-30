import { describe, expect, it } from 'vitest';
import { detectAwardChanges, detectCardGains } from '../../src/game/visualEvents.js';

const player = (id, resources = {}, developmentCards = []) => ({
  id,
  name: id,
  resources: { wood: 0, brick: 0, sheep: 0, hay: 0, ore: 0, ...resources },
  developmentCards,
});

function state(overrides = {}) {
  return {
    players: [player('red'), player('blue')],
    log: [{ type: 'endTurn' }, { type: 'rollDice' }],
    longestRoadPlayerId: null,
    largestArmyPlayerId: null,
    ...overrides,
  };
}

describe('award change detection (synced announcement)', () => {
  it('announces a newly received Longest Road or Largest Army', () => {
    const before = state();
    const after = state({ longestRoadPlayerId: 'red', log: [...before.log, { type: 'placeRoad' }] });
    expect(detectAwardChanges(before, after)).toMatchObject([{ award: 'longestRoad', playerId: 'red', previousPlayerId: null }]);
    const army = state({ largestArmyPlayerId: 'blue', log: [...before.log, { type: 'playDevelopment' }] });
    expect(detectAwardChanges(before, army)).toMatchObject([{ award: 'largestArmy', playerId: 'blue' }]);
  });

  it('announces an award changing hands, but not losing it or keeping it', () => {
    const red = state({ longestRoadPlayerId: 'red' });
    const blue = state({ longestRoadPlayerId: 'blue', log: [...red.log, { type: 'placeRoad' }] });
    expect(detectAwardChanges(red, blue)).toMatchObject([{ playerId: 'blue', previousPlayerId: 'red' }]);
    expect(detectAwardChanges(red, state({ longestRoadPlayerId: 'red', log: [...red.log, { type: 'endTurn' }] }))).toEqual([]);
    expect(detectAwardChanges(red, state({ longestRoadPlayerId: null, log: [...red.log, { type: 'placeRoad' }] }))).toEqual([]);
  });

  it('does not replay on first load, restart, or a big resync jump', () => {
    expect(detectAwardChanges(null, state({ longestRoadPlayerId: 'red' }))).toEqual([]);
    const long = state({ log: Array.from({ length: 10 }, () => ({ type: 'endTurn' })) });
    expect(detectAwardChanges(long, state({ longestRoadPlayerId: 'red', log: [] }))).toEqual([]);
    expect(detectAwardChanges(state({ log: [] }), state({ longestRoadPlayerId: 'red', log: Array.from({ length: 9 }, () => ({})) }))).toEqual([]);
  });
});

describe('card gain detection (+N indicators)', () => {
  it('reports per-resource gains for the viewer and totals for everyone', () => {
    const before = state({ players: [player('red', { wood: 1 }), player('blue', { ore: 1 })] });
    const after = state({
      players: [player('red', { wood: 2, hay: 2 }), player('blue', { ore: 2 })],
      log: [...before.log, { type: 'rollDice' }],
    });
    const gains = detectCardGains(before, after, 'red');
    expect(gains.cause).toBe('rollDice');
    expect(gains.byPlayer.red).toMatchObject({ total: 3, resources: { wood: 1, hay: 2 }, isSelf: true });
    expect(gains.byPlayer.blue).toMatchObject({ total: 1, isSelf: false });
  });

  it('ignores spending and returns null when nobody gained cards', () => {
    const before = state({ players: [player('red', { wood: 3 })] });
    const after = state({ players: [player('red', { wood: 1 })], log: [...before.log, { type: 'placeRoad' }] });
    expect(detectCardGains(before, after, 'red')).toBeNull();
  });

  it('counts development cards bought', () => {
    const before = state();
    const after = state({ players: [player('red', {}, [{ type: 'knight' }]), player('blue')], log: [...before.log, { type: 'buyDevelopment' }] });
    expect(detectCardGains(before, after, 'red').byPlayer.red.development).toBe(1);
  });
});
