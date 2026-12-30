import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import plasticTextureUrl from '../assets/plastic.jpg';
import { TERRAIN_TYPES } from '../game/terrain.js';

const HEX_HEIGHT = 0.22;
const HEX_ROTATION = Math.PI / 6;
const HEX_OUTLINE_CORNER_START = Math.PI / 6;
const HEX_TILE_CORNER_START = HEX_OUTLINE_CORNER_START + HEX_ROTATION;
const NUMBER_TOKEN_PIPS = {
  2: 1,
  3: 2,
  4: 3,
  5: 4,
  6: 5,
  8: 5,
  9: 4,
  10: 3,
  11: 2,
  12: 1,
};

let plasticTexture = null;
let neutralTexture = null;
const waitingForPlasticTexture = new Set();
const waitingForNeutralTexture = new Set();

// The original surface texture is green and tints everything that uses it.
// A bright neutral version keeps its detail while letting wheat, ore, and desert
// show their own colors.
function createNeutralTexture(texture) {
  const image = texture.image;
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  const data = pixels.data;
  for (let i = 0; i < data.length; i += 4) {
    const luminance = data[i] * 0.2126 + data[i + 1] * 0.7152 + data[i + 2] * 0.0722;
    const value = Math.min(255, Math.max(190, 225 + (luminance - 135) * 0.35));
    data[i] = value;
    data[i + 1] = value;
    data[i + 2] = value;
  }
  context.putImageData(pixels, 0, 0);
  const neutral = new THREE.CanvasTexture(canvas);
  neutral.colorSpace = THREE.SRGBColorSpace;
  neutral.wrapS = texture.wrapS;
  neutral.wrapT = texture.wrapT;
  neutral.repeat.copy(texture.repeat);
  neutral.userData.sharedAsset = true;
  return neutral;
}

new THREE.TextureLoader().load(plasticTextureUrl, (texture) => {
  plasticTexture = texture;
  plasticTexture.colorSpace = THREE.SRGBColorSpace;
  plasticTexture.wrapS = THREE.RepeatWrapping;
  plasticTexture.wrapT = THREE.RepeatWrapping;
  plasticTexture.repeat.set(1.4, 1.4);
  plasticTexture.userData.sharedAsset = true;
  neutralTexture = createNeutralTexture(texture);

  waitingForPlasticTexture.forEach((material) => {
    material.map = plasticTexture;
    material.needsUpdate = true;
  });
  waitingForPlasticTexture.clear();
  waitingForNeutralTexture.forEach((material) => {
    material.map = neutralTexture;
    material.needsUpdate = true;
  });
  waitingForNeutralTexture.clear();
});

function makeMaterial(color, options = {}, { neutral = false } = {}) {
  const material = new THREE.MeshStandardMaterial({
    color,
    roughness: 0.72,
    metalness: 0.04,
    ...options,
  });

  const texture = neutral ? neutralTexture : plasticTexture;
  const waiting = neutral ? waitingForNeutralTexture : waitingForPlasticTexture;
  if (texture) {
    material.map = texture;
  } else {
    waiting.add(material);
    material.addEventListener('dispose', () => waiting.delete(material));
  }

  return material;
}

function addTileTrim(group, radius) {
  const points = Array.from({ length: 6 }, (_, index) => {
    const angle = HEX_OUTLINE_CORNER_START + (index * Math.PI) / 3;
    return new THREE.Vector3(Math.cos(angle) * radius, HEX_HEIGHT / 2 + 0.025, Math.sin(angle) * radius);
  });
  const trimGeometry = new THREE.BufferGeometry().setFromPoints(points);
  const trim = new THREE.LineLoop(trimGeometry, new THREE.LineBasicMaterial({ color: '#efe8d6' }));
  group.add(trim);
}

