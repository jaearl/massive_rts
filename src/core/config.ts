// Shared game constants and stat tables.

// Playable area is [-HALF, HALF] on x and z. A page can ask for another size by setting globalThis.RTS_MAP_SIZE
// in an inline script before the game's modules load (the size is fixed for the life of the page).
export const MAP_SIZE: number = (globalThis as { RTS_MAP_SIZE?: number }).RTS_MAP_SIZE ?? 900;
export const HALF = MAP_SIZE / 2;
export const TICK = 1 / 20; // fixed simulation step (seconds)

export enum UT {
  Pike = 0,
  Sword = 1,
  Archer = 2,
  Cav = 3,
  Siege = 4,
}
export const UNIT_TYPE_COUNT = 5;
export const UNIT_NAMES = ['Pikemen', 'Swordsmen', 'Archers', 'Cavalry', 'Catapults'];
export const UNIT_SHORT = ['Pike', 'Sword', 'Archer', 'Cav', 'Siege'];
export const UNIT_ICONS = ['⟋', '⚔', '➶', '♞', '☄'];

export interface UnitStat {
  hp: number;
  dmg: number;
  range: number; // attack reach (edge to edge for melee, center for ranged)
  cooldown: number;
  speed: number;
  cost: number;
  radius: number;
  ranged: boolean;
  splash: number;
  minRange: number;
  projSpeed: number;
  batSize: number; // units per full battalion
  spacing: number; // formation spacing
  width: number; // default files in formation
  trainTime: number;
  vsBuilding: number;
  bonus: number[]; // damage multiplier against each unit type
}

export const UNIT_STATS: UnitStat[] = [
  // Pike: strong vs cavalry, slow, long reach
  { hp: 100, dmg: 8, range: 1.6, cooldown: 1.2, speed: 3.1, cost: 8, radius: 0.45, ranged: false, splash: 0, minRange: 0, projSpeed: 0,
    batSize: 96, spacing: 1.2, width: 24, trainTime: 1.4, vsBuilding: 0.6, bonus: [1, 0.8, 1.2, 2.6, 1.5] },
  // Sword: strong vs pike, tough, shields shrug off arrows
  { hp: 125, dmg: 11, range: 0.9, cooldown: 1.0, speed: 3.4, cost: 10, radius: 0.45, ranged: false, splash: 0, minRange: 0, projSpeed: 0,
    batSize: 80, spacing: 1.2, width: 20, trainTime: 1.6, vsBuilding: 1.0, bonus: [1.7, 1, 1.3, 0.8, 1.5] },
  // Archer: ranged, fragile
  { hp: 60, dmg: 10, range: 28, cooldown: 1.6, speed: 3.4, cost: 9, radius: 0.42, ranged: true, splash: 0, minRange: 0, projSpeed: 32,
    batSize: 64, spacing: 1.5, width: 16, trainTime: 1.6, vsBuilding: 0.3, bonus: [1.2, 0.7, 1, 0.8, 1] },
  // Cavalry: fast, charge bonus, strong vs archers/siege/swords; pikes stop it
  { hp: 185, dmg: 17, range: 1.1, cooldown: 1.1, speed: 7.0, cost: 16, radius: 0.75, ranged: false, splash: 0, minRange: 0, projSpeed: 0,
    batSize: 40, spacing: 2.1, width: 12, trainTime: 2.6, vsBuilding: 0.6, bonus: [0.6, 1.4, 2.2, 1, 2.5] },
  // Siege: long range splash, wrecks buildings
  { hp: 220, dmg: 34, range: 48, cooldown: 5.5, speed: 1.9, cost: 60, radius: 1.3, ranged: true, splash: 3.2, minRange: 10, projSpeed: 22,
    batSize: 10, spacing: 4.5, width: 5, trainTime: 8, vsBuilding: 5, bonus: [1.3, 1.2, 1.3, 0.7, 1] },
];

export enum BT {
  Keep = 0,
  Farm = 1,
  PikeHall = 2,
  Barracks = 3,
  Range = 4,
  Stable = 5,
  Workshop = 6,
  Tower = 7,
  /** Town walls (see walls.ts): only on campaign battlefields, drawn by their own renderer. */
  Wall = 8,
  Gate = 9,
}
/** Kinds a base can build (walls are not among them). */
export const BUILDING_TYPE_COUNT = 8;

export interface BuildingStat {
  name: string;
  hp: number;
  cost: number;
  buildTime: number;
  radius: number;
  income: number;
  produces: number; // UT or -1
}

export const BUILDING_STATS: BuildingStat[] = [
  { name: 'Keep', hp: 4000, cost: 0, buildTime: 30, radius: 6, income: 12, produces: -1 },
  { name: 'Farm', hp: 500, cost: 110, buildTime: 10, radius: 4, income: 4.5, produces: -1 },
  { name: 'Pike Hall', hp: 900, cost: 150, buildTime: 14, radius: 4, income: 0, produces: UT.Pike },
  { name: 'Barracks', hp: 900, cost: 160, buildTime: 14, radius: 4, income: 0, produces: UT.Sword },
  { name: 'Archery Range', hp: 800, cost: 160, buildTime: 14, radius: 4, income: 0, produces: UT.Archer },
  { name: 'Stables', hp: 900, cost: 220, buildTime: 18, radius: 4.5, income: 0, produces: UT.Cav },
  { name: 'Siege Workshop', hp: 1000, cost: 260, buildTime: 22, radius: 4.5, income: 0, produces: UT.Siege },
  { name: 'Tower', hp: 1400, cost: 140, buildTime: 16, radius: 2.2, income: 0, produces: -1 },
  { name: 'Wall', hp: 17000, cost: 0, buildTime: 1, radius: 5, income: 0, produces: -1 },
  { name: 'Gate', hp: 16000, cost: 0, buildTime: 1, radius: 5, income: 0, produces: -1 },
];

