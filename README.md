# Massive RTS: Battalions

A medieval RTS for very large armies (up to 20,000 soldiers per side), built around **meta controls**:
- Composition sliders decide what your army is made of; the base builds and organises itself to match, and units are trained automatically.
- You command numbered battalions: select them, right-drag a line to set the formation's width and facing, and pick a stance.
- Kills pay out a small gold bounty.
- Realistic 3D by default, all textures and models generated in code (V switches to a voxel look).

The earlier Fronts and Doctrine & Banners prototypes are set aside in `archive/` and are no longer built.

## Run

```powershell
npm install
npm run dev
```

Open http://localhost:5173. `npm run build` writes a static build to `dist/`.

## Mechanics

**Builders**
- Each keep trains builders for 40 gold each: 4 at the main base and 2 at an expansion, with more in big games (12 and 6 at 20k pop).
- The base only *plans* buildings (a faint outline on the ground; the HUD counts them as "planned"). Nothing is placed until a builder walks there and breaks ground, and after that it rises only while builders work on it (up to 3 per site, each extra one helps a little less).
- Plans with enemy troops standing on them are dropped and refunded.
- When nothing is being built, builders repair damaged buildings.
- The base only opens as many construction sites as it has builders. With no builders, nothing new gets built (the HUD says so) until the keep trains more.
- Builders run away from enemies that come within 22 m. Enemy soldiers who reach them kill them (15 gold bounty), and the keep trains replacements.
- Founding a base needs at least one builder: the 2 nearest builders walk over from your other bases as settlers. The keep doesn't exist until they arrive and start it. If enemies take the site first, the base is abandoned and the 700 gold refunded.

**Upgrades**
- Every unit type has three upgrades (left panel), researched once a building of that type stands, for example Tower Shields (swordsmen take 30% less arrow damage) or Couched Lances (cavalry charges hit 50% harder).
- One upgrade per unit type researches at a time. If you are short of gold, clicking an upgrade saves up for it (training holds back the cost); click again to cancel. Costs grow with game size (900–1,350 gold at 5k pop, 8× that at 20k).
- The AI researches for the unit types it fields most, favouring counters (Tower Shields against lots of archers, Hedgehog Drill against cavalry). From Normal up it only buys upgrades it can afford outright: saving up holds back training, and in tests that cost more than the upgrades were worth.
- The old automatic arms upgrade still spends large surpluses.

**The AI**
- **Difficulty:** pick the opponent at the top of the left panel (or `?ai=easy|normal|hard|brutal` in the URL); changing it restarts the match. Normal is the default.
  - **Easy:** slower to react, no raids, flanking or encirclement, holds back its army to save up for upgrades, and fights to the death.
  - **Normal:** counters your mix and retreats from lost fights, but doesn't raid or flank.
  - **Hard:** everything below.
  - **Brutal:** Hard with 30% more income (a cheat).
  - In AI-vs-AI matches each level beats the one below: Normal beat Easy 26–2, Hard beat Normal 27–1 and Brutal beat Hard 28–0, over 14 maps with sides swapped.
- It weighs local strength before committing: it attacks only with an army that matters and isn't walking into a bigger one. If it's beaten or badly outnumbered, it falls back to regroup.
- An enemy army near its attack force is its first target. If that army is too strong, it holds a defensive line at home instead.
- Otherwise it attacks the most valuable, weakly defended target: keeps under construction, expansions and villages. It goes for the main base only when clearly winning.
- It marches in a battle line, halts short of the target so the whole line arrives together, then attacks.
- **It surrounds bases.** Near an enemy base, with a clear edge over the defenders (but not an overwhelming one, when it just rolls over them), it splits its attack into 3 or 4 groups. One group holds the side it came from, and the others march round the outside to the flanks and rear. Every group closes in on the keep at once when all are in place, after a time limit, or as soon as any group gets caught in a fight, so no group is beaten on its own. Catapults stay with the main group, and reinforcements join it at a meeting point.
- Its cavalry swings round the flanks into enemy archers and siege once the lines meet.
- When a base is in real danger, it recalls its field army. It counts enemies within 180 m of a main base, so it sees an attack coming rather than only once it's inside.
- Cavalry raiders hunt enemy builders and unfinished buildings, and run from fights they can't win.
- It expands to sites that are near its own main base and far from the enemy's.
- It builds more troops when behind on army and invests in its economy when well ahead.
- In AI-vs-AI tests at 20k, matches end in about 20–36 minutes.