function createNumberTokenTexture(number) {
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 160;

  const context = canvas.getContext('2d');
  const isRedNumber = number === 6 || number === 8;
  const textColor = isRedNumber ? '#b52424' : '#1c1712';
  const pipCount = NUMBER_TOKEN_PIPS[number] ?? 0;

  context.clearRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#f5ead0';
  context.beginPath();
  context.arc(80, 80, 72, 0, Math.PI * 2);
  context.fill();
  context.strokeStyle = '#7a4b2a';
  context.lineWidth = 5;
  context.stroke();

  context.fillStyle = textColor;
  context.font = '800 58px Arial';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(String(number), 80, 70);

  const pipSpacing = 10;
  const startX = 80 - ((pipCount - 1) * pipSpacing) / 2;
  context.fillStyle = textColor;

  for (let index = 0; index < pipCount; index += 1) {
    context.beginPath();
    context.arc(startX + index * pipSpacing, 116, 3.2, 0, Math.PI * 2);
    context.fill();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;

  return texture;
}

function createNumberTokenMesh(number) {
  const group = new THREE.Group();
  const disk = new THREE.Mesh(
    new THREE.CylinderGeometry(0.31, 0.31, 0.035, 40),
    new THREE.MeshStandardMaterial({ color: '#f5ead0', roughness: 0.7 }),
  );
  disk.position.y = HEX_HEIGHT / 2 + 0.04;
  disk.castShadow = true;
  group.add(disk);

  const tokenFace = new THREE.Mesh(
    new THREE.PlaneGeometry(0.62, 0.62),
    new THREE.MeshBasicMaterial({
      map: createNumberTokenTexture(number),
      transparent: true,
    }),
  );
  tokenFace.rotation.x = -Math.PI / 2;
  tokenFace.position.y = HEX_HEIGHT / 2 + 0.06;
  group.add(tokenFace);

  return group;
}

const DICE_FACE_PIPS = {
  1: [[0, 0]],
  2: [
    [-1, -1],
    [1, 1],
  ],
  3: [
    [-1, -1],
    [0, 0],
    [1, 1],
  ],
  4: [
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ],
  5: [
    [-1, -1],
    [1, -1],
    [0, 0],
    [-1, 1],
    [1, 1],
  ],
  6: [
    [-1, -1.2],
    [1, -1.2],
    [-1, 0],
    [1, 0],
    [-1, 1.2],
    [1, 1.2],
  ],
};

const DICE_FACES = [
  { value: 3, normal: 'x+', axes: ['z', 'y'] },
  { value: 4, normal: 'x-', axes: ['z', 'y'] },
  { value: 1, normal: 'y+', axes: ['x', 'z'] },
  { value: 6, normal: 'y-', axes: ['x', 'z'] },
  { value: 2, normal: 'z+', axes: ['x', 'y'] },
  { value: 5, normal: 'z-', axes: ['x', 'y'] },
];

function setPipRotation(pip, normal) {
  if (normal.startsWith('x')) {
    pip.rotation.z = Math.PI / 2;
    return;
  }

  if (normal.startsWith('z')) {
    pip.rotation.x = Math.PI / 2;
  }
}

function setPipPosition(pip, normal, axes, offsetA, offsetB, faceOffset) {
  const position = { x: 0, y: 0, z: 0 };
  const normalAxis = normal[0];
  const sign = normal[1] === '+' ? 1 : -1;

  position[normalAxis] = sign * faceOffset;
  position[axes[0]] = offsetA;
  position[axes[1]] = offsetB;
  pip.position.set(position.x, position.y, position.z);
}

function addDicePips(group, pipMaterial, pipGeometry, size) {
  const faceOffset = size / 2 + 0.006;
  const pipSpacing = size * 0.22;

  DICE_FACES.forEach((face) => {
    DICE_FACE_PIPS[face.value].forEach(([gridA, gridB]) => {
      const pip = new THREE.Mesh(pipGeometry, pipMaterial);
      setPipRotation(pip, face.normal);
      setPipPosition(pip, face.normal, face.axes, gridA * pipSpacing, gridB * pipSpacing, faceOffset);
      pip.castShadow = true;
      group.add(pip);
    });
  });
}

export function createHexTileMesh(hex, radius = 1) {
  const terrain = TERRAIN_TYPES[hex.terrainId];
  const group = new THREE.Group();
  group.name = `${hex.hexId}-${terrain.id}`;

  const geometry = new THREE.CylinderGeometry(radius, radius, HEX_HEIGHT, 6, 1, false, HEX_TILE_CORNER_START);
  const trueColorTerrain = ['fields', 'mountains', 'desert'].includes(terrain.id);
  const mesh = new THREE.Mesh(geometry, makeMaterial(terrain.color, {}, { neutral: trueColorTerrain }));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);

  addTileTrim(group, radius);

  if (hex.number) {
    group.add(createNumberTokenMesh(hex.number));
  }

  return group;
}

