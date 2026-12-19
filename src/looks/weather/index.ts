import type { Look } from '../types';
import { GreyMorning } from './greyMorning';
import { installMistFog } from './shaders';

const look: Look = {
  name: 'Grey morning',
  about: 'Overcast, damp northern morning: soft sky light, ground mist in the hollows, wet mud and puddles, light rain (N toggles).',
  make(game, container) {
    installMistFog(); // global shader chunk change, so only when this look is picked
    return new GreyMorning(game, container);
  },
};
export default look;
