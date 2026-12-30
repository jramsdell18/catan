import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import CatanScene from './components/CatanScene.jsx';
import GameControlPanel from './components/game/GameControlPanel.jsx';
import StartGameOverlay, { LOBBY_MODES } from './components/game/StartGameOverlay.jsx';
import SettingsMenu from './components/game/SettingsMenu.jsx';
import GameOverOverlay from './components/game/GameOverOverlay.jsx';
import AwardBanner from './components/game/AwardBanner.jsx';
import PlayerStrip from './components/game/PlayerStrip.jsx';
import {
  AWARD_BANNER_MS,
  CARD_GAIN_MS,
  detectAwardChanges,
  detectCardGains,
  isFreshVisualGame,
} from './game/visualEvents.js';
import { createRandomBoard } from './game/board.js';
import { getBotAction, getBotDelay } from './game/bots.js';
import { createToastsFromLog, MAX_TOASTS } from './game/toasts.js';
import { getTurnPrompt } from './game/turnPrompt.js';
import { getActivePlayers } from './game/pieces.js';
import {
  actionForTarget,
  describeAction,
  findRoadPlanToSettlement,
  getBuildAvailability,
  getEligibleRobberVictims,
  getInteractionMode,
  getLegalTargets,
  INTERACTION_MODES,
} from './game/interactions.js';
import {
  createBoardPorts,
  createRulesBoard,
  placementsFromGame,
  playerInventoriesFromGame,
  resourceHandsFromGame,
} from './game/rulesAdapter.js';
import { usePlayerView } from './game/usePlayerView.js';
import {
  canHostStart,
  canParticipantAct,
  canParticipantRequestAction,
  claimSeat,
  createLobbyState,
  isLobbyFull,
  resolveSeatClaim,
  getParticipantPlayerId,
  getParticipantRole,
  markParticipantConnected,
  markParticipantDisconnected,
  MULTIPLAYER_MESSAGE_TYPES,
  releaseSeat,
  ROOM_STATUS,
  getSeatAvailability,
  setLobbyPlayerCount,
  startLobbyGame,
} from './game/multiplayerRoom.js';
import { createBoardTopology } from './game/topology.js';
import { applyAction, createGame, getPlayerView, TERRAIN_RESOURCE } from './rules/index.js';
import LiveKitTableCall from './stream/LiveKitTableCall.jsx';

const DEFAULT_PLAYER_COUNT = 4;
const DATA_TOPIC = 'catan-game';
const HOST_HEARTBEAT_MS = 5000;
const HOST_TIMEOUT_MS = 16000;
const SIMULATOR_STEP_MS = 650;
const HELLO_RETRY_MS = 3000;

function describeClaimRejection(result, lobbyState) {
  const label = lobbyState?.seats.find((seat) => seat.playerId === result.playerId)?.label ?? 'That color';
  if (result.reason === 'taken') {
    return `${label} was just taken${result.takenBy ? ` by ${result.takenBy}` : ''}. Pick another color.`;
  }
  if (result.reason === 'started') return 'The game already started.';
  return 'That color is not available. Pick another color.';
}

function rollDie() {
  return 1 + Math.floor(Math.random() * 6);
}

function areDiceEqual(left, right) {
  return Boolean(
    Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => value === right[index]),
  );
}

function hasResources(resources, cost) {
  return Object.entries(cost).every(([resource, amount]) => (resources?.[resource] ?? 0) >= amount);
}

function getSimulatedTradeAcceptance(game, simulatedPlayerIds) {
  const offer = game?.tradeOffer;
  if (!offer || game.phase !== 'action') return null;

  const acceptor = game.players
    .filter((player) => simulatedPlayerIds.has(player.id))
    .filter((player) => player.id !== offer.fromPlayerId)
    .filter((player) => offer.toPlayerIds?.includes(player.id) && offer.responses?.[player.id] !== 'declined')
    .find((player) => hasResources(player.resources, offer.receive));
  return acceptor ? { type: 'acceptTrade', playerId: acceptor.id } : null;
}

function getSimulationAction({ game, topology, board, simulatedPlayerIds }) {
  if (!game || !simulatedPlayerIds.size || game.phase === 'gameOver') return null;

  const tradeAction = getSimulatedTradeAcceptance(game, simulatedPlayerIds);
  if (tradeAction) return tradeAction;

  return getBotAction({ game, topology, board, botPlayerIds: simulatedPlayerIds });
}