**Rally point**
- Press **O** at the cursor, or use the Rally point button and click the ground. Finished battalions then march there and line up instead of waiting at their base. **Shift+O** (or right-clicking the button) clears it.

**Veterancy**
- Battalions rank up from kills: Blooded, Veterans and Elite at 0.5×, 1.5× and 3× a full battalion's size in kills.
- Each rank adds 8% damage and health and shows as ★ on the battalion's card and label.
- Merged battalions keep the higher rank.

## Architecture: battalion-level combat (multiplayer-ready)

The game is split the way a client/server multiplayer game would be:

- **`src/core/sim.ts`: authoritative simulation (would run on the server).** It knows only battalions: soldier count, anchor, facing, width, orders and stance. It works out combat per battalion:
  - **Melee:** happens when two formation rectangles touch. Damage depends on how many soldiers fit along the contact edge (pikes fight two ranks deep), unit-type counters, flank and rear bonuses (×1.5 and ×2), and a one-off cavalry charge hit.
  - **Volleys:** archers and siege fire volleys. Hits scale with distance and how tightly packed the target is, and land after the projectile's flight time.
  - **Everything else:** towers, the economy, the self-building base, villages and rewards.

  Each tick it emits a small list of events: spawn, death, volley, gone.
- **`src/core/soldiers.ts`: visual soldiers (each client, never networked).** It places, animates and removes individual soldiers to match the battalion state and events. It also matches the authoritative soldier count every tick, so a client that drops events (or joins late) catches up from state alone.
- **`src/core/net.ts`: wire format.** It encodes a binary snapshot (20 bytes per battalion, plus buildings and villages) and sizes the events. `NetMeter` measures real bytes per second, shown at the top-left of the screen. No transport is connected yet.
- **`src/core/game.ts`:** runs both halves locally for single-player.

Measured in a 4,600-soldier battle (78 battalions):
- Snapshots: 1.3–2 KB at 4 per second.
- Total server-to-client traffic: about 5.5–8 KB/s, including events.
- Simulation cost: 0.43 ms per tick, down from about 4 ms when every soldier was simulated.
- The soldier visuals cost about 2.5 ms per tick on the client.
## Balance (Battalions)

How the unit types counter each other:

- **Pikes** stop cavalry.
- **Cavalry** runs down swords, archers and catapults.
- **Swords** beat pikes and carry shields, so arrows do 30% less to them.
- **Archers** lose every head-on fight, but behind a melee line they decide battles.
- **Catapults** break buildings.

Measured with equal-cost armies:

- Every single-type army loses to the default mix (all-sword only narrowly).
- Infantry plus archers beats the plain mix.
- Melee is resolved simultaneously, and turn order alternates each tick, so neither team moves first.
- The map is mirrored between the two bases.

Pacing, from AI-vs-AI matches:

- Armies fill up by about 10–15 minutes.
- Matches end in 20–33 minutes.

Other mechanics:

- **Arms upgrades:** gold the base can't spend on production buys an automatic Arms upgrade, up to 10 times (+6% hp and damage each).
- **Extra producers:** surplus gold also makes the base build more production buildings until the population cap is near.

Controls added in this pass:

- **Mixed selections:** right-dragging forms a battle line: melee on the drag, archers behind, cavalry on the flanks, catapults at the back. Hold Shift for a single plain line.
- **J:** re-forms the selection into a battle line where it stands.
- **O:** sets a rally point that new battalions march to. Shift+O clears it.
## Scale: 20k per side (Battalions)

Battalions runs at a population cap of 20,000 per side.

**The map** is 900 m (was 600) and has 13 villages. It also has 6 mirrored expansion sites, shown as dashed rings.

