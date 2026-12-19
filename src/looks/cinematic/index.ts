import type { Look } from '../types';
import { CinematicScene } from './cinematic';

const look: Look = {
  name: 'Cinematic',
  about: 'Film-style camera: half-res AO, HDR bloom, filmic grade, aerial haze, fitted soft shadows, close-up depth of field',
  make: (game, container) => new CinematicScene(game, container),
};
export default look;