function App() {
  const [selectedPlayers, setSelectedPlayers] = useState(DEFAULT_PLAYER_COUNT);
  const [confirmedPlayers, setConfirmedPlayers] = useState(null);
  const [board, setBoard] = useState(() => createRandomBoard());
  const [cameraResetKey, setCameraResetKey] = useState(0);
  const [game, setGame] = useState(null);
  const [gameError, setGameError] = useState('');
  const [diceRoll, setDiceRoll] = useState(null);
  const [requestedMode, setRequestedMode] = useState(null);
  const [actionFeedback, setActionFeedback] = useState({ status: 'idle', message: '' });
  const [selectedRobberTileId, setSelectedRobberTileId] = useState(null);
  const [localParticipant, setLocalParticipant] = useState(null);
  const [lobbyState, setLobbyState] = useState(null);
  const [outboundMessage, setOutboundMessage] = useState(null);
  const [lastHostHeartbeatAt, setLastHostHeartbeatAt] = useState(Date.now());
  const [selectedRoadBuildingEdges, setSelectedRoadBuildingEdges] = useState([]);
  const [localTestMode, setLocalTestMode] = useState(false);
  const [simulateOpponents, setSimulateOpponents] = useState(false);
  const [soloBotMode, setSoloBotMode] = useState(false);
  const [queuedBotOffer, setQueuedBotOffer] = useState(null);
  const [toasts, setToasts] = useState([]);
  const toastLogLengthRef = useRef(0);
  // Visual feedback derived from synced state changes (awards, card gains).
  const previousVisualGameRef = useRef(null);
  const [awardQueue, setAwardQueue] = useState([]);
  const [cardGains, setCardGains] = useState(null);
  // Join flow: a guest's color request waits for the host's answer.
  const [pendingClaim, setPendingClaim] = useState(null);
  const [claimNotice, setClaimNotice] = useState('');
  const [lobbyFull, setLobbyFull] = useState(false);
  const [leaveSignal, setLeaveSignal] = useState(0);
  // DEV test hooks: pretend to be connected to a room and record outgoing messages.
  const simulatedConnectionRef = useRef(false);
  const outboundLogRef = useRef([]);
  const [callControls, setCallControls] = useState(null);
  const [videoParticipants, setVideoParticipants] = useState(null);

  const activePlayerCount = confirmedPlayers ?? selectedPlayers;
  const activePlayers = useMemo(() => getActivePlayers(activePlayerCount), [activePlayerCount]);
  const topology = useMemo(() => createBoardTopology(board.hexes), [board.hexes]);
  const ports = useMemo(() => createBoardPorts(topology, board.seed), [board.seed, topology]);
  const placements = useMemo(() => placementsFromGame(game), [game]);
  const currentPlayer = activePlayers.find((player) => player.id === game?.currentPlayerId) ?? null;
  const isLocalTestMode = import.meta.env.DEV && localTestMode;
  // Solo bot mode is available in every build: one human (seat 1) plays against
  // test-only bots, and the rules run in this browser like local test mode.
  const isSoloBotMode = soloBotMode;
  const isLocalMode = isLocalTestMode || isSoloBotMode;
  const soloHumanPlayerId = isSoloBotMode ? activePlayers[0]?.id ?? null : null;
  const botPlayerIds = useMemo(
    () => new Set(isSoloBotMode ? activePlayers.slice(1).map((player) => player.id) : []),
    [activePlayers, isSoloBotMode],
  );
  const isLiveRoomConnected = Boolean(localParticipant?.connected);
  const isHost = Boolean(
    isLocalMode || (
      isLiveRoomConnected &&
        lobbyState?.room.hostParticipantId === localParticipant?.participantId
    ),
  );
  const viewerId = isSoloBotMode
    ? soloHumanPlayerId
    : isLocalTestMode
    ? game?.currentPlayerId ?? null
    : getParticipantPlayerId(lobbyState, localParticipant?.participantId);
  const simulatorHumanPlayerId = isLocalTestMode
    ? activePlayers[0]?.id ?? null
    : viewerId ?? activePlayers[0]?.id ?? null;
  const simulatedPlayerIds = useMemo(
    () => new Set(activePlayers.map((player) => player.id).filter((playerId) => playerId !== simulatorHumanPlayerId)),
    [activePlayers, simulatorHumanPlayerId],
  );
  const viewerRole = isLocalMode
    ? 'host'
    : getParticipantRole(lobbyState, localParticipant?.participantId);
  const isViewerTurn = isSoloBotMode
    ? Boolean(game && game.currentPlayerId === soloHumanPlayerId)
    : isLocalTestMode
    ? Boolean(game)
    : canParticipantAct({ lobbyState, participantId: localParticipant?.participantId, game });
  const canStartGame = isLocalMode
    ? Boolean(confirmedPlayers)
    : canHostStart(lobbyState, localParticipant?.participantId);
  const playerView = usePlayerView(game, viewerId);
  // Local single-browser play keeps shared-device discard/trade UX.
  // Live multiplayer rooms always use seat-scoped privacy.
  // Solo bot mode keeps the human's hand private from the bot seats.
  const sharedDeviceMode = isLocalTestMode || (!isSoloBotMode && !isLiveRoomConnected);
  const resourceHands = useMemo(
    () => resourceHandsFromGame(game, activePlayers, playerView),
    [activePlayers, game, playerView],
  );
  const playerStats = useMemo(() => activePlayers.map((player) => {
    const viewPlayer = playerView?.players.find((item) => item.id === player.id);
    const fullPlayer = game?.players.find((item) => item.id === player.id);
    const hand = resourceHands.find((item) => item.playerId === player.id);
    const resourceCount = viewPlayer?.resourceCount ?? hand?.cards.length ?? 0;
    const victoryPoints = viewPlayer?.isSelf && typeof viewPlayer.privateVictoryPoints === 'number'
      ? viewPlayer.privateVictoryPoints
      : viewPlayer?.publicVictoryPoints ?? 0;

    return {
      playerId: player.id,
      cards: resourceCount,
      victoryPoints,
      developmentCards: viewPlayer?.developmentCardCount ?? fullPlayer?.developmentCards?.length ?? 0,
    };
  }), [activePlayers, game, playerView, resourceHands]);
  const playerInventories = useMemo(
    () => playerInventoriesFromGame(game, activePlayers),
    [activePlayers, game],
  );
  const diceTotal = game?.dice ? game.dice[0] + game.dice[1] : null;
  const interactionMode = isViewerTurn ? getInteractionMode(game, requestedMode) : null;
  const eligibleRobberVictims = useMemo(
    () => selectedRobberTileId ? getEligibleRobberVictims(game, selectedRobberTileId) : [],
    [game, selectedRobberTileId],
  );
  const buildTargets = useMemo(() => ({
    road: getLegalTargets(game, topology, board, INTERACTION_MODES.PLACE_ROAD).edges,
    settlement: getLegalTargets(game, topology, board, INTERACTION_MODES.PLACE_SETTLEMENT).intersections,
    city: getLegalTargets(game, topology, board, INTERACTION_MODES.BUILD_CITY).intersections,
  }), [board, game, topology]);
  const buildAvailability = useMemo(() => getBuildAvailability(game, {
    road: buildTargets.road.length,
    settlement: buildTargets.settlement.length,
    city: buildTargets.city.length,
  }), [buildTargets, game]);
  const productionCandidates = useMemo(() => game ? Object.values(game.board.tiles)
    .filter((tile) => tile.number && tile.id !== game.board.robberTileId)
    .filter((tile) => tile.intersections.some((id) => game.board.intersections[id].building))
    .map((tile) => ({ tileId: tile.id, total: tile.number, resource: TERRAIN_RESOURCE[tile.terrain] })) : [], [game]);
  const productionTileIds = useMemo(
    () => game?.lastProduction?.tiles
      .filter((tile) => tile.distributed && tile.demand > 0)
      .map((tile) => tile.tileId) ?? [],
    [game?.lastProduction],
  );

  const viewerMustDiscard = Boolean(
    game?.phase === 'discard' && viewerId && game.pendingDiscards?.[viewerId] && !sharedDeviceMode,
  );
  const playerMessage = useMemo(() => {
    if (!isLocalMode && lobbyState?.room.status === ROOM_STATUS.HOST_DISCONNECTED) {
      return 'Host disconnected. The room is read-only until a new game is hosted.';
    }
    if (!game) return '';
    const currentName = game.players.find((player) => player.id === game.currentPlayerId)?.name
      ?? currentPlayer?.label ?? 'Current player';
    return getTurnPrompt({
      game,
      currentPlayerName: currentName,
      isViewerTurn,
      sharedDevice: isLocalTestMode,
      requestedMode,
      viewerMustDiscard,
      robberTileSelected: Boolean(selectedRobberTileId),
    });
  }, [
    currentPlayer, game, isLocalMode, isLocalTestMode, isViewerTurn, lobbyState?.room.status,
    requestedMode, selectedRobberTileId, viewerMustDiscard,
  ]);

  const legalTargets = useMemo(
    () => {
      if (interactionMode !== INTERACTION_MODES.ROAD_BUILDING || selectedRoadBuildingEdges.length === 0) {
        return getLegalTargets(game, topology, board, interactionMode);
      }
      const preview = structuredClone(game);
      selectedRoadBuildingEdges.forEach((edgeId) => { preview.board.edges[edgeId].road = game.currentPlayerId; });
      return getLegalTargets(preview, topology, board, interactionMode);
    },
    [board, game, interactionMode, selectedRoadBuildingEdges, topology],
  );
  const placementOptions = useMemo(() => ({
    settlements: legalTargets.intersections,
    roads: legalTargets.edges,
  }), [legalTargets]);

  const sendRoomMessage = useCallback((type, payload = {}, participant = localParticipant) => {
    if (!participant?.connected) return;
    const message = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      topic: DATA_TOPIC,
      type,
      from: participant.participantId,
      payload,
    };
    if (import.meta.env.DEV) outboundLogRef.current = [...outboundLogRef.current, message].slice(-50);
    setOutboundMessage(message);
  }, [localParticipant]);

  const broadcastLobbyState = useCallback((nextLobbyState) => {
    sendRoomMessage(MULTIPLAYER_MESSAGE_TYPES.LOBBY_STATE, {
      lobbyState: nextLobbyState,
      board,
    });
  }, [board, sendRoomMessage]);

  const broadcastGameSnapshot = useCallback((nextGame, nextLobbyState = lobbyState) => {
    sendRoomMessage(MULTIPLAYER_MESSAGE_TYPES.GAME_SNAPSHOT, {
      game: nextGame,
      lobbyState: nextLobbyState,
      board,
    });
  }, [board, lobbyState, sendRoomMessage]);

  const animateDice = useCallback((values) => {
    if (!Array.isArray(values)) return;
    setDiceRoll((current) => ({ values, rollId: (current?.rollId ?? 0) + 1 }));
  }, []);

  const dispatchLocal = useCallback((action, options = {}) => {
    setActionFeedback({ status: 'pending', message: `Applying: ${describeAction(action.type)}...` });
    setGame((current) => {
      if (!current) {
        setActionFeedback({ status: 'error', message: 'Start a game before choosing an action.' });
        return current;
      }
      try {
        const next = applyAction(current, action);
        setGameError('');
        setActionFeedback({
          status: 'success',
          message: options.actorLabel
            ? `${options.actorLabel} ${describeAction(action.type)}.`
            : `Success: ${describeAction(action.type)}.`,
        });
        setRequestedMode(null);
        if (action.type === 'moveRobber') setSelectedRobberTileId(null);
        if (action.type === 'playDevelopment') setSelectedRoadBuildingEdges([]);
        if (action.type === 'rollDice') animateDice(next.dice);
        if (options.broadcast) {
          broadcastGameSnapshot(next);
        }
        return next;
      } catch (error) {
        setGameError(error.message);
        setActionFeedback({ status: 'error', message: error.message });
        return current;
      }
    });
  }, [animateDice, broadcastGameSnapshot]);

  const requestOrDispatch = useCallback((action) => {
    // In solo bot mode the human may discard while a bot's roll is being resolved.
    const isSoloDiscard = isSoloBotMode && action.type === 'discard' && action.playerId === soloHumanPlayerId;
    // Trade recipients answer offers on their own screen, outside their turn.
    const isTradeResponse = (action.type === 'acceptTrade' || action.type === 'rejectTrade') &&
      action.playerId === viewerId && Boolean(game?.tradeOffer?.toPlayerIds?.includes(viewerId));
    if (!isViewerTurn && !isSoloDiscard && !isTradeResponse) {
      setGameError('It is not your turn.');
      setActionFeedback({ status: 'error', message: 'It is not your turn.' });
      return;
    }

    if (isLocalMode) {
      dispatchLocal(action);
      return;
    }

    if (isHost) {
      dispatchLocal(action, { broadcast: true });
      return;
    }

    if (!isLiveRoomConnected) {
      setGameError('Join the table call before playing.');
      setActionFeedback({ status: 'error', message: 'Join the table call before playing.' });
      return;
    }

    sendRoomMessage(MULTIPLAYER_MESSAGE_TYPES.ACTION_REQUEST, { action });
    setActionFeedback({ status: 'pending', message: `Requested: ${describeAction(action.type)}.` });
  }, [
    dispatchLocal, game?.tradeOffer, isHost, isLiveRoomConnected, isLocalMode, isSoloBotMode, isViewerTurn,
    sendRoomMessage, soloHumanPlayerId, viewerId,
  ]);

  const cancelInteraction = useCallback(() => {
    setRequestedMode(null);
    setSelectedRobberTileId(null);
    setSelectedRoadBuildingEdges([]);
    setGameError('');
    setActionFeedback({ status: 'idle', message: 'Action cancelled.' });
  }, []);

  function resetTransientState(message = '') {
    setGameError('');
    setDiceRoll(null);
    setRequestedMode(null);
    setSelectedRobberTileId(null);
    setSelectedRoadBuildingEdges([]);
    setActionFeedback({ status: 'idle', message });
  }

  function resetSyncedActionState(message = '') {
    setGameError('');
    setRequestedMode(null);
    setSelectedRobberTileId(null);
    setSelectedRoadBuildingEdges([]);
    setActionFeedback({ status: 'idle', message });
  }

  function handleSelectPlayerCount(count) {
    setSelectedPlayers(count);
    if (isLocalMode) {
      setConfirmedPlayers(count);
      setGame(null);
      return;
    }
    if (!isHost || !lobbyState) return;
    setConfirmedPlayers(count);
    setGame(null);
    setLobbyState((current) => {
      if (!current) return current;
      const next = setLobbyPlayerCount(current, getActivePlayers(count), count);
      broadcastLobbyState(next);
      return next;
    });
    resetTransientState();
  }

  function handleEnableLocalTestMode() {
    if (!import.meta.env.DEV) return;
    setSoloBotMode(false);
    setLocalTestMode(true);
    setLocalParticipant(null);
    setLobbyState(null);
    setSelectedPlayers(3);
    setConfirmedPlayers(3);
    setGame(null);
    resetTransientState('Local test mode enabled.');
  }

  function handleEnableSoloBotMode() {
    setSoloBotMode(true);
    setLocalTestMode(false);
    setSimulateOpponents(false);
    setLocalParticipant(null);
    setLobbyState(null);
    setConfirmedPlayers(selectedPlayers);
    setGame(null);
    resetTransientState('Solo test mode: you play Red and the other seats are bots.');
  }

  function handleExitSoloBotMode() {
    setSoloBotMode(false);
    setConfirmedPlayers(null);
    setGame(null);
    resetTransientState('Solo test mode off.');
  }

  function createGameFor(players, solo) {
    return createGame({
      board: createRulesBoard(board, topology, ports),
      players: players.map((player) => ({
        ...player,
        name: solo && player.id !== players[0].id ? `${player.label} (bot)` : player.label,
      })),
    });
  }

  // Settings gear: turn bots on and start straight away.
  function handleStartSoloGame() {
    const count = selectedPlayers;
    setSoloBotMode(true);
    setLocalTestMode(false);
    setSimulateOpponents(false);
    setLocalParticipant(null);
    setLobbyState(null);
    setLobbyFull(false);
    setConfirmedPlayers(count);
    setGame(createGameFor(getActivePlayers(count), true));
    resetTransientState('Solo game started.');
  }

  function handleToggleBots(enabled) {
    if (enabled) {
      if (!isSoloBotMode) handleEnableSoloBotMode();
      return;
    }
    if (game && !window.confirm('Turn bots off? This ends the solo game.')) return;
    handleExitSoloBotMode();
  }

  function handleStartGame() {
    if (!confirmedPlayers) return;
    if (game ? !isHost : !canStartGame) {
      const message = game
        ? 'Only the room host can restart the game.'
        : 'The host can start after every selected player seat is claimed.';
      setGameError(message);
      setActionFeedback({
        status: 'error',
        message,
      });
      return;
    }

    const nextGame = createGameFor(getActivePlayers(confirmedPlayers), isSoloBotMode);
    const nextLobbyState = lobbyState ? startLobbyGame(lobbyState) : lobbyState;
    setGame(nextGame);
    if (nextLobbyState) setLobbyState(nextLobbyState);
    sendRoomMessage(MULTIPLAYER_MESSAGE_TYPES.GAME_START, { lobbyState: nextLobbyState, game: nextGame, board });
    resetTransientState('Game started.');
  }

  function handleRestartGame() {
    if (game && !window.confirm('Restart this game on the same board? All progress will be lost.')) return;
    handleStartGame();
  }

  function handleNewGame() {
    if (game && !window.confirm('Start a new game? All progress will be lost.')) return;
    setGame(null);
    setConfirmedPlayers(isSoloBotMode ? DEFAULT_PLAYER_COUNT : null);
    setSelectedPlayers(DEFAULT_PLAYER_COUNT);
    setBoard(createRandomBoard());
    resetTransientState('Choose players for a new game.');
  }

  function handleRollDice() {
    if (game?.phase !== 'roll' || !isViewerTurn) return;
    const dice = [rollDie(), rollDie()];
    requestOrDispatch({ type: 'rollDice', playerId: game.currentPlayerId, dice });
  }

  function handleChosenDice(dice) {
    if (game?.phase !== 'roll') return;
    requestOrDispatch({ type: 'rollDice', playerId: game.currentPlayerId, dice });
  }

  function handleLoadTestBoard(seed) {
    if (!Number.isFinite(seed)) return;
    if (game && !window.confirm('Load this test board? Current game progress will be lost.')) return;
    setBoard(createRandomBoard(seed));
    setGame(null);
    resetTransientState(`Loaded deterministic board ${seed}.`);
  }

  const handleSelectTarget = useCallback((targetId) => {
    if (!game || !interactionMode || !isViewerTurn) return;
    if (interactionMode === INTERACTION_MODES.MOVE_ROBBER) {
      const victims = getEligibleRobberVictims(game, targetId);
      if (victims.length > 0) {
        setSelectedRobberTileId(targetId);
        setActionFeedback({ status: 'idle', message: 'Choose an adjacent player to rob.' });
        return;
      }
    }
    if (interactionMode === INTERACTION_MODES.ROAD_BUILDING) {
      const nextEdges = [...selectedRoadBuildingEdges, targetId];
      const roadsRemaining = game.players.find((player) => player.id === game.currentPlayerId).pieces.roads;
      if (nextEdges.length >= Math.min(2, roadsRemaining)) {
        requestOrDispatch({
          type: 'playDevelopment',
          playerId: game.currentPlayerId,
          card: 'roadBuilding',
          edgeIds: nextEdges,
        });
      } else {
        setSelectedRoadBuildingEdges(nextEdges);
        setActionFeedback({ status: 'idle', message: 'Select a second road or finish with one.' });
      }
      return;
    }
    const action = actionForTarget(interactionMode, game, targetId);
    if (action) requestOrDispatch(action);
  }, [game, interactionMode, isViewerTurn, requestOrDispatch, selectedRoadBuildingEdges]);
  const handlePlaceSettlement = useCallback((vertexId) => handleSelectTarget(vertexId), [handleSelectTarget]);
  const handlePlaceRoad = useCallback((edgeId) => handleSelectTarget(edgeId), [handleSelectTarget]);

  const handleClaimSeat = useCallback((playerId) => {
    if (!localParticipant?.connected || !lobbyState || lobbyState.room.status !== ROOM_STATUS.LOBBY) return;
    setClaimNotice('');

    if (isHost) {
      const { lobbyState: next, result } = resolveSeatClaim(lobbyState, {
        playerId,
        participantId: localParticipant.participantId,
        displayName: localParticipant.displayName,
      });
      if (!result.ok) {
        setClaimNotice(describeClaimRejection(result, lobbyState));
        return;
      }
      setLobbyState(next);
      broadcastLobbyState(next);
      return;
    }

    // Guests only request a color; the host is authoritative and answers with CLAIM_RESULT.
    setPendingClaim({ playerId, at: Date.now() });
    sendRoomMessage(MULTIPLAYER_MESSAGE_TYPES.CLAIM_SEAT, {
      playerId,
      participantId: localParticipant.participantId,
      displayName: localParticipant.displayName,
    });
  }, [broadcastLobbyState, isHost, lobbyState, localParticipant, sendRoomMessage]);

  const handleLocalParticipantChange = useCallback((participant) => {
    if (simulatedConnectionRef.current) return;
    setLocalParticipant((current) => {
      if (
        current?.connected === participant.connected &&
        current?.participantId === participant.participantId &&
        current?.displayName === participant.displayName &&
        current?.playerId === participant.playerId &&
        current?.roomName === participant.roomName &&
        current?.isRoomCreator === participant.isRoomCreator
      ) {
        return current;
      }
      return participant;
    });
    if (!participant.connected) return;

    if (participant.isRoomCreator) {
      setLobbyState((current) => {
        if (current) return current;
        const initial = createLobbyState({
          roomName: participant.roomName,
          hostParticipantId: participant.participantId,
          players: activePlayers,
          playerCount: selectedPlayers,
        });
        // The host starts on the first color and can switch in the lobby.
        return claimSeat(initial, {
          playerId: participant.playerId ?? activePlayers[0]?.id,
          participantId: participant.participantId,
          displayName: participant.displayName,
        });
      });
      setConfirmedPlayers((current) => current ?? selectedPlayers);
      return;
    }

    // Guests announce themselves and then pick a color in the lobby; no seat is claimed yet.
    sendRoomMessage(MULTIPLAYER_MESSAGE_TYPES.HELLO, {
      participantId: participant.participantId,
      displayName: participant.displayName,
    }, participant);
  }, [activePlayers, selectedPlayers, sendRoomMessage]);

  const handleParticipantPresenceChange = useCallback((participants) => {
    if (!isHost || !lobbyState) return;
    const connectedIds = new Set(participants.map((participant) => participant.identity));
    setLobbyState((current) => {
      if (!current) return current;
      let next = current;
      current.seats.forEach((seat) => {
        if (seat.claimedBy && !connectedIds.has(seat.claimedBy)) {
          next = markParticipantDisconnected(next, seat.claimedBy);
        }
      });
      if (next !== current) broadcastLobbyState(next);
      return next;
    });
  }, [broadcastLobbyState, isHost, lobbyState]);

  const handleDataMessage = useCallback((message, sender) => {
    const payload = message.payload ?? {};

    if (message.type === MULTIPLAYER_MESSAGE_TYPES.LOBBY_STATE && !isHost) {
      if (!lobbyState || payload.lobbyState?.version >= lobbyState.version) {
        setLobbyState(payload.lobbyState);
        setConfirmedPlayers(payload.lobbyState?.room.playerCount ?? null);
        setSelectedPlayers(payload.lobbyState?.room.playerCount ?? DEFAULT_PLAYER_COUNT);
        if (payload.board) setBoard(payload.board);
      }
      return;
    }

    if (
      (message.type === MULTIPLAYER_MESSAGE_TYPES.GAME_START ||
        message.type === MULTIPLAYER_MESSAGE_TYPES.GAME_SNAPSHOT) &&
      !isHost
    ) {
      if (payload.lobbyState) {
        setLobbyState(payload.lobbyState);
        setConfirmedPlayers(payload.lobbyState.room.playerCount);
        setSelectedPlayers(payload.lobbyState.room.playerCount);
      }
      if (payload.board) {
        setBoard(payload.board);
      }
      if (payload.game) {
        if (Array.isArray(payload.game.dice) && !areDiceEqual(payload.game.dice, game?.dice)) {
          animateDice(payload.game.dice);
        }
        setGame(payload.game);
      }
      resetSyncedActionState('Synced with host.');
      return;
    }

    if (message.type === MULTIPLAYER_MESSAGE_TYPES.HOST_HEARTBEAT && !isHost) {
      setLastHostHeartbeatAt(Date.now());
      return;
    }

    if (message.type === MULTIPLAYER_MESSAGE_TYPES.CLAIM_RESULT && !isHost) {
      if (payload.to && payload.to !== localParticipant?.participantId) return;
      setPendingClaim(null);
      if (payload.ok) {
        setClaimNotice('');
      } else if (payload.reason === 'full') {
        setLobbyFull(true);
      } else {
        setClaimNotice(describeClaimRejection(payload, lobbyState));
      }
      return;
    }

    if (message.type === MULTIPLAYER_MESSAGE_TYPES.ACTION_REJECTED && !isHost) {
      if (payload.to && payload.to !== localParticipant?.participantId) return;
      setGameError(payload.error || 'Action rejected by host.');
      setActionFeedback({ status: 'error', message: payload.error || 'Action rejected by host.' });
      return;
    }

    if (!isHost || !lobbyState) return;

    if (message.type === MULTIPLAYER_MESSAGE_TYPES.HELLO) {
      const next = markParticipantConnected(lobbyState, {
        participantId: payload.participantId || sender.participantId,
        displayName: payload.displayName || sender.displayName,
      });
      setLobbyState(next);
      broadcastLobbyState(next);
      if (game) broadcastGameSnapshot(game, next);
      return;
    }

    if (message.type === MULTIPLAYER_MESSAGE_TYPES.CLAIM_SEAT) {
      // Claims are applied in arrival order, so the first of two racing claims wins.
      const participantId = sender.participantId || payload.participantId;
      const { lobbyState: next, result } = resolveSeatClaim(lobbyState, {
        playerId: payload.playerId,
        participantId,
        displayName: payload.displayName || sender.displayName,
      });
      if (result.ok) {
        setLobbyState(next);
        broadcastLobbyState(next);
      }
      sendRoomMessage(MULTIPLAYER_MESSAGE_TYPES.CLAIM_RESULT, { to: participantId, ...result });
      return;
    }

    if (message.type === MULTIPLAYER_MESSAGE_TYPES.RELEASE_SEAT) {
      const next = releaseSeat(lobbyState, payload.participantId || sender.participantId);
      setLobbyState(next);
      broadcastLobbyState(next);
      return;
    }

    if (message.type === MULTIPLAYER_MESSAGE_TYPES.ACTION_REQUEST) {
      const action = payload.action;
      const playerId = getParticipantPlayerId(lobbyState, sender.participantId);
      if (!canParticipantRequestAction({
        lobbyState,
        participantId: sender.participantId,
        game,
        action,
      })) {
        sendRoomMessage(MULTIPLAYER_MESSAGE_TYPES.ACTION_REJECTED, {
          to: sender.participantId,
          error: 'You cannot perform that action right now.',
        });
        return;
      }
      dispatchLocal(action, { broadcast: true });
    }
  }, [
    animateDice,
    broadcastGameSnapshot,
    broadcastLobbyState,
    dispatchLocal,
    game,
    isHost,
    lobbyState,
    localParticipant?.participantId,
    sendRoomMessage,
  ]);

  // Host: publish the lobby as soon as it connects, for guests who arrived first.
  const hostAnnouncedRef = useRef(false);
  useEffect(() => {
    if (!isHost || !isLiveRoomConnected || !lobbyState || isLocalMode) {
      hostAnnouncedRef.current = false;
      return;
    }
    if (hostAnnouncedRef.current) return;
    hostAnnouncedRef.current = true;
    broadcastLobbyState(lobbyState);
  }, [broadcastLobbyState, isHost, isLiveRoomConnected, isLocalMode, lobbyState]);

  // Guest: keep saying hello until the host's lobby arrives.
  useEffect(() => {
    if (isHost || isLocalMode || !isLiveRoomConnected || lobbyState) return undefined;
    const interval = window.setInterval(() => {
      sendRoomMessage(MULTIPLAYER_MESSAGE_TYPES.HELLO, {
        participantId: localParticipant?.participantId,
        displayName: localParticipant?.displayName,
      });
    }, HELLO_RETRY_MS);
    return () => window.clearInterval(interval);
  }, [isHost, isLiveRoomConnected, isLocalMode, lobbyState, localParticipant, sendRoomMessage]);

  // Guest: a full lobby means no color to pick, so leave the call and say so.
  useEffect(() => {
    if (isHost || isLocalMode || !isLiveRoomConnected || !lobbyState) return;
    if (isLobbyFull(lobbyState, localParticipant?.participantId)) {
      setLobbyFull(true);
      setPendingClaim(null);
    }
  }, [isHost, isLiveRoomConnected, isLocalMode, lobbyState, localParticipant?.participantId]);

  useEffect(() => {
    if (!lobbyFull) return;
    setLeaveSignal((value) => value + 1);
    if (simulatedConnectionRef.current) {
      setLocalParticipant((current) => (current ? { ...current, connected: false } : current));
    }
  }, [lobbyFull]);

  // Guest: when the lobby shows the requested color went to someone else, ask to pick again.
  useEffect(() => {
    if (!pendingClaim || !lobbyState) return;
    const seat = lobbyState.seats.find((item) => item.playerId === pendingClaim.playerId);
    if (!seat) return;
    if (seat.claimedBy === localParticipant?.participantId) {
      setPendingClaim(null);
      setClaimNotice('');
    } else if (seat.claimedBy && seat.connected) {
      setPendingClaim(null);
      setClaimNotice(describeClaimRejection({
        playerId: seat.playerId, reason: 'taken', takenBy: seat.displayName,
      }, lobbyState));
    }
  }, [lobbyState, localParticipant?.participantId, pendingClaim]);

  const handleRetryJoin = useCallback(() => {
    setLobbyFull(false);
    setLobbyState(null);
    setClaimNotice('');
    setPendingClaim(null);
    simulatedConnectionRef.current = false;
    setLocalParticipant((current) => (current ? { ...current, connected: false } : current));
  }, []);

  useEffect(() => {
    if (!isHost || !isLiveRoomConnected) return undefined;
    const interval = window.setInterval(() => {
      sendRoomMessage(MULTIPLAYER_MESSAGE_TYPES.HOST_HEARTBEAT, {});
    }, HOST_HEARTBEAT_MS);
    return () => window.clearInterval(interval);
  }, [isHost, isLiveRoomConnected, sendRoomMessage]);

  useEffect(() => {
    if (isHost || !isLiveRoomConnected || !lobbyState || lobbyState.room.status !== ROOM_STATUS.ACTIVE) {
      return undefined;
    }
    const interval = window.setInterval(() => {
      if (Date.now() - lastHostHeartbeatAt > HOST_TIMEOUT_MS) {
        setLobbyState((current) =>
          current
            ? { ...current, room: { ...current.room, status: ROOM_STATUS.HOST_DISCONNECTED } }
            : current,
        );
      }
    }, 2000);
    return () => window.clearInterval(interval);
  }, [isHost, isLiveRoomConnected, lastHostHeartbeatAt, lobbyState]);

  // Toasts come from new rules-log entries, so every client and every bot turn produces them.
  useEffect(() => {
    const previous = toastLogLengthRef.current;
    const length = game?.log.length ?? 0;
    toastLogLengthRef.current = length;
    const next = createToastsFromLog(game, previous);
    if (next.length) setToasts((current) => [...current, ...next].slice(-MAX_TOASTS));
  }, [game]);

  // Awards and card gains: compare with the previous synced state so every client
  // (host, guests, solo bots) plays the same animations when the state arrives.
  // Timers persist across unrelated state changes: a later move without card gains
  // must not cancel a pending animation or leave the +N badges on screen.
  const cardGainTimersRef = useRef([]);
  useEffect(() => () => {
    cardGainTimersRef.current.forEach((timer) => window.clearTimeout(timer));
    cardGainTimersRef.current = [];
  }, []);
  useEffect(() => {
    const clearGainTimers = () => {
      cardGainTimersRef.current.forEach((timer) => window.clearTimeout(timer));
      cardGainTimersRef.current = [];
    };
    const previous = previousVisualGameRef.current;
    previousVisualGameRef.current = game;
    if (!game) {
      clearGainTimers();
      setAwardQueue([]);
      setCardGains(null);
      return;
    }
    const awards = detectAwardChanges(previous, game);
    if (awards.length) setAwardQueue((current) => [...current, ...awards].slice(-4));
    const gains = detectCardGains(previous, game, viewerId);
    if (!gains) {
      if (previous && isFreshVisualGame(previous, game)) {
        clearGainTimers();
        setCardGains(null);
      }
      return;
    }
    clearGainTimers();
    // After a roll, wait for the dice to land before showing the cards arriving.
    const delay = gains.cause === 'rollDice' ? 850 : 0;
    const showTimer = window.setTimeout(() => setCardGains(gains), delay);
    const hideTimer = window.setTimeout(() => {
      setCardGains((current) => (current === gains ? null : current));
    }, delay + CARD_GAIN_MS);
    cardGainTimersRef.current = [showTimer, hideTimer];
  }, [game, viewerId]);

  const currentAward = awardQueue[0] ?? null;
  useEffect(() => {
    if (!currentAward) return undefined;
    const timer = window.setTimeout(() => {
      setAwardQueue((current) => (current[0]?.id === currentAward.id ? current.slice(1) : current));
    }, AWARD_BANNER_MS);
    return () => window.clearTimeout(timer);
  }, [currentAward]);

  const dismissToast = useCallback((id) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  useEffect(() => {
    if (!isSoloBotMode || !game) return undefined;
    // Dev test hook: a bot proposes a queued trade to the human during its action phase.
    if (
      queuedBotOffer && game.phase === 'action' && botPlayerIds.has(game.currentPlayerId) && !game.tradeOffer
    ) {
      const offerAction = {
        type: 'offerTrade',
        playerId: game.currentPlayerId,
        toPlayerIds: [soloHumanPlayerId],
        give: queuedBotOffer.give,
        receive: queuedBotOffer.receive,
      };
      setQueuedBotOffer(null);
      const actorLabel = game.players.find((player) => player.id === game.currentPlayerId)?.name;
      dispatchLocal(offerAction, { actorLabel });
      return undefined;
    }
    const action = getBotAction({ game, topology, board, botPlayerIds });
    if (!action) return undefined;
    const actorLabel = game.players.find((player) => player.id === action.playerId)?.name;

    // A short pause lets the human see each bot move before the next one.
    const timeout = window.setTimeout(() => {
      dispatchLocal(action, { actorLabel });
    }, getBotDelay());

    return () => window.clearTimeout(timeout);
  }, [board, botPlayerIds, dispatchLocal, game, isSoloBotMode, queuedBotOffer, soloHumanPlayerId, topology]);

  useEffect(() => {
    if (!import.meta.env.DEV || !simulateOpponents || !game || isSoloBotMode) return undefined;
    if (!isLocalTestMode && !isHost) return undefined;

    const action = getSimulationAction({
      game,
      topology,
      board,
      simulatedPlayerIds,
    });
    if (!action) return undefined;

    const timeout = window.setTimeout(() => {
      dispatchLocal(action, { broadcast: !isLocalTestMode && isHost });
    }, SIMULATOR_STEP_MS);

    return () => window.clearTimeout(timeout);
  }, [
    board,
    dispatchLocal,
    game,
    isHost,
    isLocalTestMode,
    isSoloBotMode,
    simulateOpponents,
    simulatedPlayerIds,
    topology,
  ]);

  useEffect(() => {
    if (!import.meta.env.DEV) return undefined;
    window.__CATAN_TEST_API = {
      getState: () => ({
        confirmedPlayers,
        boardSeed: board.seed,
        phase: game?.phase ?? null,
        currentPlayerId: game?.currentPlayerId ?? null,
        setupSettlementId: game?.setupSettlementId ?? null,
        settlementOptions: placementOptions.settlements.map((vertex) => vertex.id),
        roadOptions: placementOptions.roads.map((edge) => edge.id),
        hexOptions: legalTargets.hexes.map((hex) => hex.hexId),
        selectedRobberTileId,
        selectedRoadBuildingEdges: [...selectedRoadBuildingEdges],
        eligibleRobberVictims: eligibleRobberVictims.map((player) => player.id),
        robberOptions: legalTargets.hexes.map((hex) => ({
          tileId: hex.hexId,
          victimIds: getEligibleRobberVictims(game, hex.hexId).map((player) => player.id),
        })),
        robberTileId: game?.board.robberTileId ?? null,
        productionCandidates,
        lastProduction: game?.lastProduction ?? null,
        lastRobbery: game?.lastRobbery ?? null,
        developmentDeckCount: game?.developmentDeck.length ?? 0,
        developmentCards: game
          ? Object.fromEntries(game.players.map((player) => [player.id, player.developmentCards.map((card) => ({ ...card }))]))
          : null,
        playedDevelopmentThisTurn: game?.playedDevelopmentThisTurn ?? false,
        winnerId: game?.winnerId ?? null,
        longestRoadPlayerId: game?.longestRoadPlayerId ?? null,
        largestArmyPlayerId: game?.largestArmyPlayerId ?? null,
        settlementCount: placements.settlements.length,
        roadCount: placements.roads.length,
        cityCount: placements.cities.length,
        inventories: Object.fromEntries(playerInventories.map((inventory) => [inventory.playerId, { ...inventory }])),
        buildAvailability,
        settlementRoadPlan: findRoadPlanToSettlement(game, topology),
        dice: game?.dice ?? null,
        error: gameError || null,
        interactionMode,
        feedback: { ...actionFeedback },
        logLength: game?.log.length ?? 0,
        viewerId,
        viewerRole,
        isViewerTurn,
        localTestMode: isLocalTestMode,
        soloBotMode: isSoloBotMode,
        botPlayerIds: [...botPlayerIds],
        tradeOffer: game?.tradeOffer ?? null,
        lastTrade: game?.lastTrade ?? null,
        toasts: toasts.map((toast) => toast.message),
        simulateOpponents,
        lobbyState,
        lobbyFull,
        pendingClaim,
        claimNotice,
        seatAvailability: getSeatAvailability(lobbyState, localParticipant?.participantId).map((seat) => ({ playerId: seat.playerId, status: seat.status })),
        resources: game
          ? Object.fromEntries(game.players.map((player) => [player.id, { ...player.resources }]))
          : null,
        playerView: (() => {
          try {
            if (!game?.currentPlayerId) return null;
            const view = getPlayerView(game, game.currentPlayerId);
            return {
              viewerId: view.viewerId,
              players: view.players.map((player) => ({
                id: player.id,
                isSelf: player.isSelf,
                resourceCount: player.resourceCount,
                developmentCardCount: player.developmentCardCount,
                hasResourceBreakdown: player.resources != null,
                hasDevCards: player.developmentCards != null,
                publicVictoryPoints: player.publicVictoryPoints,
                privateVictoryPoints: player.privateVictoryPoints,
              })),
            };
          } catch (error) {
            return { error: error.message };
          }
        })(),
      }),
      placeSettlement: handlePlaceSettlement,
      placeRoad: handlePlaceRoad,
      beginInteraction: setRequestedMode,
      cancelInteraction,
      selectTarget: handleSelectTarget,
      receiveMultiplayerMessage: handleDataMessage,
      giveResources: (playerId, resources) => {
        setGame((current) => {
          if (!current) return current;
          const next = structuredClone(current);
          const player = next.players.find((item) => item.id === playerId);
          if (!player) return current;
          Object.entries(resources).forEach(([resource, amount]) => {
            player.resources[resource] += amount;
            next.bank[resource] -= amount;
          });
          return next;
        });
      },
      setBank: (resource, amount) => {
        setGame((current) => {
          if (!current) return current;
          const next = structuredClone(current);
          next.bank[resource] = amount;
          return next;
        });
      },
      giveDevelopmentCard: (playerId, type, boughtTurn = -1) => {
        setGame((current) => {
          if (!current) return current;
          const next = structuredClone(current);
          next.players.find((player) => player.id === playerId)?.developmentCards.push({ type, boughtTurn });
          return next;
        });
      },
      resetDevelopmentPlay: () => {
        setGame((current) => current ? { ...structuredClone(current), playedDevelopmentThisTurn: false, phase: 'action' } : current);
      },
      prepareVictory: (playerId) => {
        setGame((current) => {
          if (!current) return current;
          const next = structuredClone(current);
          const player = next.players.find((item) => item.id === playerId);
          if (!player || next.currentPlayerId !== playerId) return current;
          const publicPoints = getPlayerView(next, playerId).players.find((item) => item.id === playerId).publicVictoryPoints;
          while (publicPoints + player.developmentCards.filter((card) => card.type === 'victoryPoint').length < 10) {
            player.developmentCards.push({ type: 'victoryPoint', boughtTurn: -1 });
          }
          next.phase = 'action';
          return next;
        });
      },
      queueBotTradeOffer: (give, receive) => setQueuedBotOffer({ give, receive }),
      // Dev/test hook: set award holders directly so award animations can be exercised.
      setAwards: ({ longestRoad, largestArmy } = {}) => {
        setGame((current) => {
          if (!current) return current;
          const next = structuredClone(current);
          if (longestRoad !== undefined) next.longestRoadPlayerId = longestRoad;
          if (largestArmy !== undefined) next.largestArmyPlayerId = largestArmy;
          return next;
        });
      },
      // Pretend this tab joined a LiveKit room (no network). Feed host messages
      // with receiveMultiplayerMessage and inspect what we sent with getOutboundMessages.
      simulateRoomConnection: ({ participantId, displayName = 'Tester', isRoomCreator = false, roomName = 'catan-table-test' }) => {
        simulatedConnectionRef.current = true;
        outboundLogRef.current = [];
        setLobbyFull(false);
        setLobbyState(null);
        const participant = { connected: true, participantId, displayName, playerId: null, roomName, isRoomCreator };
        setLocalParticipant(participant);
        if (!isRoomCreator) {
          sendRoomMessage(MULTIPLAYER_MESSAGE_TYPES.HELLO, { participantId, displayName }, participant);
        }
        if (isRoomCreator) {
          const players = getActivePlayers(selectedPlayers);
          setLobbyState(claimSeat(createLobbyState({
            roomName, hostParticipantId: participantId, players, playerCount: selectedPlayers,
          }), { playerId: players[0].id, participantId, displayName }));
          setConfirmedPlayers(selectedPlayers);
        }
      },
      getOutboundMessages: () => outboundLogRef.current.map((message) => ({ type: message.type, payload: message.payload })),
      rollDice: (dice) => {
        if (game?.phase !== 'roll') return;
        const values = dice ?? [rollDie(), rollDie()];
        setDiceRoll((current) => ({ values, rollId: (current?.rollId ?? 0) + 1 }));
        requestOrDispatch({ type: 'rollDice', playerId: game.currentPlayerId, dice: values });
      },
    };
    return () => { delete window.__CATAN_TEST_API; };
  }, [
    actionFeedback, board.seed, botPlayerIds, buildAvailability, cancelInteraction, confirmedPlayers,
    eligibleRobberVictims, game, gameError, handleDataMessage, handlePlaceRoad, handlePlaceSettlement,
    handleSelectTarget, interactionMode, isViewerTurn, legalTargets.hexes, lobbyState,
    placementOptions.roads, placementOptions.settlements, placements.cities.length,
    placements.roads.length, placements.settlements.length, playerInventories, playerView,
    productionCandidates, requestOrDispatch, selectedRoadBuildingEdges, selectedRobberTileId,
    isSoloBotMode, simulateOpponents, toasts, topology, viewerId, viewerRole,
    lobbyFull, pendingClaim, claimNotice, localParticipant?.participantId, selectedPlayers, sendRoomMessage,
  ]);

  const viewerSeatConfirmed = getParticipantPlayerId(lobbyState, localParticipant?.participantId);
  const seatAssignments = useMemo(() => Object.fromEntries(
    (lobbyState?.seats ?? []).filter((seat) => seat.claimedBy).map((seat) => [seat.playerId, seat.claimedBy]),
  ), [lobbyState]);
  const inviteUrl = localParticipant?.roomName
    ? `${window.location.origin}${window.location.pathname}?room=${localParticipant.roomName}`
    : window.location.href;
  let lobbyMode = null;
  if (isLocalTestMode) lobbyMode = LOBBY_MODES.LOCAL_TEST;
  else if (isSoloBotMode) lobbyMode = LOBBY_MODES.SOLO;
  else if (lobbyFull) lobbyMode = LOBBY_MODES.FULL;
  else if (!isLiveRoomConnected) lobbyMode = null; // the name/join card is shown instead
  else if (isHost) lobbyMode = LOBBY_MODES.HOST;
  else if (!lobbyState || lobbyState.room.status !== ROOM_STATUS.LOBBY) lobbyMode = LOBBY_MODES.WAITING;
  else lobbyMode = LOBBY_MODES.GUEST;

  return (
    <main className="app-shell">
      <section className="game-stage" aria-label="3D Catan table">
        <CatanScene
          board={board}
          activePlayers={activePlayers}
          resourceHands={resourceHands}
          playerInventories={playerInventories}
          cameraResetKey={cameraResetKey}
          topology={topology}
          ports={game?.board.ports ?? ports}
          robberTileId={game?.board.robberTileId ?? board.hexes.find((hex) => hex.hasRobber)?.hexId}
          placements={placements}
          legalTargets={legalTargets}
          interactionMode={interactionMode}
          onSelectTarget={handleSelectTarget}
          diceRoll={diceRoll}
          productionTileIds={productionTileIds}
          pendingRoadEdgeIds={selectedRoadBuildingEdges}
          pendingRoadPlayerId={game?.currentPlayerId ?? null}
          cardGains={cardGains}
        />
        <AwardBanner award={currentAward} players={game?.players ?? activePlayers} />
        {!isLocalMode && <LiveKitTableCall
          players={activePlayers}
          playerStats={playerStats}
          seatAssignments={seatAssignments}
          publishMedia={Boolean(viewerSeatConfirmed)}
          leaveSignal={leaveSignal}
          hideJoin={lobbyFull || simulatedConnectionRef.current}
          outboundMessage={outboundMessage}
          onDataMessage={handleDataMessage}
          onLocalParticipantChange={handleLocalParticipantChange}
          onParticipantPresenceChange={handleParticipantPresenceChange}
          onParticipantsChange={setVideoParticipants}
          onCallControlsChange={setCallControls}
        />}
        {game && (
          <PlayerStrip
            players={activePlayers}
            game={game}
            playerView={playerView}
            stats={playerStats}
            participantsByPlayerId={videoParticipants}
            currentPlayerId={game.currentPlayerId}
            cardGains={cardGains}
          />
        )}
        {!game && (
          <StartGameOverlay
            mode={lobbyMode}
            playerCount={activePlayerCount}
            onSelectPlayerCount={handleSelectPlayerCount}
            onStart={handleStartGame}
            canStartGame={canStartGame}
            lobbyState={lobbyState}
            participantId={localParticipant?.participantId ?? null}
            pendingClaim={pendingClaim}
            claimNotice={claimNotice}
            onClaimSeat={handleClaimSeat}
            inviteUrl={inviteUrl}
            onExitSolo={handleExitSoloBotMode}
            onRetryJoin={handleRetryJoin}
            newGameUrl={window.location.pathname}
          />
        )}
        <GameOverOverlay playerView={playerView} onRestart={handleRestartGame} onNewGame={handleNewGame} />
        <GameControlPanel
          game={game}
          playerView={playerView}
          viewerId={viewerId}
          sharedDeviceMode={sharedDeviceMode}
          playerMessage={playerMessage}
          diceTotal={diceTotal}
          gameError={gameError}
          interactionMode={interactionMode}
          requestedMode={requestedMode}
          onCancelInteraction={cancelInteraction}
          actionFeedback={actionFeedback}
          confirmedPlayers={confirmedPlayers}
          buildAvailability={buildAvailability}
          onRollDice={handleRollDice}
          onEndTurn={() => game && requestOrDispatch({ type: 'endTurn', playerId: game.currentPlayerId })}
          onSelectMode={setRequestedMode}
          onResetCamera={() => setCameraResetKey((key) => key + 1)}
          onStartGame={game ? handleRestartGame : handleStartGame}
          boardSeed={board.seed}
          currentPlayer={currentPlayer}
          selectedRobberTileId={selectedRobberTileId}
          eligibleRobberVictims={eligibleRobberVictims}
          onDiscard={(playerId, resources) => requestOrDispatch({ type: 'discard', playerId, resources })}
          onSelectVictim={(victimId) => requestOrDispatch({
            type: 'moveRobber',
            playerId: game.currentPlayerId,
            tileId: selectedRobberTileId,
            victimId,
          })}
          onChooseDifferentRobberHex={() => setSelectedRobberTileId(null)}
          onTradeAction={requestOrDispatch}
          viewerRole={viewerRole}
          isViewerTurn={isViewerTurn}
          isHost={isHost}
          canStartGame={canStartGame}
          lobbyState={lobbyState}
          onDevelopmentAction={requestOrDispatch}
          selectedRoadBuildingEdges={selectedRoadBuildingEdges}
          onBeginRoadBuilding={() => {
            setSelectedRoadBuildingEdges([]);
            setRequestedMode(INTERACTION_MODES.ROAD_BUILDING);
          }}
          onFinishRoadBuilding={() => requestOrDispatch({
            type: 'playDevelopment',
            playerId: game.currentPlayerId,
            card: 'roadBuilding',
            edgeIds: selectedRoadBuildingEdges,
          })}
          onCancelRoadBuilding={cancelInteraction}
          simulateOpponents={simulateOpponents}
          onToggleSimulation={setSimulateOpponents}
          onLoadTestBoard={handleLoadTestBoard}
          toasts={toasts}
          onDismissToast={dismissToast}
          cardGains={cardGains}
        />
        <SettingsMenu
          game={game}
          canUseBots={!isLiveRoomConnected || isLocalMode}
          botsEnabled={isSoloBotMode}
          onToggleBots={handleToggleBots}
          soloPlayerCount={selectedPlayers}
          onSelectSoloPlayerCount={(count) => {
            setSelectedPlayers(count);
            if (isLocalMode && !game) setConfirmedPlayers(count);
          }}
          onStartSolo={handleStartSoloGame}
          onResetCamera={() => setCameraResetKey((key) => key + 1)}
          canRestart={isHost}
          onRestartGame={handleRestartGame}
          localTestMode={isLocalTestMode}
          onEnableLocalTestMode={import.meta.env.DEV ? handleEnableLocalTestMode : null}
          callControls={callControls}
          devTools={import.meta.env.DEV ? {
            game,
            boardSeed: board.seed,
            simulateOpponents,
            onToggleSimulation: setSimulateOpponents,
            onLoadBoard: handleLoadTestBoard,
            onRollDice: handleChosenDice,
          } : null}
        />
      </section>

    </main>
  );
}

export default App;