/**
 * Player pieces use glossy, untextured plastic with a dark outline and a pale
 * base plate, so they read clearly against every (textured, matte) terrain.
 */
function makePieceMaterial(color, options = {}) {
  return new THREE.MeshStandardMaterial({
    color,
    roughness: 0.3,
    metalness: 0.06,
    ...options,
  });
}

const PIECE_OUTLINE_COLOR = '#14100c';
const PIECE_BASE_COLOR = '#fbf6e8';
const PIECE_BASE_RIM_COLOR = '#1d1712';

function addPieceOutline(group, mesh, scale = 1.1) {
  const outline = new THREE.Mesh(
    mesh.geometry,
    new THREE.MeshBasicMaterial({ color: PIECE_OUTLINE_COLOR, side: THREE.BackSide }),
  );
  outline.position.copy(mesh.position);
  outline.rotation.copy(mesh.rotation);
  outline.scale.setScalar(scale);
  outline.name = 'piece-outline';
  group.add(outline);
  return outline;
}

function addPieceBase(group, radius) {
  const rim = new THREE.Mesh(
    new THREE.CylinderGeometry(radius + 0.035, radius + 0.045, 0.035, 28),
    makePieceMaterial(PIECE_BASE_RIM_COLOR, { roughness: 0.6 }),
  );
  rim.position.y = 0.017;
  const plate = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius + 0.01, 0.04, 28),
    makePieceMaterial(PIECE_BASE_COLOR, { roughness: 0.55 }),
  );
  plate.position.y = 0.05;
  rim.receiveShadow = true;
  plate.receiveShadow = true;
  rim.name = 'piece-base-rim';
  plate.name = 'piece-base';
  group.add(rim, plate);
}

function shadeColor(color, amount) {
  const c = new THREE.Color(color);
  if (amount >= 0) c.lerp(new THREE.Color('#ffffff'), amount);
  else c.lerp(new THREE.Color('#000000'), -amount);
  return c;
}

export function createRoadMesh(color) {
  const group = new THREE.Group();
  group.name = 'road';

  // Same glossy player color, dark outline, and pale base as settlements and cities.
  const rim = new THREE.Mesh(
    new THREE.BoxGeometry(0.81, 0.035, 0.26),
    makePieceMaterial(PIECE_BASE_RIM_COLOR, { roughness: 0.6 }),
  );
  rim.position.y = 0.017;
  const plate = new THREE.Mesh(
    new THREE.BoxGeometry(0.76, 0.04, 0.225),
    makePieceMaterial(PIECE_BASE_COLOR, { roughness: 0.55 }),
  );
  plate.position.y = 0.05;
  rim.receiveShadow = true;
  plate.receiveShadow = true;
  rim.name = 'piece-base-rim';
  plate.name = 'piece-base';
  group.add(rim, plate);

  const road = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.13, 0.165), makePieceMaterial(color));
  road.name = 'player-piece-body';
  road.position.y = 0.07 + 0.065;
  road.castShadow = true;
  group.add(road);
  const outline = addPieceOutline(group, road);
  outline.scale.set(0.70 / 0.66, 0.17 / 0.13, 0.205 / 0.165);
  return group;
}