**Expansion bases**
- To found one, move troops onto a site with no enemies within 50 m and press **T** (700 gold).
- A keep goes up over 30 s. After that, the self-building base grows across all your bases: each picks the nearest free slot, so expansions fill in alongside the main base.
- Every extra base allows more farms, producers and towers.
- You lose when your last keep falls.
- The AI expands too, to up to 4 bases.

**Scaling**
- In big games, income and training batch sizes grow with the population cap (`Sim.scale`, up to 4×).
- Battalions are twice as big: 192 pikes, 160 swords, 128 archers, 80 cavalry and 12 catapults.
- Idle half-empty battalions of the same type standing near each other merge automatically.
- Lines too short for the selection wrap into several rows, so big armies form deep battle lines instead of thin columns.

**Soldier motion**
- Soldiers steer toward slots on a smoothed copy of their battalion's position and facing, with eased velocity. They don't snap or overshoot.
- Soldiers only push each other apart where two formation rectangles actually overlap.
- Settled formations skip the per-soldier update entirely.

Measured with 39,000 soldiers in a full battle (in-app browser):
- 54–56 fps.
- The battalion simulation costs about 2 ms per tick. Soldier visuals cost about 3 ms per tick when idle and 10–14 ms in heavy melee.
## AI lab

Tools for tuning the army AI fast, without playing a match each time.

**Headless runs.** `npm run lab -- <scenario>` runs a ready-made situation in Node, several seeds in parallel. A 6-minute siege takes about a second. Each run prints its outcome, a score and the metrics that matter for army control.

```
npm run lab -- list                                  scenarios, options, every AI param
npm run lab -- siege --seeds 1-10                    10 seeds with the current AI
npm run lab -- siege --b siege=0                     compare a variant seed by seed (B - A)
npm run lab -- field --vs --b flank=0                head to head, sides swapped per seed
npm run lab -- defend --seeds 3 --trace              print every AI decision
npm run lab -- siege --opt army=50,def=10 --replay   save replays for the viewer
```

**Scenarios.** Each one starts mid-game, with the economy frozen unless you pass `--opt econ=1`:

- **siege:** an AI army attacks a built-up base with towers and a home guard.
- **field:** two equal armies meet in the open.
- **defend:** the AI holds its base against a scripted attack while part of its army is away.
- **match:** a whole game from the start, about a minute each.

**Tuning knobs.** The army AI's numbers are in `DEFAULT_AI` (`src/core/ai.ts`): wave thresholds, retreat odds, siege ring, arm count, flanking and so on. You can override any of them with `--a` or `--b`.

**Metrics.**
- `cover`: how much of the circle round the keep the attackers cover, in degrees (360 = fully surrounded).
- `idle`: the share of the wave standing around doing nothing.
- `lossFrac`: the share of each army lost.
- `assaultAt`: when the joint assault began.

**Viewer.** With `npm run dev` running, open http://localhost:5173/lab.html. It shows a top-down map with:
- battalions, colored by team and role (wave battalions solid);
- AI decisions drawn on the map: target, siege ring, each arm's route, meeting point;
- the decision log (click an entry to jump to that moment);
- a strength chart.

It can also:
- run any scenario live at ½× to max speed, or play a replay saved with `--replay` (`?replay=/lab-out/...json`);
- scrub back, step frame by frame, pan and zoom, and click a battalion to see its role, state and current order.

**Skill levels in the lab.** `--a @hard`, `--b @easy,think=3` and so on use a level's preset as a starting point. Test the ladder with `npm run lab -- match --vs --a @hard --b @normal`.

**What tuning found so far** (full matches, 16 per test, sides swapped):
- Saving up for upgrades was the biggest weakness. The AI with it lost 16–0 to the same AI that buys only what it can afford.
- Slower reactions (deciding every 6 s instead of 2 s) lost 3–13. Waiting for a bigger edge before attacking lost 0–16.
- Raids, the counter-mix, expanding and flanking each won 10–12 of 16. Retreat and recall thresholds made no difference.
- In the siege scenario, encircling first lost to a plain assault on 10 of 10 seeds, because the first group in place fought alone. Converging as soon as any group is in a fight fixed it: keep taken in 140 s instead of 183 s, with fewer losses.
- With two evenly matched AIs, the map and side decide most matches, so small changes show up as 8–8. Use more seeds, or the short scenarios, for fine tuning.

