'use strict';

const STORE_KEY = 'qem-host-key';
const STORE_URL = 'qem-join-url';
const params = new URLSearchParams(location.search);
const hostKey = params.get('k') || localStorage.getItem(STORE_KEY) || '';
if (params.get('k')) localStorage.setItem(STORE_KEY, hostKey);
const auth = { 'x-host-key': hostKey };

let state = null;
let addresses = [];
let joinUrl = '';
let shownKey = '';
let editing = false;
let revealTimer;
let refresh = () => {};

init();

async function init() {
  try {
    addresses = await api('/api/host/addresses', null, auth);
  } catch (err) {
    show(
      h('h1', { class: 'logo' }, '¿Quién es el más?'),
      h('p', { class: 'center lead' }, 'Para abrir la pantalla principal usa el enlace que aparece en la ventana del servidor.'),
      h('p', { class: 'center muted' }, err.message),
    );
    return;
  }
  // Si la página se abrió desde una dirección que no es localhost, esa ya sirve para el QR.
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  if (!local && !addresses.some((a) => a.url === location.origin)) {
    addresses.unshift({ url: location.origin, label: 'Esta página' });
  }
  const saved = localStorage.getItem(STORE_URL);
  joinUrl = addresses.some((a) => a.url === saved) ? saved : addresses[0].url;
  refresh = poll(() => api('/api/host/state', null, auth), update);
}

function update(next) {
  state = next;
  render();
}

async function action(name, extra = {}) {
  try {
    update(await api('/api/host/action', { action: name, ...extra }, auth));
    return true;
  } catch (err) {
    toast(err.message);
    return false;
  }
}

const button = (label, onclick, cls = '') => h('button', { class: `btn ${cls}`, onclick }, label);

function render() {
  if (editing) return;
  const key = JSON.stringify([state.phase, state.round, state.settings, joinUrl]);
  if (key !== shownKey) {
    shownKey = key;
    clearTimeout(revealTimer);
    const screens = { lobby: lobbyScreen, writing: writingScreen, voting: votingScreen, results: resultsScreen, final: finalScreen };
    screens[state.phase]();
  }
  updateLive();
}

// Partes que cambian cada segundo, sin redibujar la pantalla entera.
function updateLive() {
  const list = document.getElementById('players');
  const signature = JSON.stringify([state.phase, state.players]);
  if (list && list.dataset.signature !== signature) {
    list.dataset.signature = signature;
    const ready = (p) => (state.phase === 'voting' && p.voted) || (state.phase === 'writing' && p.done);
    list.replaceChildren(
      ...state.players.map((p) =>
        h(
          'li',
          {
            class: `chip ${p.online ? '' : 'offline'} ${ready(p) ? 'voted' : ''}`,
            style: { '--c': p.color },
          },
          `${p.emoji} ${p.name}`,
          ready(p) ? ' ✓' : '',
          h('button', { class: 'kick', title: `Sacar a ${p.name}`, onclick: () => action('kick', { id: p.id }) }, '×'),
        ),
      ),
    );
  }
  const count = document.getElementById('count');
  if (count) {
    count.textContent =
      state.phase === 'voting'
        ? `${state.players.filter((p) => p.voted).length} de ${state.players.length} ya votaron`
        : state.phase === 'writing'
          ? `${state.players.filter((p) => p.done).length} de ${state.players.length} terminaron`
          : `${state.players.length} ${state.players.length === 1 ? 'jugador' : 'jugadores'}`;
  }
  const written = document.getElementById('written');
  if (written) written.textContent = state.writtenCount;
  const voteNow = document.getElementById('vote-now');
  if (voteNow) voteNow.disabled = state.writtenCount === 0;
  const start = document.getElementById('start');
  if (start) start.disabled = state.players.length < 2;
  const clock = document.getElementById('clock');
  if (clock && state.remaining !== null) {
    clock.textContent = state.remaining;
    clock.classList.toggle('urgent', state.remaining <= 5);
  }
}

