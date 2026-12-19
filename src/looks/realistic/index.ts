import type { Look } from '../types';
import { RealisticScene } from './scene';

const look: Look = {
  name: 'Realistic',
  about: 'Detailed men, horses and buildings on generated ground, grass, trees and water, under a golden evening sun or a grey wet morning (Y switches, N rain)',
  make: (game, container) => new RealisticScene(game, container),
};
export default look;