**Code.** `src/lab/` holds `scenarios.ts`, `run.ts` (stepping, metrics, replay frames), `cli.ts` and `viewer.ts`. `tools/lab.mjs` bundles the lab for Node with esbuild. Output goes to `lab-out/`.

## Looks

The game opens in the **Realistic** look (`src/looks/realistic/`). Other looks are in the "Look:" menu, or use `?look=<folder>`; `?look=standard` is the plain low-poly renderer.

Realistic has two weathers:
- **Y** switches between golden evening and grey morning. `&weather=grey` starts in grey.
- **N** turns the rain on or off in grey morning. `&rain=0` starts without it.

Its detail levels scale with the viewport height, so full-screen costs more than a small window. To measure a look, run `await benchPrepare(780, 20000)` in the browser console until it reports `done`, then `await benchMeasure()`.

## Battlefield visuals

Everything here works per battalion or as a single ground texture, never per soldier. In `src/render/effects.ts` it costs under 1 ms a frame in a late-game battle with 20k soldiers.

- **Banners.** Every battalion carries a standard in team colours, with an emblem for its type (pike, swords, bow, horseshoe, stone). It gains gold trim once the battalion ranks up, shakes in melee, and leans over as the battalion is cut below 40%. Banners grow as you zoom out so they stay readable.
- **Dust.** Marching columns raise dust, cavalry far more than foot. Melee lines throw up churned dirt and sparks. Damaged buildings smoke, destroyed ones collapse in a cloud, and catapult stones burst on impact.
- **The ground remembers.** A 512×512 wear map over the playable area records three things:
  - traffic, which wears roads where armies and builders keep walking;
  - fighting and deaths, which churn the ground to mud;
  - fire, which leaves scorch marks and craters.
  Grass slowly grows back: unused roads fade over about 20 minutes, mud over about 8 and scorch over about 40.
- **War table.** Zoom far out (camera distance above about 380 m, fully at 560 m) and the map turns to parchment with contour lines, on a wooden table. Soldiers and trees give way to team-coloured tokens the size of each formation, with the banner pinned on top. Your orders show as curved painted arrows, one per group heading the same way and thicker for more men; attack orders are in red ink.

## Code map

- `src/core/ai.ts`: the computer opponent. It uses the same sliders and orders a player has, counters the player's mix, captures villages and attacks in waves.
- `src/core/tactics.ts`: `formArmy` builds a battle line: melee in front, archers behind, cavalry on the flanks, siege at the back.
- `src/core/terrain.ts`, `src/core/grid.ts`: the heightmap and forest map, and a uniform spatial grid (counting sort).
- `src/render/scene3d.ts`, `src/render/models.ts`: the instanced 3D renderer. Every model is built from primitives, so the voxel style is the same model with boxes snapped to a 0.1 grid.
- `src/main.ts`: the game's controls and UI (selection, formation dragging, battalion cards, founding bases).

## Performance

See the numbers under "Scale" above. The sim runs at 20 ticks per second, and rendering interpolates between ticks.

**Rendering cost at scale (Standard look).** Each frame draws only the soldiers inside the view, with a 4 m margin. Soldiers far from the camera use a low-detail model:
- about 40% of the triangles;
- no shadow;
- used beyond 0.24 × the viewport height in metres, roughly where a soldier is under 10 px tall.

Trees sit in 8×8 map tiles, so off-screen tiles are skipped in both the main pass and the shadow pass. Shadows use plain PCF filtering.

Measurement: 13 minutes into a Hard-vs-Hard match, 21k soldiers, 1600×900 view.
- GPU time went from 8.5 ms to 2–5 ms a frame (the 8.5 ms "before" figure was measured in a 687×897 view).
- Soldier triangles went from about 3M a pass to a few hundred thousand.

## Live campaign

`/campaign.html` is the current direction: a live (not turn-based) war across a realm. Zoom sets the pace of the map, from a day every 5 seconds down to battle pace (− and + change the speed), and the realm keeps going at battle pace while you command a battle. A day on the map is always worth 22 seconds of battle. It blends the Two Clocks and Time Lens prototypes below.

