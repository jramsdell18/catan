/**
 * Visual feedback events derived from synced game-state changes.
 *
 * Every client (host, guests, solo) applies the same game snapshots, so
 * comparing the previous and next state produces the same animations on every
 * screen without adding new network messages.
 */

export const AWARD_BANNER_MS = 3200;
export const CARD_GAIN_MS = 2400;

export const AWARD_LABELS = {
  longestRoad: 'Longest Road',
  largestArmy: 'Largest Army',
};

const RESOURCE_KEYS = ['wood', 'brick', 'sheep', 'hay', 'ore'];

function sumResources(resources) {
  if (!resources) return 0;
  return RESOURCE_KEYS.reduce((sum, key) => sum + (resources[key] ?? 0), 0);
}

export function isFreshVisualGame(previous, next) {
  if (!previous || !next) return true;
  // Log shrank or players changed: a restart / new game / fresh sync.
  if ((next.log?.length ?? 0) < (previous.log?.length ?? 0)) return true;
  if (previous.players.length !== next.players.length) return true;
  // Big jump means we joined or resynced mid-game: don't replay history.
  if ((next.log?.length ?? 0) - (previous.log?.length ?? 0) > 4) return true;
  return false;
}

/**
 * Awards newly received since the previous state, including changes of hands.
 * Losing an award (holder becomes null) is not announced.
 */
export function detectAwardChanges(previous, next) {
  if (isFreshVisualGame(previous, next)) return [];
  const events = [];
  [
    ['longestRoad', 'longestRoadPlayerId'],
    ['largestArmy', 'largestArmyPlayerId'],
  ].forEach(([award, key]) => {
    const holder = next[key] ?? null;
    const before = previous[key] ?? null;
    if (holder && holder !== before) {
      events.push({
        id: (next.log?.length ?? 0) + '-' + award + '-' + holder,
        award,
        label: AWARD_LABELS[award],
        playerId: holder,
        previousPlayerId: before,
      });
    }
  });
  return events;
}

/**
 * Resource (and development card) gains per player between two states.
 * Returns null when nothing was gained.
 *
 * byPlayer[playerId] = { total, resources: { wood: 1, ... }, development, isSelf }
 * Opponents' resource identities are not needed: only totals are shown for them.
 */
export function detectCardGains(previous, next, viewerId = null) {
  if (isFreshVisualGame(previous, next)) return null;
  const byPlayer = {};
  let any = false;
  next.players.forEach((player) => {
    const before = previous.players.find((item) => item.id === player.id);
    if (!before) return;
    const resources = {};
    let total = 0;
    RESOURCE_KEYS.forEach((key) => {
      const delta = (player.resources?.[key] ?? 0) - (before.resources?.[key] ?? 0);
      if (delta > 0) {
        resources[key] = delta;
        total += delta;
      }
    });
    // Fall back to public counts if resource identities are unavailable.
    if (!player.resources && typeof player.resourceCount === 'number') {
      total = Math.max(0, player.resourceCount - (before.resourceCount ?? sumResources(before.resources)));
    }
    const development = Math.max(
      0,
      (player.developmentCards?.length ?? player.developmentCardCount ?? 0) -
        (before.developmentCards?.length ?? before.developmentCardCount ?? 0),
    );
    if (total > 0 || development > 0) {
      any = true;
      byPlayer[player.id] = { total, resources, development, isSelf: player.id === viewerId };
    }
  });
  if (!any) return null;
  const lastEntry = next.log?.[next.log.length - 1];
  return {
    id: (next.log?.length ?? 0) + '-' + (lastEntry?.type ?? 'change'),
    cause: lastEntry?.type ?? null,
    byPlayer,
  };
}