export function createSettlementMesh(color) {
  const group = new THREE.Group();
  group.name = 'settlement';
  addPieceBase(group, 0.27);

  const body = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.28, 0.34), makePieceMaterial(color));
  body.name = 'player-piece-body';
  body.position.y = 0.07 + 0.14;
  body.castShadow = true;

  // Roof in a lighter tint of the player color keeps the silhouette readable.
  const roof = new THREE.Mesh(new THREE.ConeGeometry(0.29, 0.24, 4), makePieceMaterial(shadeColor(color, 0.28)));
  roof.position.y = 0.07 + 0.4;
  roof.rotation.y = Math.PI / 4;
  roof.castShadow = true;

  group.add(body, roof);
  addPieceOutline(group, body, 1.16);
  addPieceOutline(group, roof, 1.14);
  group.scale.setScalar(0.98);
  return group;
}

export function createSettlementHighlightMesh(color = '#f7dc6f') {
  const material = new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: 0.45,
    transparent: true,
    opacity: 0.72,
    roughness: 0.4,
  });
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.05, 24), material);
  mesh.castShadow = true;

  return mesh;
}

export function createRoadHighlightMesh(length, color = '#f7dc6f') {
  const material = new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: 0.45,
    transparent: true,
    opacity: 0.72,
    roughness: 0.4,
  });
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.06, length * 0.86), material);
  mesh.castShadow = true;

  return mesh;
}

export function createHexHighlightMesh(color = '#f7dc6f') {
  const material = new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: 0.38,
    transparent: true,
    opacity: 0.36,
    roughness: 0.4,
  });
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(0.84, 0.84, 0.05, 6), material);
  mesh.rotation.y = HEX_TILE_CORNER_START;
  return mesh;
}

/**
 * Glow ring drawn around a number token after its number is rolled.
 * Replaces the old hex-boundary outline, which hid roads along the edges.
 */
export function createTokenHighlightMesh(color = '#ffd23f') {
  const group = new THREE.Group();
  group.name = 'token-highlight';

  const glow = new THREE.Mesh(
    new THREE.RingGeometry(0.3, 0.5, 48),
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  glow.rotation.x = -Math.PI / 2;
  glow.position.y = HEX_HEIGHT / 2 + 0.062;
  glow.name = 'token-highlight-glow';

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.33, 0.41, 48),
    new THREE.MeshBasicMaterial({
      color: '#fff1a8',
      transparent: true,
      opacity: 0.98,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = HEX_HEIGHT / 2 + 0.066;
  ring.name = 'token-highlight-ring';

  group.add(glow, ring);
  group.userData.tokenHighlight = true;
  return group;
}

/** Floating "+N" label used above a player's card deck when they gain cards. */
export function createGainLabelSprite(text, color = '#1f7a3a') {
  const canvas = document.createElement('canvas');
  canvas.width = 192;
  canvas.height = 112;
  const context = canvas.getContext('2d');
  context.fillStyle = 'rgba(255, 252, 240, 0.96)';
  context.beginPath();
  context.roundRect(6, 6, 180, 100, 40);
  context.fill();
  context.lineWidth = 8;
  context.strokeStyle = color;
  context.stroke();
  context.fillStyle = color;
  context.font = '900 68px Arial';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(text, 96, 60);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false }));
  sprite.scale.set(1.05, 0.61, 1);
  sprite.renderOrder = 30;
  sprite.name = 'gain-label';
  return sprite;
}

export function createHexOutlineHighlightMesh(color = '#ffbf2f') {
  const material = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.92,
    side: THREE.DoubleSide,
    depthTest: false,
  });
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.86, 0.98, 6, 1, HEX_OUTLINE_CORNER_START),
    material,
  );
  ring.rotation.x = -Math.PI / 2;
  ring.renderOrder = 20;
  return ring;
}