function lobbyScreen() {
  const select = h(
    'select',
    {
      'aria-label': 'Red para el código QR',
      onchange: (e) => {
        joinUrl = e.target.value;
        localStorage.setItem(STORE_URL, joinUrl);
        render();
      },
    },
    addresses.map((a) => h('option', { value: a.url, selected: a.url === joinUrl }, a.label)),
  );
  show(
    h('h1', { class: 'logo' }, '¿Quién es el más?'),
    h(
      'div',
      { class: 'lobby' },
      h(
        'section',
        { class: 'panel qr-panel' },
        h('h2', {}, 'Escanea y únete'),
        h('img', { class: 'qr', alt: `Código QR para entrar a ${joinUrl}`, src: `/api/host/qr?k=${hostKey}&url=${encodeURIComponent(joinUrl)}` }),
        h('p', { class: 'url' }, joinUrl),
        addresses.length > 1 && h('label', { class: 'muted small' }, '¿No carga? Prueba otra red: ', select),
      ),
      h(
        'section',
        { class: 'panel' },
        h('h2', { id: 'count' }),
        h('ul', { id: 'players', class: 'chips' }),
        modePicker(),
        h(
          'div',
          { class: 'actions' },
          h('button', { id: 'start', class: 'btn primary big', onclick: () => action('start') }, '¡Empezar! 🎉'),
          button('⚙️ Personalizar', openSettings, 'ghost'),
          button('📱 Controlar desde mi celular', showRemote, 'ghost'),
        ),
      ),
    ),
  );
}

// Este QR da el control del juego: solo se muestra cuando el anfitrión lo pide.
function showRemote() {
  const link = `${joinUrl}/?k=${hostKey}`;
  const overlay = h(
    'div',
    { class: 'overlay', role: 'dialog', 'aria-modal': 'true' },
    h(
      'div',
      { class: 'panel qr-panel' },
      h('h2', {}, 'Solo para el anfitrión 🤫'),
      h('p', { class: 'muted' }, 'Escanéalo con TU celular. Quien lo escanee podrá controlar el juego.'),
      h('img', { class: 'qr', alt: 'Código QR de anfitrión', src: `/api/host/qr?k=${hostKey}&url=${encodeURIComponent(link)}` }),
      button('Listo, ocultar', () => overlay.remove(), 'primary'),
    ),
  );
  document.body.append(overlay);
}

function modePicker() {
  const modes = [
    ['clasico', '🎲 Preguntas del juego', 'Salen del banco de preguntas'],
    ['propias', '✍️ Preguntas de ustedes', 'Cada quien escribe las suyas en su celular'],
  ];
  return h(
    'div',
    { class: 'modes' },
    modes.map(([mode, title, detail]) =>
      h(
        'button',
        {
          class: `mode ${state.settings.mode === mode ? 'selected' : ''}`,
          'aria-pressed': String(state.settings.mode === mode),
          onclick: () => action('settings', { mode }),
        },
        h('strong', {}, title),
        h('span', {}, detail),
      ),
    ),
  );
}

function writingScreen() {
  show(
    h('h1', { class: 'logo' }, '¡A escribir! ✍️'),
    h('p', { class: 'center lead' }, `Cada quien escribe hasta ${state.settings.perPlayer} preguntas en su celular`),
    h('div', { class: 'big-counter' }, h('span', { id: 'written' }), h('small', {}, 'preguntas listas')),
    h('p', { id: 'count', class: 'center lead' }),
    h('ul', { id: 'players', class: 'chips centered' }),
    h(
      'div',
      { class: 'actions centered' },
      h('button', { id: 'vote-now', class: 'btn primary big', onclick: () => action('vote_now') }, 'Empezar a votar 🗳️'),
      button('Volver a la sala', () => action('lobby'), 'ghost'),
    ),
  );
}

function openSettings() {
  editing = true;
  const s = state.settings;
  const boxes = state.categories.map(({ name }) =>
    h('input', { type: 'checkbox', value: name, checked: s.categories.includes(name) }),
  );
  const custom = h('textarea', { rows: 6, value: s.custom.join('\n'), spellcheck: true, placeholder: '¿Quién es el más…?' });
  const choice = (options, current) =>
    h('select', {}, options.map(([value, label]) => h('option', { value, selected: value === current }, label)));
  const rounds = choice([[10, '10'], [15, '15'], [20, '20'], [30, '30'], [50, '50'], [0, 'Todas']], s.rounds);
  const timer = choice([[0, 'Sin límite'], [15, '15 s'], [30, '30 s'], [45, '45 s'], [60, '60 s']], s.timer);
  const perPlayer = choice([[1, '1'], [2, '2'], [3, '3'], [5, '5']], s.perPlayer);
  const shuffle = h('input', { type: 'checkbox', checked: s.shuffle });

  const close = () => {
    editing = false;
    shownKey = '';
    render();
  };
  show(
    h('h1', { class: 'logo small-logo' }, 'Personaliza el juego'),
    h(
      'form',
      {
        class: 'panel settings',
        onsubmit: async (e) => {
          e.preventDefault();
          const ok = await action('settings', {
            categories: boxes.filter((b) => b.checked).map((b) => b.value),
            custom: custom.value.split('\n'),
            rounds: Number(rounds.value),
            timer: Number(timer.value),
            perPlayer: Number(perPlayer.value),
            shuffle: shuffle.checked,
          });
          if (ok) close();
        },
      },
      h('h2', {}, 'Categorías'),
      h(
        'div',
        { class: 'options' },
        state.categories.map(({ name, count }, i) => h('label', {}, boxes[i], ` ${name} (${count})`)),
      ),
      h(
        'div',
        { class: 'options' },
        h('label', {}, 'Preguntas por partida ', rounds),
        h('label', {}, 'Tiempo para votar ', timer),
        h('label', {}, shuffle, ' Orden aleatorio'),
        h('label', {}, 'Preguntas que escribe cada quien ', perPlayer),
      ),
      h('h2', {}, 'Tus preguntas extra (una por línea)'),
      custom,
      h(
        'div',
        { class: 'actions' },
        h('button', { class: 'btn primary', type: 'submit' }, 'Guardar'),
        h('button', { class: 'btn ghost', type: 'button', onclick: close }, 'Cancelar'),
      ),
    ),
  );
}

