import { useEffect, useRef } from 'react';

/**
 * Compact player tiles: small face (video when available, otherwise initials on
 * the player colour), name, victory points and hand count.
 *
 * Mobile portrait: one row at the top of the screen.
 * Mobile landscape: a vertical stack along the right edge.
 * Desktop keeps the larger video bubbles around the table (CSS hides this strip).
 */
function Face({ player, participant, initials }) {
  const videoRef = useRef(null);
  const cameraTrack = participant?.cameraTrack ?? null;

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !cameraTrack) return undefined;
    cameraTrack.attach(video);
    return () => {
      cameraTrack.detach(video);
      video.srcObject = null;
    };
  }, [cameraTrack]);

  return (
    <span
        className="player-tile-face"
        style={{ '--player-color': player.color, '--face-ink': isLightColor(player.color) ? '#3a322a' : '#ffffff' }}
        aria-hidden="true"
      >
      {cameraTrack ? (
        <video ref={videoRef} autoPlay muted={participant?.isLocal ?? false} playsInline />
      ) : (
        <span>{initials}</span>
      )}
    </span>
  );
}

function isLightColor(color) {
  const hex = String(color ?? '').replace('#', '');
  if (hex.length !== 6) return false;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.7;
}

function initialsOf(name) {
  const parts = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return parts.slice(0, 2).map((part) => part[0].toUpperCase()).join('');
}

function PlayerStrip({ players, game = null, playerView = null, stats = [], participantsByPlayerId = null, currentPlayerId = null, cardGains = null }) {
  if (!players?.length) return null;
  const source = playerView ?? game;
  return (
    <ol className="player-strip" aria-label="Players" data-testid="player-strip">
      {players.map((player) => {
        const viewPlayer = source?.players?.find((item) => item.id === player.id);
        const stat = stats.find((item) => item.playerId === player.id);
        const name = viewPlayer?.name ?? player.name ?? player.label;
        const points = stat?.victoryPoints ?? viewPlayer?.publicVictoryPoints ?? 0;
        const cards = stat?.cards ?? viewPlayer?.resourceCount ?? 0;
        const participant = participantsByPlayerId?.get?.(player.id) ?? null;
        const isCurrent = currentPlayerId === player.id;
        return (
          <li
            key={player.id}
            className={`player-tile${isCurrent ? ' is-current' : ''}`}
            style={{ '--player-color': player.color }}
            data-testid={`player-tile-${player.id}`}
            data-current={isCurrent ? 'true' : 'false'}
            aria-label={`${name}: ${points} victory points, ${cards} ${cards === 1 ? 'card' : 'cards'}`}
          >
            <Face player={player} participant={participant} initials={initialsOf(participant?.name || name)} />
            {cardGains?.byPlayer?.[player.id]?.total > 0 && (
              <span className="card-gain-badge is-subtle player-tile-gain" aria-hidden="true" data-testid={`player-tile-gain-${player.id}`}>
                +{cardGains.byPlayer[player.id].total}
              </span>
            )}
            <span className="player-tile-info">
              <span className="player-tile-name">{name}</span>
              <span className="player-tile-stats">
                <span className="player-tile-vp" title="Victory points"><b>VP</b>{points}</span>
                <span className="player-tile-cards" title="Resource cards" data-testid={`player-tile-cards-${player.id}`}><b>C</b>{cards}</span>
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export default PlayerStrip;
