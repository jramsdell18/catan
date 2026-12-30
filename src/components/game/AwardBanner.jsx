import { AWARD_LABELS } from '../../game/visualEvents.js';

/**
 * Centre-screen announcement shown to every player for ~3 seconds when
 * someone receives Longest Road or Largest Army (including a change of hands).
 */
function AwardBanner({ award, players }) {
  if (!award) return null;
  const player = players.find((item) => item.id === award.playerId);
  const previous = award.previousPlayerId ? players.find((item) => item.id === award.previousPlayerId) : null;
  const name = player?.name ?? award.playerId;
  const label = AWARD_LABELS[award.award] ?? award.label;

  return (
    <div className="award-banner-slot" aria-live="polite">
      <div
        key={award.id}
        className={'award-banner award-' + award.award}
        style={{ '--award-color': player?.color ?? '#d9a441' }}
        role="status"
        data-testid="award-banner"
        data-award={award.award}
        data-player={award.playerId}
      >
        <span className="award-banner-icon" aria-hidden="true">
          {award.award === 'longestRoad' ? (
            <svg viewBox="0 0 48 32" width="54" height="36">
              <path d="M4 24h10v-8h10v-8h10V4h10" fill="none" stroke="currentColor" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ) : (
            <svg viewBox="0 0 32 40" width="38" height="46">
              <path d="M16 2l4 9 9-3-3 9 4 4-6 3v8h4v5H4v-5h4v-8l-6-3 4-4-3-9 9 3z" fill="currentColor" />
            </svg>
          )}
        </span>
        <span className="award-banner-text">
          <span className="award-banner-title">{label}!</span>
          <strong className="award-banner-player">
            <span className="award-banner-dot" aria-hidden="true" />
            {name} receives {label}
          </strong>
          {previous && <span className="award-banner-sub">Taken from {previous.name}</span>}
          <span className="award-banner-points">+2 victory points</span>
        </span>
      </div>
    </div>
  );
}

export default AwardBanner;
