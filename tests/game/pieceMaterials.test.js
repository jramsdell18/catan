import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
// The browser loads the table texture at startup; material checks don't need it.
vi.mock('three', async (importOriginal) => {
  const actual = await importOriginal();
  class TextureLoader {
    load() { return null; }
  }
  return { ...actual, TextureLoader };
});

import { PLAYER_COLORS } from '../../src/game/pieces.js';
import { createCityMesh, createRoadMesh, createSettlementMesh } from '../../src/three/meshFactories.js';

const find = (group, name) => group.children.find((child) => child.name === name);

describe('player piece materials', () => {
  it.each(PLAYER_COLORS)('$label roads match settlements and cities', ({ color }) => {
    const pieces = [createRoadMesh(color), createSettlementMesh(color), createCityMesh(color)];
    for (const piece of pieces) {
      const body = find(piece, 'player-piece-body');
      expect(body).toBeDefined();
      expect(body.material.type).toBe('MeshStandardMaterial');
      expect(body.material.color.getHexString()).toBe(new THREE.Color(color).getHexString());
      expect(body.material.map).toBeNull();
      expect(body.material.roughness).toBe(0.3);
      expect(body.material.metalness).toBe(0.06);
      expect(body.material.transparent).toBe(false);

      const outlines = piece.children.filter((child) => child.name === 'piece-outline');
      expect(outlines.length).toBeGreaterThan(0);
      for (const outline of outlines) {
        expect(outline.material.color.getHexString()).toBe('14100c');
        expect(outline.material.side).toBe(THREE.BackSide);
      }
      expect(find(piece, 'piece-base').material.color.getHexString()).toBe('fbf6e8');
      expect(find(piece, 'piece-base-rim').material.color.getHexString()).toBe('1d1712');
    }
  });
});
