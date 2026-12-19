import type { Look } from '../types';
import { LivingLand } from './scene';

const look: Look = {
  name: 'Living land',
  about: 'Generated ground materials (grass, dry grass, dirt, rock, sand, mud, forest floor) blended per pixel, grass blades near the camera, leafy trees with wind, and shaded water.',
  make: (game, container) => new LivingLand(game, container),
};
export default look;
