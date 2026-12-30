import { RESOURCE_DISPLAY } from '../../game/resourceDisplay.js';

/**
 * Slim board overlay: every player's public hand count, plus the local hand as
 * resource chips. Uses the player view when available so opponents only show counts.
 */
function getVictoryPoints(player) {
  if (player.isSelf && typeof player.privateVictoryPoints === 'number') {
    return player.privateVictoryPoints;
  }
  return player.publicVictoryPoints ?? player.score?.publicTotal ?? 0;
}

function getDevelopmentCardCount(player) {
  return player.developmentCardCount ?? player.developmentCards?.length ?? 0;
}

function getHandCount(player) {
  if (typeof player.resourceCount === 'number') return player.resourceCount;
  return Object.values(player.resources ?? {}).reduce((sum, amount) => sum + amount, 0);
}

function GainBadge({ amount, subtle = false, testId }) {
  if (!amount || amount <= 0) return null;
  return (
    <span className={'card-gain-badge' + (subtle ? ' is-subtle' : '')} aria-hidden="true" data-testid={testId}>
      +{amount}
    </span>
  );
}

function FlyingCards({ amount }) {
  if (!amount || amount <= 0) return null;
  return (
    <span className="card-gain-flies" aria-hidden="true">
      {Array.from({ length: Math.min(amount, 3) }, (_, index) => (
        <span key={index} className="card-gain-fly" style={{ '--fly-index': index }} />
      ))}
    </span>
  );
}

function ResourceStrip({ game, playerView = null, cardGains = null }) {
  const source = playerView ?? game;
  if (!source) return null;

  const players = source.players;
  const currentPlayerId = source.currentPlayerId ?? game?.currentPlayerId;
  const visiblePlayer =
    players.find((player) => player.isSelf) ??
    players.find((player) => player.id === currentPlayerId) ??
    players[0];

  if (!visiblePlayer) return null;
  const colorOf = (id) => game?.players.find((player) => player.id === id)?.color ?? players.find((player) => player.id === id)?.color;

  return (
    <div className="resource-strip" aria-label="Player resources" data-testid="player-resources">
      <div
        className="player-state active"
        data-testid={`player-state-${visiblePlayer.id}`}
        data-active={visiblePlayer.id === currentPlayerId ? 'true' : 'false'}
        data-private={visiblePlayer.isSelf === false || visiblePlayer.resources == null ? 'true' : 'false'}
        style={{ '--chip-color': colorOf(visiblePlayer.id) }}
      >
        <strong className="player-state-name">{visiblePlayer.name}</strong>
        <span className="player-hand" data-testid={`player-resources-${visiblePlayer.id}`}>
          {visiblePlayer.resources
            ? RESOURCE_DISPLAY.map((resource) => (
              <span
                className="resource-chip"
                key={resource.id}
                title={resource.label}
                aria-label={`${resource.label}: ${visiblePlayer.resources[resource.id] ?? 0}`}
                data-empty={(visiblePlayer.resources[resource.id] ?? 0) === 0 ? 'true' : 'false'}
                data-gain={cardGains?.byPlayer?.[visiblePlayer.id]?.resources?.[resource.id] ?? 0}
              >
                <span className="resource-chip-icon" aria-hidden="true">{resource.icon}</span>
                <strong>{visiblePlayer.resources[resource.id] ?? 0}</strong>
                <GainBadge
                  amount={cardGains?.byPlayer?.[visiblePlayer.id]?.resources?.[resource.id]}
                  testId={`resource-gain-${resource.id}`}
                />
                <FlyingCards amount={cardGains?.byPlayer?.[visiblePlayer.id]?.resources?.[resource.id]} />
              </span>
            ))
            : `${getHandCount(visiblePlayer)} cards`}
        </span>
        <span
          className="player-stat-pill"
          title="Victory points"
          aria-label={`Victory points: ${getVictoryPoints(visiblePlayer)}`}
          data-testid={`player-public-vp-${visiblePlayer.id}`}
        >
          <span className="player-stat-icon" aria-hidden="true">VP</span>
          <strong>{getVictoryPoints(visiblePlayer)}</strong>
        </span>
        <span
          className="player-stat-pill"
          title="Development cards"
          aria-label={`Development cards: ${getDevelopmentCardCount(visiblePlayer)}`}
          data-testid={`player-development-count-${visiblePlayer.id}`}
        >
          <span className="player-stat-icon" aria-hidden="true">D</span>
          <strong>{getDevelopmentCardCount(visiblePlayer)}</strong>
          <GainBadge
            amount={cardGains?.byPlayer?.[visiblePlayer.id]?.development}
            testId="development-gain"
          />
        </span>
      </div>
    </div>
  );
}

export default ResourceStrip;