const roundBar = () =>
  h('header', { class: 'round-bar' }, h('span', {}, `Pregunta ${state.number} de ${state.total}`));

function votingScreen() {
  show(
    roundBar(),
    h('h2', { class: 'question giant' }, state.question),
    state.remaining !== null ? h('div', { id: 'clock', class: 'clock' }) : h('div', { class: 'big-emoji float' }, '🤔'),
    h('p', { id: 'count', class: 'center lead' }),
    h('ul', { id: 'players', class: 'chips centered' }),
    h(
      'div',
      { class: 'actions centered' },
      button('Revelar resultados 👀', () => action('reveal'), 'primary big'),
      button('Saltar pregunta', () => action('skip'), 'ghost'),
      button('Terminar juego', () => action('finish'), 'ghost'),
    ),
  );
}

function resultsScreen() {
  const paint = () => {
    const { results, question, round, number, total } = state;
    const top = results[0]?.votes ?? 0;
    const winners = results.filter((r) => r.votes === top);
    show(
      roundBar(),
      h('h2', { class: 'question' }, question),
      h('div', { class: 'winners' }, top ? winners.map((p) => person(p, 'hero crown pop')) : h('h2', {}, 'Nadie votó 🙈')),
      winners.length > 1 ? h('p', { class: 'center lead' }, '¡Empate!') : null,
      h(
        'ol',
        { class: 'bars' },
        results.map((r, pos) =>
          h(
            'li',
            { style: { '--c': r.color, '--w': `${(r.votes / top) * 100}%`, '--d': `${Math.min(pos, 12) * 0.08}s` } },
            h('span', { class: 'bar-name' }, `${r.emoji} ${r.name}`),
            h('span', { class: 'track' }, h('span', { class: 'fill' })),
            h('strong', {}, r.votes),
          ),
        ),
      ),
      h(
        'div',
        { class: 'actions centered' },
        button(number >= total ? 'Ver premios finales 🏆' : 'Siguiente pregunta ➡️', () => action('next', { round }), 'primary big'),
        number < total ? button('Terminar juego', () => action('finish'), 'ghost') : null,
      ),
    );
    if (top) confetti();
  };

  const wait = SUSPENSE_MS - state.sinceReveal;
  if (wait <= 0) return paint();
  show(
    roundBar(),
    h('h2', { class: 'question' }, state.question),
    h('div', { class: 'big-emoji pulse' }, '🥁'),
    h('h2', { class: 'center' }, 'Y el más es…'),
  );
  revealTimer = setTimeout(paint, wait);
}

function finalScreen() {
  const { awards, legend } = state.final;
  show(
    h('h1', { class: 'logo' }, 'Premios de la noche 🏆'),
    legend.length
      ? h(
          'section',
          { class: 'center' },
          h('p', { class: 'lead' }, `La leyenda de la fiesta (${legend[0].votes} votos en total)`),
          h('div', { class: 'winners' }, legend.map((p) => person(p, 'hero crown pop'))),
        )
      : null,
    h(
      'div',
      { class: 'awards' },
      awards.map((a) =>
        h(
          'article',
          { class: 'panel' },
          h('p', {}, a.question),
          a.winners.length ? a.winners.map((p) => person(p)) : h('p', { class: 'muted' }, 'Sin votos'),
        ),
      ),
    ),
    h('div', { class: 'actions centered' }, button('Jugar otra vez 🔁', () => action('lobby'), 'primary big')),
  );
  confetti(200);
}
