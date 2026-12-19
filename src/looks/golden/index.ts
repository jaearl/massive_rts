import type { Look } from '../types';
import { GoldenScene } from './scene';

const look: Look = {
  name: 'Golden hour',
  about: 'Low warm sun with long soft shadows, procedural sky + image-based light, aerial haze, drifting cloud shadows, PBR materials, AgX grade',
  make: (game, container) => new GoldenScene(game, container),
};
export default look;