/** Running: how much faster, and for how many seconds fresh men keep it up. */
export const RUN = { speed: 1.55, seconds: 45, rest: 70 };

/** Which building trains each unit type. */
export const PRODUCER: number[] = [BT.PikeHall, BT.Barracks, BT.Range, BT.Stable, BT.Workshop];

export const KILL_REWARD = 0.2; // fraction of a unit's cost paid to the killer's team
export const BUILDING_KILL_REWARD = 0.35; // fraction of a building's cost
export const VILLAGE_INCOME = 6;
export const START_GOLD = 800;
/** Gold to found a new base at an expansion site. */
export const FOUND_COST = 700;

export const TEAM_COLORS = [0x3f7fe0, 0xd8423a];
export const TEAM_NAMES = ['Blue', 'Red'];

// ---------------------------------------------------------------------------------------------
// Builders: peasants trained at each keep who walk to construction sites, build and repair.
// ---------------------------------------------------------------------------------------------
export const BUILDER = {
  cost: 40,
  trainTime: 5,
  speed: 5.5,
  /** Builders a keep keeps around (main base / expansion), before the big-game bonus. */
  perMain: 4,
  perExpansion: 2,
  /** Most builders working on one construction site. */
  perSite: 3,
  /** Builders that come along when a new base is founded. */
  settlers: 2,
  /** Gold paid to whoever kills one. */
  bounty: 15,
};

// ---------------------------------------------------------------------------------------------
// Upgrades: three per unit type, researched once a producer of that type stands.
// Effects multiply the team's modifiers for that unit type.
// ---------------------------------------------------------------------------------------------
export interface UpgradeEffect {
  hp?: number;
  dmg?: number;
  range?: number;
  speed?: number;
  /** Damage taken from arrows (archers and towers). */
  arrowTaken?: number;
  /** Strength of this unit's own charge (cavalry). */
  charge?: number;
  /** Damage taken from cavalry charges. */
  chargeTaken?: number;
}
export interface UpgradeDef { name: string; desc: string; cost: number; time: number; fx: UpgradeEffect; }

export const UPGRADES: UpgradeDef[][] = [
  [
    { name: 'Long Pikes', desc: '+20% damage', cost: 900, time: 30, fx: { dmg: 1.2 } },
    { name: 'Padded Jacks', desc: '+20% health', cost: 1050, time: 35, fx: { hp: 1.2 } },
    { name: 'Hedgehog Drill', desc: 'Cavalry charges do half damage to pikes', cost: 1350, time: 40, fx: { chargeTaken: 0.5 } },
  ],
  [
    { name: 'Steel Blades', desc: '+20% damage', cost: 1050, time: 30, fx: { dmg: 1.2 } },
    { name: 'Tower Shields', desc: '-30% damage from arrows', cost: 1050, time: 35, fx: { arrowTaken: 0.7 } },
    { name: 'Mail Hauberks', desc: '+20% health', cost: 1350, time: 40, fx: { hp: 1.2 } },
  ],
  [
    { name: 'Longbows', desc: '+20% range', cost: 1200, time: 35, fx: { range: 1.2 } },
    { name: 'Bodkin Points', desc: '+25% damage', cost: 1200, time: 35, fx: { dmg: 1.25 } },
    { name: 'Gambesons', desc: '+25% health', cost: 900, time: 30, fx: { hp: 1.25 } },
  ],
  [
    { name: 'Couched Lances', desc: 'Charges hit 50% harder', cost: 1350, time: 35, fx: { charge: 1.5 } },
    { name: 'Barding', desc: '+20% health', cost: 1350, time: 40, fx: { hp: 1.2 } },
    { name: 'Coursers', desc: '+15% speed', cost: 1050, time: 30, fx: { speed: 1.15 } },
  ],
  [
    { name: 'Counterweights', desc: '+20% range', cost: 1350, time: 40, fx: { range: 1.2 } },
    { name: 'Iron Shot', desc: '+30% damage', cost: 1350, time: 40, fx: { dmg: 1.3 } },
    { name: 'Braced Frames', desc: '+30% health', cost: 1050, time: 30, fx: { hp: 1.3 } },
  ],
];

// ---------------------------------------------------------------------------------------------
// Veterancy: battalions rank up from kills (in multiples of a full battalion's size).
// ---------------------------------------------------------------------------------------------
export const RANK_KILLS = [0.5, 1.5, 3];
export const RANK_BONUS = 0.08; // +8% damage and health per rank
export const RANK_NAMES = ['Recruits', 'Blooded', 'Veterans', 'Elite'];
