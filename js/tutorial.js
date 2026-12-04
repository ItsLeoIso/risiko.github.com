// Interactive tutorial: a coach card that follows the real game for the player's first two rounds,
// telling them what to do next, pointing at territories on the map and at buttons in the panel.
import { owned, continentBonus, bestSet, setValue, canFortify } from './game.js';
import { bestReinforce, bestAttack, bestFortify } from './bot.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const b = (s) => `<b>${esc(s)}</b>`;

export class Coach {
  /**
   * env: {
   *   state(): game state, map(): map, board(): Board, ui: selection state, actor(): player index acting on this device or -1,
   *   mine(): player indices this device controls, colorOf(p): css colour, pause(bool): hold computer players, done(): called when it ends
   * }
   */
  constructor(env) {
    this.env = env;
    this.active = false;
    this.el = document.createElement('section');
    this.el.className = 'coach';
    this.el.setAttribute('aria-live', 'polite');
    this.el.setAttribute('aria-label', 'Tutorial');
    this.el.hidden = true;
    document.getElementById('board-wrap').append(this.el);
  }

  start() {
    this.active = true;
    this.seen = new Set();
    this.prev = null;
    this.myTurnsDone = 0;
    this.finished = false;
    this.lastBattle = null;
    this.lastKey = '';
    this.el.hidden = false;
    this.update();
  }

  stop() {
    this.active = false;
    this.el.hidden = true;
    this.el.innerHTML = '';
    this.focus(null);
    this.env.board()?.hint([]);
    this.env.pause(false);
  }

  skip() {
    this.stop();
    this.env.done(false);
  }

  ack(id) {
    this.seen.add(id);
    this.update();
  }

  focus(selector) {
    document.querySelectorAll('.coach-focus').forEach((e) => e.classList.remove('coach-focus'));
    if (!selector) return;
    for (const sel of [].concat(selector)) {
      const e = document.querySelector(sel);
      if (e) e.classList.add('coach-focus');
    }
  }

  /** Called after every render of the game. */
  update() {
    if (!this.active) return;
    const s = this.env.state();
    if (!s) return;
    const mine = this.env.mine();
    // count the player's completed turns (opening deployment does not count)
    const prev = this.prev;
    if (prev && prev.seq !== s.seq) {
      if (prev.turn !== s.turn && mine.includes(prev.turn) && prev.phase !== 'setup') {
        this.myTurnsDone++;
        if (prev.round >= 2) this.finished = true;
      }
    }
    this.prev = s;
    if (s.battle && mine.includes(s.battle.attacker) && !this.seen.has('dice')) this.lastBattle = s.battle;
    if (s.phase === 'gameover' || !mine.some((p) => s.players[p].alive)) { this.stop(); return; }
    const step = this.finished ? this.finale() : this.pick(s);
    this.show(step, s);
  }

  show(step, s) {
    const board = this.env.board();
    board.hint(step.hint || []);
    this.focus(step.focus || null);
    if (step.open) document.querySelector(step.open)?.setAttribute('open', '');
    // computer players wait while a step that needs reading is open
    this.env.pause(!!step.next && step.hold !== false);
    const round = Math.min(2, Math.max(1, s.round || 1));
    const key = [step.id, step.title, step.text, step.next, round].join('|');
    if (key === this.lastKey) return;
    this.lastKey = key;
    const tag = s.phase === 'setup' ? 'Training · opening deployment' : `Training · round ${round} of 2`;
    this.el.innerHTML = `
      <div class="coach-head"><span class="coach-tag">${tag}</span><button type="button" class="coach-skip">Skip tutorial</button></div>
      <h3>${esc(step.title)}</h3>
      <div class="coach-body">${step.text}</div>
      ${step.next ? `<div class="coach-foot"><button type="button" class="btn primary coach-next">${esc(step.next)}</button></div>` : ''}`;
    this.el.querySelector('.coach-skip').addEventListener('click', () => this.skip());
    const next = this.el.querySelector('.coach-next');
    if (next) {
      next.addEventListener('click', () => (step.onNext ? step.onNext() : this.ack(step.id)));
      if (!this.el.contains(document.activeElement)) next.focus({ preventScroll: true });
    }
    this.el.classList.remove('pop');
    void this.el.offsetWidth;
    this.el.classList.add('pop');
  }

