# Conquista: modern world war

A turn-based strategy game of world conquest on a hex map of the Earth, playable in the browser.
Command infantry, armour and air power across 72 territories in 8 theatres. Play against computer
generals, pass one device around, or play online with friends.

## Play

It is a static site with no build step, so GitHub Pages can host it: in the repository's
**Settings → Pages**, choose "Deploy from a branch", pick the branch and `/ (root)`, and open the URL
it gives you.

To run it locally:

```bash
npm start
```

Then open http://localhost:8080.

## Tutorial

When a game starts you are asked whether you know how to play. Pick the tutorial and a coach guides you
through your first two full rounds on the real board: it says what to click, makes the suggested
territory pulse and highlights the right button, then lets you carry on alone. You can skip it at any
time, or restart it from the **Tutorial** link at the bottom of the side panel.

## How a turn works

1. **Reinforce.** You get one army per three territories (at least 3), plus the bonus of every theatre
   you hold completely, plus whatever you trade in cards.
2. **Attack.** Pick one of your territories with 2+ armies, then an enemy neighbour. Dice decide each
   exchange; ties go to the defender. *Blitz* rolls until the territory falls. Dashed lines are sea lanes.
3. **Fortify.** Move troops once between connected territories; that ends your turn.

Take a territory during your turn to earn a card (Infantry, Armour, Air Force or Special Ops). Trade sets
of three for more troops. Hold every territory to win. Counters show unit-size marks like a military
map: `|` under 5 armies, `||` 5 to 9, `X` 10 to 17, `XX` 18 to 29, `XXX` 30 or more.

## Online play

The host's browser runs the game; friends join with the room code or invite link. Browsers connect
directly over WebRTC using [PeerJS](https://peerjs.com/) (bundled in `vendor/`). PeerJS's free public
server only introduces the players to each other. If the host reloads, the room reopens with the same
code and players reconnect. To try it in one browser, open two tabs with `?transport=local`.

## Code

| Path | What it does |
| --- | --- |
| `js/game.js` | Rules engine: pure functions from state + action to new state |
| `js/bot.js` | Computer opponent |
| `js/earth.js` | Earth territories, theatres, bonuses and sea lanes |
| `js/earth-mask.js` | Land/sea hex mask (generated) |
| `js/mapgen.js` | Hex grid, map building from the mask, random worlds |
| `js/render.js` | SVG board |
| `js/session.js`, `js/net.js` | Local, host and guest sessions; transports |
| `js/main.js` | Menus, lobby, controls, zoom and pan |
| `js/tutorial.js` | The tutorial coach |

Run the tests with `npm test`.

The land mask comes from Natural Earth 1:50m land polygons (public domain) via the `world-atlas`
package. To regenerate it after changing the grid in `js/earth-grid.js`:

```bash
npm install
```

```bash
npm run build:map
```

Fonts: Saira Stencil One and Barlow Semi Condensed (SIL Open Font License, see `fonts/`).
