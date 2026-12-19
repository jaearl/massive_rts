import type { Game } from '../core/game';
import type { Scene3D } from '../render/scene3d';

/**
 * A "look" is an alternative renderer for the game, picked with ?look=<folder name> or the Look menu.
 * Each look lives in src/looks/<name>/ and its index.ts default-exports a Look.
 * make() must return a Scene3D or a subclass (the HUD, camera and input only use its public API).
 */
export interface Look {
  /** Shown in the Look menu. */
  name: string;
  /** One line on what it tries. */
  about: string;
  make(game: Game, container: HTMLElement): Scene3D;
}