export function createCityMesh(color) {
  const group = new THREE.Group();
  group.name = 'city';
  addPieceBase(group, 0.36);

  const base = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.34, 0.38), makePieceMaterial(color));
  base.name = 'player-piece-body';
  base.position.set(-0.08, 0.07 + 0.17, 0);
  base.castShadow = true;

  const tower = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.54, 0.28), makePieceMaterial(color));
  tower.position.set(0.25, 0.07 + 0.27, 0);
  tower.castShadow = true;

  const roof = new THREE.Mesh(new THREE.ConeGeometry(0.23, 0.22, 4), makePieceMaterial(shadeColor(color, 0.28)));
  roof.position.set(0.25, 0.07 + 0.65, 0);
  roof.rotation.y = Math.PI / 4;
  roof.castShadow = true;

  group.add(base, tower, roof);
  addPieceOutline(group, base, 1.12);
  addPieceOutline(group, tower, 1.18);
  addPieceOutline(group, roof, 1.16);
  group.scale.setScalar(0.98);
  return group;
}

export function createResourceCardMesh() {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 192;

  const context = canvas.getContext('2d');
  context.fillStyle = '#edf3ff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#173f86';
  context.fillRect(8, 8, canvas.width - 16, canvas.height - 16);
  context.strokeStyle = '#edf3ff';
  context.lineWidth = 5;
  context.strokeRect(18, 18, canvas.width - 36, canvas.height - 36);
  context.fillStyle = '#2c63ba';
  context.fillRect(34, 48, canvas.width - 68, canvas.height - 96);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;

  const cardThickness = 0.006;
  const sideMaterial = new THREE.MeshStandardMaterial({ color: '#173f86', roughness: 0.8 });
  const topMaterial = new THREE.MeshBasicMaterial({ map: texture });
  const card = new THREE.Mesh(
    new THREE.BoxGeometry(0.78, cardThickness, 1.14),
    [sideMaterial, sideMaterial, topMaterial, sideMaterial, sideMaterial, sideMaterial],
  );
  card.position.y = cardThickness / 2;
  card.castShadow = true;
  card.receiveShadow = true;

  return card;
}

export function createDiceMesh() {
  const group = new THREE.Group();
  const size = 0.52;
  const body = new THREE.Mesh(
    new RoundedBoxGeometry(size, size, size, 5, 0.09),
    new THREE.MeshStandardMaterial({
      color: '#fbfaf3',
      roughness: 0.36,
      metalness: 0.03,
    }),
  );
  const pipMaterial = new THREE.MeshStandardMaterial({
    color: '#171717',
    roughness: 0.42,
    metalness: 0.02,
  });
  const pipGeometry = new THREE.CylinderGeometry(0.03, 0.03, 0.015, 18);

  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);
  addDicePips(group, pipMaterial, pipGeometry, size);
  group.scale.setScalar(1.04);

  return group;
}

export function createRobberMesh() {
  const material = makeMaterial('#242424', { roughness: 0.55 });
  const group = new THREE.Group();

  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.28, 0.12, 18), material);
  base.position.y = 0.1;

  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.18, 0.46, 18), material);
  body.position.y = 0.38;

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.15, 18, 14), material);
  head.position.y = 0.68;

  const hood = new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.18, 18), material);
  hood.position.y = 0.84;

  group.add(base, body, head, hood);
  group.traverse((child) => {
    if (child.isMesh) {
      child.castShadow = true;
    }
  });

  return group;
}

export function createPortMesh(port) {
  const group = new THREE.Group();
  const label = port.resource ? `2:1\n${port.resource}` : '3:1';
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 160;
  const context = canvas.getContext('2d');
  context.fillStyle = '#f5ead0';
  context.beginPath();
  context.roundRect(8, 8, 240, 144, 28);
  context.fill();
  context.strokeStyle = '#7a4b2a';
  context.lineWidth = 8;
  context.stroke();
  context.fillStyle = '#1c1712';
  context.font = '800 48px Arial';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  const lines = label.split('\n');
  lines.forEach((line, index) => context.fillText(line.toUpperCase(), 128, lines.length === 1 ? 80 : 57 + index * 52));

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const marker = new THREE.Mesh(
    new THREE.PlaneGeometry(1.05, 0.66),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, side: THREE.DoubleSide }),
  );
  marker.rotation.x = -Math.PI / 2;
  marker.position.y = 0.02;
  group.add(marker);
  return group;
}