  finale() {
    return {
      id: 'finale',
      title: 'Training complete!',
      text: `<p>You have played two full rounds. You know how to:</p>
        <ul><li>deploy reinforcements (and trade cards for more),</li><li>attack with dice and move into captured land,</li><li>move troops once at the end of your turn.</li></ul>
        <p>Hold whole theatres for big bonuses, and keep your borders strong. The ${b('Rules')} link at the bottom of the panel has everything in one place.</p>`,
      next: 'Continue the game',
      onNext: () => { this.stop(); this.env.done(true); },
    };
  }

  pick(s) {
    const map = this.env.map();
    const T = map.territories;
    const ui = this.env.ui;
    const mine = this.env.mine();
    const me = this.env.actor();
    const p = me >= 0 ? me : mine[0];
    const col = this.env.colorOf(p);
    const swatch = `<span class="coach-swatch" style="background:${col}"></span>`;
    const second = this.myTurnsDone >= 1; // second round: shorter hints

    if (!this.seen.has('welcome')) {
      return {
        id: 'welcome', title: 'Welcome, commander',
        text: `<p>This is the world, split into ${b(T.length + ' territories')}. The colour of a territory shows who holds it; the number on its counter is how many armies are there.</p>
          <p>You are ${swatch}${b(s.players[p].name)}. Your territories are circled on the map. Drag to move around, scroll or pinch to zoom.</p>
          <p>Goal: take ${b('every')} territory on the map.</p>`,
        next: 'Next', hint: owned(s, p),
      };
    }
    if (!this.seen.has('theatres')) {
      return {
        id: 'theatres', title: 'Theatres mean bonus troops',
        text: `<p>Territories are grouped into ${b(map.continents.length + ' theatres')} (continents). Hold a whole theatre and you get its bonus in extra troops at the start of every turn.</p>
          <p>The list on the right shows who holds what. Small theatres such as ${b('South America')} or ${b('Oceania')} are easier to take and defend.</p>`,
        next: 'Got it', focus: '.continents-box', open: '.continents-box',
      };
    }

    if (me < 0) return this.watching(s);

    switch (s.phase) {
      case 'setup': {
        const t = bestReinforce(map, s, me);
        return {
          id: 'setup', title: 'Deploy your starting troops',
          text: `<p>You have ${b(s.setupLeft[me])} troops left. ${b('Click one of your territories')} to put an army there. Players take turns until everyone has deployed.</p>
            <p>Tip: stack troops on the front line, where you border enemies. The pulsing circle is a good spot: ${b(T[t].name)}.</p>
            <p class="coach-small">Use ${b('+5')} or ${b('All')} to place faster, or ${b('Deploy the rest automatically')}.</p>`,
          hint: [t], focus: '#action',
        };
      }
      case 'reinforce': {
        if (!this.seen.has('phases')) {
          return {
            id: 'phases', title: "It's your turn",
            text: `<p>Every turn has three phases, shown at the top of the panel:</p>
              <ol><li>${b('Reinforce')}: deploy new troops.</li><li>${b('Attack')}: roll dice to take enemy territory.</li><li>${b('Fortify')}: move troops once, then your turn ends.</li></ol>`,
            next: "Let's go", focus: '#steps',
          };
        }
        const hand = s.players[me].cards;
        if (hand.length && !this.seen.has('cards')) {
          return {
            id: 'cards', title: 'You earned a card',
            text: `<p>Because you captured territory last turn, you got a card. Cards show ${b('Infantry')}, ${b('Armour')}, ${b('Air Force')} or ${b('Special Ops')} (which counts as anything).</p>
              <p>Collect a set of three (three the same, or one of each) and trade it at the start of a turn for 4 to 12 extra troops. With 5 cards you must trade.</p>`,
            next: 'Got it', focus: '#hand',
          };
        }
        const set = hand.length >= 3 ? bestSet(map, s, me) : null;
        if (set) {
          const picked = [...ui.cards];
          const ready = picked.length === 3 && setValue(picked.map((i) => hand[i].kind));
          return {
            id: 'trade', title: 'Trade your cards',
            text: ready
              ? `<p>That's a valid set. Press ${b('Trade')} to turn it into troops.</p>`
              : `<p>You have a set! Click three matching cards (or press ${b('Best set')}), then trade them for ${b(set.value)} extra troops.</p>`,
            focus: '#hand',
          };
        }
        const t = bestReinforce(map, s, me);
        const n = owned(s, me).length;
        const { bonus } = continentBonus(map, s, me);
        return {
          id: 'reinforce', title: second ? 'Reinforce' : 'Deploy reinforcements',
          text: second
            ? `<p>Place your ${b(s.reinforcements)} new troops. Suggested: ${b(T[t].name)}.</p>`
            : `<p>You get ${b(s.reinforcements)} troops: one for every 3 territories you hold (${n} → ${Math.max(3, Math.floor(n / 3))}, never less than 3)${bonus ? `, plus ${b(bonus)} for the theatres you hold` : ''}.</p>
              <p>${b('Click your territories')} to deploy them. Put them where you plan to attack: ${b(T[t].name)} is pulsing.</p>`,
          hint: [t], focus: '#action',
        };
      }
      case 'attack': {
        const battle = this.lastBattle;
        if (battle && !this.seen.has('dice')) {
          return {
            id: 'dice', title: 'How the dice work',
            text: `<p>Both sides roll; the dice are in the panel. The highest dice are compared in pairs: each time the attacker is higher, the defender loses an army. ${b('Ties go to the defender')}.</p>
              <p>The attacker rolls up to 3 dice (one fewer than their armies); the defender up to 3 as well (as many as they have armies).</p>
              <p>Your last roll: you lost ${b(battle.attLoss)}, they lost ${b(battle.defLoss)}${battle.conquered ? `, and ${b(T[battle.to].name)} fell` : ''}.</p>`,
            next: 'Got it', focus: '#dice',
          };
        }
        if (ui.sel < 0) {
          if (s.conquered && !this.seen.has('conquered')) {
            return {
              id: 'conquered', title: 'Nice work',
              text: `<p>You took a territory this turn, so you will get a ${b('card')} when your turn ends.</p>
                <p>You can keep attacking, or press ${b('Done attacking')} to move on. Don't spread too thin: every territory you hold needs defending.</p>`,
              next: 'Got it', focus: '#action .btn.primary',
            };
          }
          const a = bestAttack(map, s, me) || this.someAttack(s, me);
          if (!a) {
            return {
              id: 'noattack', title: 'No good attacks',
              text: `<p>None of your territories can attack with good odds right now. Press ${b('Done attacking')} to move on.</p>`,
              focus: '#action .btn.primary',
            };
          }
          return {
            id: 'attack-from', title: second ? 'Attack' : 'Time to attack',
            text: second
              ? `<p>Pick a territory to attack from, then a target. ${b(T[a.from].name)} looks strong.</p>`
              : `<p>Attacks come from one of your territories with ${b('at least 2 armies')} (one always stays behind), into a neighbouring enemy territory. Dashed lines over the sea count as borders.</p>
                <p>${b('Click ' + T[a.from].name)} (${s.armies[a.from]} armies) to attack from there.</p>`,
            hint: [a.from],
          };
        }
        if (ui.target < 0) {
          const targets = T[ui.sel].adj.filter((n) => s.owner[n] !== me).sort((x, y) => s.armies[x] - s.armies[y]);
          const best = targets[0];
          return {
            id: 'attack-target', title: 'Pick a target',
            text: `<p>Enemy neighbours of ${b(T[ui.sel].name)} have a yellow dashed outline. ${b('Click one')} to target it. Weakly held ones are best: ${b(T[best].name)} has ${s.armies[best]}.</p>`,
            hint: best !== undefined ? [best] : [],
          };
        }
        return {
          id: 'attack-roll', title: 'Roll the dice',
          text: second
            ? `<p>${b('Attack')} rolls once, ${b('Blitz')} keeps rolling. You can stop any time.</p>`
            : `<p>${b(T[ui.sel].name)} (${s.armies[ui.sel]}) against ${b(T[ui.target].name)} (${s.armies[ui.target]}).</p>
              <p>More dice means better odds; you can roll up to 3 (one fewer than your armies). Press ${b('Attack')} to roll once, or ${b('Blitz')} to keep rolling until the territory falls or you run low.</p>`,
          focus: '#action',
        };
      }
      case 'occupy':
        return {
          id: 'occupy', title: `${T[s.pending.to].name} captured!`,
          text: `<p>Now move troops in from ${b(T[s.pending.from].name)}: at least ${s.pending.min}, at most ${s.pending.max}. Moving more lets you keep attacking from the new territory; leaving some behind protects the old one.</p>`,
          focus: '#action', hint: [s.pending.to],
        };
      case 'fortify': {
        if (ui.sel < 0) {
          const f = bestFortify(map, s, me);
          return {
            id: 'fortify', title: second ? 'Fortify' : 'Last step: fortify',
            text: second
              ? `<p>Move troops once, or press ${b('End turn')}.${f ? ` ${b(T[f.from].name)} has troops doing nothing.` : ''}</p>`
              : `<p>You may make ${b('one')} troop move: from one of your territories to another one linked through your land. Use it to bring idle troops from safe territories to the front.</p>
                <p>${f ? `${b('Click ' + T[f.from].name)}: its ${s.armies[f.from]} armies have no enemies next to them.` : 'Click a territory to move from'}, or press ${b('End turn')} to skip.</p>`,
            hint: f ? [f.from] : [], focus: f ? null : '#action .btn.primary',
          };
        }
        if (ui.fortTo < 0) {
          const f = bestFortify(map, s, me);
          const dest = f && f.from === ui.sel ? f.to : owned(s, me).find((t) => t !== ui.sel && canFortify(map, s, ui.sel, t));
          return {
            id: 'fortify-to', title: 'Where to?',
            text: `<p>Destinations you can reach are outlined. ${dest !== undefined ? `${b(T[dest].name)} borders the enemy: a good choice.` : ''}</p>`,
            hint: dest !== undefined ? [dest] : [],
          };
        }
        return {
          id: 'fortify-move', title: 'Move and end your turn',
          text: `<p>Choose how many to move with the slider, then press ${b('Move and end turn')}.</p>`,
          focus: '#action .btn.primary',
        };
      }
    }
    return { id: 'idle', title: 'Carry on', text: '<p>Keep going!</p>' };
  }