### Prototypes

**On the map**
- The map is a wargame table: a sculpted board in a wooden frame, towns on scenic bases and armies as painted miniatures whose base rims show their side. It is drawn in `src/campaign/realm/mapView.ts`; the table and the things lying on it are in `tabletop.ts`. Each town is ringed by a patchwork of hedged fields that spreads as its people grow; forests are stands of pine (on high ground) and broadleaf with dark floors, lone oaks and copses dot the open country, mountains show crags and scrub up close, and lakes lie in dips with wandering shores.
- Scroll in on (or double-click) any battle, town or army to go down to it; scroll out or press M to come back. Space pauses on the map; in the close-up view P pauses and Space shows placements. A marching army keeps marching while you watch it, and if somebody attacks the place you are looking at, you are there for the battle.
- **Towns run themselves.** People settle, and the town builds as they do: houses one after another, then a barracks, an archery range, a church, a market, stables, a siege workshop, towers, and walls from 3,000 people (12 days). It goes from hamlet to village, town, city and great city. Visit one to watch: crews walk to the sites and hammer, and everything rises bit by bit. The rules are in `src/campaign/realm/town.ts`.
- **Settlements grow the way medieval ones did** (`src/campaign/realm/streets.ts`). A hamlet is a few farmsteads and a chapel by the road, with strip fields around. As it grows, houses line the road with long narrow plots behind, the road widens into a market beside the church, lanes fill in, later comers build on the garden plots, the wall goes up around what is there (the ground inside not yet built on is gardens, orchards and paddocks, and plots marked out for houses to come), and ribbons of houses follow the roads outside. Every town has its own plan, and its own wall: straight runs between corners, longer one way than the other, with a gate where each road goes out (`Outline` in `src/core/walls.ts`; sieges, gates and the overview map all follow it). Houses, church and walls are true to size: a cottage is 9 × 5 m, a walled town about 300 m across.
- **Castles** stand only in capitals and forts, at the edge with their backs to the wall. Their courtyard wall is solid: battalions file in and out by its gate. Elsewhere the church is the heart of the town: the town is lost if it falls.
- **Armies raise themselves.** Every town trains battalions while there is gold. They join an army resting there; 4 battalions without one make a new army, or march out to reinforce the weakest army when there are already 6. Both sides live by the same rules.
- **Support.** Each town keeps a limited number of battalions in the field: 4 (a capital 9) plus one for every 900 people. Battalions belong to the town that raised them, and losing one makes room for another. If the town falls, other towns with room take its battalions on. Garrisons don't count.
- **Priority and training** are the two choices for a town, in its panel and while visiting. Priority: *Development* (grows 50% and builds 60% faster, trains at half speed), *Balanced*, or *Troops* (trains 80% faster, supports a quarter more, grows and builds at half speed). Training: *Auto*, or any mix of kinds, trained in equal shares. A kind needs its building first. Switching away from what is in training sends those men home and gives the gold back.
- **The practice yard** stands outside the gate. Recruits walk out to it, drill, and march off to their army when they are done. *Watch the training* in a visit goes there.
- **Splitting an army.** *Split* (or X) in an army's panel: choose how many battalions of each kind go, starting from half. They form a new army under a leader of its own beside the old one, which carries on with its orders. *Join armies* puts two that stand together back into one.
- **Rally points.** Each town can send its new battalions to a place on the map or to another of our towns: *Rally point* in its choices, or select the town and right-click. Every finished battalion sets out at once, joins the army resting there, or waits there for the next ones as a new army. Right-click the town itself, or *Clear*, to keep them at home. Moving the point turns round whoever is still on the road.
- **Leaving a battle.** The captain keeps your line and your orders as they are and only sends men who are close to the enemy into the fight (an attack nobody presses goes on after 90 seconds). Groups and the view are as you left them when you come back. A second enemy army that arrives while the first runs, or within two days of it, continues the same battle on the same field.
- **Morale in battle.** Each battalion has morale (the thin bar on its card, and the mood when you point at it). It falls with losses, enemies in the flank or rear, long odds, cavalry charges and friends breaking nearby, and recovers when the men are left alone. At zero the battalion breaks: it runs in a loose crowd and ignores orders. If it gets clear it rallies and obeys again; after a third break, or with under a fifth of its men left, it leaves the field. Defenders of a town are steadier, and veterans hold longer. The rules are in `src/core/morale.ts`; the main game doesn't use them.
- **After a defeat** the army runs from the field towards its nearest town, first as a crowd, then closing up again (the gold bar under its name). It takes 0.4 days after an ordered retreat, 1 to 2.3 after a rout, and less by an own town. Orders given meanwhile are carried out when it rallies. Enemies can't catch it until 1.5 days later. Morale comes back over the next days, fastest in an own town, and a shaken army breaks sooner.
- **Sieges.** An army sent to a walled town camps around it and starts on ladders. Its panel (or the town's) shows what is ready and adds *Ladders* (0.45 days), a *Battering ram* (1.1) or a *Siege tower* (2.2); more men build faster. *Assault now* starts the battle with what there is. A besieged town earns, trains and grows nothing, and goes hungry from the third day. Go down to it to see the camp and the carpenters. Relief armies fight the besiegers in the open. The computer does the same to you.
- **Walls.** Foot and archers can stand on them: they shoot 30% further, take half the arrows and throw stones on whoever is below. Attackers come over by ladder (hard against a manned wall) or siege tower (on equal terms), clear the wall walk, go down the stairs, and open the gates from within. A ram breaks a gate quickly and its roof stops most arrows; bare hands take far longer; only catapults bring walls down. The rules are in `src/core/siege.ts`.
- **Everything can be destroyed:** houses, church, market, workshops, towers, keep, walls, tents. Right-click a house to burn it; fire can spread, and stray catapult stones hit whatever is there.
- **Repairs.** A town keeps exactly the damage the battle left. Crews clear the ruins and rebuild: walls first, then keep, towers and workshops, and houses last. Workshops in ruins can't train, and a wall with a gap doesn't stop an army. Visit to watch.

**Battle controls** (the same in the main game)

| | |
|---|---|
| Click / drag a box | Select. Ctrl adds, double-click takes all of a kind in view, Ctrl+A everybody |
| Unit cards | Click selects, Ctrl toggles, Shift takes a range, double-click goes there |
| Right-click | March; on an enemy unit, gate, wall or house: attack it. On our own wall: man it. Twice: run |
| Right-drag | Draw the line; every man's place is shown. Shift: one plain line |
| Alt + right-drag | Move the formation as it stands, facing the way you drag |
| Ctrl + an order | Attack anybody on the way |
| Backspace, R, G, F, L, K | Halt, run/walk, guard, fire at will, loose order, skirmish |
| U | Send foot and archers up onto the nearest wall |
| Ctrl+G, Ctrl+1-9, 1-9 | Lock group, make a group, recall it |
| Space (hold) | Show where every unit is ordered to stand |
| P, − and + | Pause (orders still work), battle speed |
| Middle-drag, screen edges | Turn and tilt the view, pan |

Running wears men out (the thin bar on the card), and winded men fight worse.

**The dead** fall according to what killed them (a blow, an arrow, a stone, a cavalry charge) and stay on the field. Where many die they pile up into heaps, and the living have to climb over: men slow down on the way up, and whole formations slow down too, to half speed at worst. A breach choked with bodies helps the defenders. The oldest bodies sink away after 5 minutes of battle, or sooner once about 6,000 lie there.

Three earlier takes on a live campaign where zooming out shows armies marching across a realm. With the dev server running, open:

- `/oneworld.html`: One World. One 3.6 km map at one scale on one clock; zooming out is only a camera move.
- `/twoclocks.html`: Two Clocks. A realm map that never stops; zoom into a battle to command it while the realm moves at a quarter of map speed.
- `/timelens.html`: Time Lens. Same realm, but zoom sets the speed of time, down to real time in battle.

Code is in `src/campaign/oneworld` and `src/campaign/realm` (shared by the last two and the live campaign; `time.ts` holds their time rules). `node tools/realm.mjs 1 5 600` plays computer-only campaigns for seeds 1-5 without graphics.
