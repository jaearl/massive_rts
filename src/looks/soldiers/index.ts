import type { Look } from '../types';
import { MenAtArmsScene } from './scene';

const look: Look = {
  name: 'Men at arms',
  about: 'Rebuilt soldiers, horses and buildings: procedural cloth/mail/steel/stone textures, PBR, per-man variation, shader-animated marching, pikes and melee',
  make: (game, container) => new MenAtArmsScene(game, container),
};
export default look;