  watching(s) {
    const pl = s.players[s.turn];
    if (s.phase === 'setup') {
      return { id: 'wait-setup', title: 'Opponents are deploying', text: `<p>${b(pl.name)} is placing troops. It will be your go again in a moment.</p>` };
    }
    if (!this.seen.has('watch')) {
      return {
        id: 'watch', title: `${pl.name}'s turn`,
        text: `<p>Now it's your opponent's turn. Watch the map: ${b('red arrows')} are attacks, ${b('blue dashed arrows')} are troop moves. Each battle's dice appear in the panel, and the Dispatches list everything that happens.</p>`,
        next: 'Watch them play', focus: '#log',
      };
    }
    return {
      id: 'wait', title: `${pl.name} is playing`,
      text: `<p>${this.myTurnsDone >= 1 ? 'Round 2 is underway.' : 'Your turn comes next round.'} Hover over any territory to see who holds it and how many armies are there.</p>`,
    };
  }

  someAttack(s, me) {
    const T = this.env.map().territories;
    let best = null;
    for (const t of owned(s, me)) {
      if (s.armies[t] < 2) continue;
      for (const n of T[t].adj) {
        if (s.owner[n] === me) continue;
        const edge = s.armies[t] - s.armies[n];
        if (edge > 0 && (!best || edge > best.edge)) best = { from: t, to: n, edge };
      }
    }
    return best;
  }
}
