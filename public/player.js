'use strict';

const STORE = 'qem-player';
const PREFIXES = [
  { start: '¿Quién es más probable que ', label: 'Más probable que…', example: 'se vuelva millonario' },
  { start: '¿Quién es el más ', label: 'El más…', example: 'peleonero' },
];
const PROFILE_STORE = 'qem-profile';
const HOST_STORE = 'qem-host-key';

let playerId = localStorage.getItem(STORE) || '';
let state = null;
let shownKey = '';
let shownScreen = '';
let selected = null;
let changingVote = false;
let changingName = false;
let claiming = false; // eligiendo un personaje que ya existía
let profile = null; // { name, emoji, color } mientras se edita
let draftQuestion = '';
let prefix = 0;
let revealTimer;
let isHost = false;
let hostKey = localStorage.getItem(HOST_STORE) || '';

const refresh = poll(
  () => api(`/api/state?id=${encodeURIComponent(playerId)}`),
  (next) => {
    if (!state || next.round !== state.round) {
      selected = null;
      changingVote = false;
    }
    state = next;
    render();
  },
);

/* ---------- Anfitrión ---------- */

// El enlace privado trae la clave; se guarda y se quita de la barra de direcciones.
async function initHost() {
  const fromLink = new URLSearchParams(location.search).get('k');
  if (fromLink) {
    hostKey = fromLink;
    history.replaceState(null, '', location.pathname);
  }
  if (!hostKey) return;
  try {
    await api('/api/host/state', null, { 'x-host-key': hostKey });
  } catch (err) {
    if (/anfitrión/i.test(err.message)) {
      localStorage.removeItem(HOST_STORE);
      toast('Ese enlace de anfitrión ya no sirve');
      return;
    }
  }
  localStorage.setItem(HOST_STORE, hostKey);
  isHost = true;
  shownKey = '';
  if (state) render();
}
initHost();

async function hostAction(action, extra = {}) {
  try {
    await api('/api/host/action', { action, ...extra }, { 'x-host-key': hostKey });
  } catch (err) {
    toast(err.message);
  }
  refresh();
}

function hostPanel() {
  const s = state;
  const main = (label, onclick, id) => h('button', { id, class: 'btn host-main', onclick }, label);
  const minor = (label, onclick) => h('button', { class: 'btn ghost host-minor', onclick }, label);
  const sure = (question, action) => () => confirm(question) && hostAction(action);
  const finish = minor('Terminar', sure('¿Terminar el juego y ver los premios?', 'finish'));

  let content = [];
  if (s.phase === 'lobby') {
    content = [
      h(
        'div',
        { class: 'segmented' },
        [['clasico', '🎲 Del juego'], ['propias', '✍️ De ustedes']].map(([mode, label]) =>
          h(
            'button',
            { type: 'button', class: s.mode === mode ? 'selected' : '', onclick: () => hostAction('settings', { mode }) },
            label,
          ),
        ),
      ),
      main('¡Empezar! 🎉', () => hostAction('start')),
    ];
  } else if (s.phase === 'writing') {
    content = [
      main('Empezar a votar 🗳️', () => hostAction('vote_now'), 'vote-now'),
      minor('Sala', sure('¿Volver a la sala? Se borran las preguntas escritas.', 'lobby')),
    ];
  } else if (s.phase === 'voting') {
    content = [
      main('Revelar 👀', () => hostAction('reveal')),
      minor('Saltar', sure('¿Saltar esta pregunta?', 'skip')),
      finish,
    ];
  } else if (s.phase === 'results') {
    const last = s.number >= s.total;
    content = [
      main(last ? 'Ver premios 🏆' : 'Siguiente ➡️', () => hostAction('next', { round: s.round })),
      !last && finish,
    ];
  } else if (s.phase === 'final') {
    content = [main('Jugar otra vez 🔁', () => hostAction('lobby'))];
  }
  return h('div', { class: 'host-panel' }, h('span', { class: 'host-label' }, '👑 Anfitrión'), content);
}

/* ---------- Acciones ---------- */

async function join(payload) {
  try {
    const { id } = await api('/api/join', { id: playerId, ...payload });
    playerId = id;
    localStorage.setItem(STORE, id);
    if (!payload.claim) {
      const { name, emoji, color } = payload;
      localStorage.setItem(PROFILE_STORE, JSON.stringify({ name, emoji, color }));
    }
    changingName = false;
    claiming = false;
    profile = null;
    shownKey = '';
  } catch (err) {
    toast(err.message);
  }
  refresh();
}

// Envía algo al servidor; devuelve false si lo rechaza.
async function post(url, body) {
  try {
    await api(url, { id: playerId, ...body });
    return true;
  } catch (err) {
    toast(err.message);
    return false;
  } finally {
    refresh();
  }
}

async function sendVote() {
  const choice = selected;
  if (!(await post('/api/vote', { round: state.round, choice }))) return;
  state.myVote = choice;
  changingVote = false;
  navigator.vibrate?.(40);
  render();
}

/* ---------- Dibujo ---------- */

// La pantalla solo se reconstruye cuando cambia algo importante; lo que se mueve
// cada segundo (reloj, avance, quién llegó) se actualiza aparte en updateLive().
function render() {
  const s = state;
  const joining = !s.me || changingName;
  if (joining && !profile) profile = startingProfile();
  const withPeople = ['voting', 'results', 'final'].includes(s.phase);
  const offline = s.roster.filter((p) => !p.online).map((p) => p.id);
  const key = JSON.stringify(
    joining
      ? ['join', claiming ? offline : Boolean(offline.length), Boolean(s.me)]
      : [
          s.phase, s.round, s.me,
          withPeople ? s.roster.map((p) => [p.id, p.name, p.emoji, p.color]) : null,
          s.phase === 'voting' ? [s.myVote, changingVote] : null,
          s.phase === 'lobby' ? s.mode : null,
          s.phase === 'writing' ? [s.mine, s.done, s.perPlayer] : null,
        ],
  );
  if (key !== shownKey) {
    shownKey = key;
    clearTimeout(revealTimer);
    draw(joining);
  }
  updateLive();
}

function draw(joining) {
  if (joining) return claiming ? mount('claim', claimScreen()) : mount('profile', profileScreen());
  const s = state;
  if (s.phase === 'lobby') return mount('lobby', waitingScreen());
  if (s.phase === 'writing') return mount('writing', writingScreen());
  if (s.phase === 'voting') {
    return s.myVote !== null && !changingVote ? mount('voted', votedScreen()) : mount('vote', voteScreen());
  }
  if (s.phase === 'results') {
    const wait = SUSPENSE_MS - s.sinceReveal;
    if (wait <= 0) return mount('results', resultScreen());
    mount('drum', drumScreen());
    revealTimer = setTimeout(() => mount('results', resultScreen()), wait);
    return;
  }
  return mount('final', finalScreen());
}

// Anima la entrada solo al cambiar de pantalla, no en cada actualización.
function mount(screen, nodes) {
  show(nodes);
  // Los controles van en la barra de abajo; no durante el redoble ni al entrar.
  if (isHost && !['claim', 'profile', 'drum'].includes(screen)) {
    let bar = app.querySelector('.dock');
    if (!bar) app.append((bar = dock()));
    bar.append(hostPanel());
  }
  if (screen !== shownScreen) {
    shownScreen = screen;
    scrollTo(0, 0);
    app.classList.remove('enter');
    void app.offsetWidth;
    app.classList.add('enter');
  }
  updateLive();
}

function updateLive() {
  const s = state;
  const clock = document.getElementById('clock');
  if (clock && s.remaining !== null) {
    clock.textContent = `⏱ ${s.remaining}s`;
    clock.classList.toggle('urgent', s.remaining <= 5);
  }
  const timebar = document.getElementById('timebar');
  if (timebar && s.remaining !== null) timebar.style.width = `${Math.min(100, (s.remaining / s.timer) * 100)}%`;

  if (document.getElementById('emoji-picker')) paintPickers();

  const voteNow = document.getElementById('vote-now');
  if (voteNow) voteNow.disabled = s.writtenCount === 0;

  const roster = document.getElementById('roster');
  if (roster) {
    const signature = JSON.stringify(s.roster);
    if (roster.dataset.signature !== signature) {
      roster.dataset.signature = signature;
      roster.replaceChildren(...s.roster.map(bubble));
    }
  }
  const tally = document.getElementById('tally');
  if (tally) {
    const ready = s.roster.filter((p) => p.ready).length;
    tally.textContent =
      s.phase === 'lobby'
        ? `${s.roster.length} ${s.roster.length === 1 ? 'persona dentro' : 'personas dentro'}`
        : `${ready} de ${s.roster.length} ${s.phase === 'voting' ? 'ya votaron' : 'ya terminaron'}`;
    const meter = document.getElementById('meter');
    if (meter) meter.style.width = `${s.roster.length ? (ready / s.roster.length) * 100 : 0}%`;
  }
}

/* ---------- Piezas ---------- */

const dock = (...children) => h('div', { class: 'dock' }, children);

const bubble = (p) =>
  h(
    'li',
    {
      class: `bubble ${p.ready ? 'ready' : ''} ${p.online ? '' : 'offline'}`,
      style: { '--c': p.color },
    },
    h('span', { class: 'avatar' }, p.emoji),
    h('span', { class: 'name' }, p.me ? 'Tú' : p.name),
  );

function crowd(withMeter) {
  return h(
    'section',
    { class: 'sheet' },
    h('p', { id: 'tally', class: 'tally' }),
    withMeter && h('div', { class: 'meter' }, h('span', { id: 'meter' })),
    h('ul', { id: 'roster', class: 'roster' }),
  );
}

function topBar() {
  const s = state;
  const timed = s.phase === 'voting' && s.remaining !== null;
  return h(
    'header',
    { class: 'topbar' },
    h(
      'div',
      { class: 'topbar-row' },
      h('span', { class: 'pill' }, `${s.number} / ${s.total}`),
      timed ? h('span', { id: 'clock', class: 'pill clock-pill' }) : h('span', { class: 'pill' }, `${s.me.emoji} ${s.me.name}`),
    ),
    timed && h('div', { class: 'timebar' }, h('span', { id: 'timebar' })),
  );
}

/* ---------- Entrar ---------- */

// Emojis y colores que ya tiene otra persona.
const takenBy = (field) => new Set(state.roster.filter((p) => !p.me).map((p) => p[field]));

function freeValue(list, taken) {
  const free = list.filter((item) => !taken.has(item));
  const pool = free.length ? free : list;
  return pool[Math.floor(Math.random() * pool.length)];
}

// Empieza con lo que ya tenías; si no, con un emoji y un color libres.
function startingProfile() {
  let saved = state.me;
  if (!saved) {
    try {
      saved = JSON.parse(localStorage.getItem(PROFILE_STORE));
    } catch {
      saved = null;
    }
  }
  const pick = (field, list) => {
    const taken = takenBy(field);
    return list.includes(saved?.[field]) && !taken.has(saved[field]) ? saved[field] : freeValue(list, taken);
  };
  return { name: saved?.name ?? '', emoji: pick('emoji', state.emojiList), color: pick('color', state.colorList) };
}

// Marca lo ocupado sin reconstruir la pantalla (para no cerrar el teclado).
function paintPickers() {
  for (const [id, field, list] of [['emoji-picker', 'emoji', state.emojiList], ['color-picker', 'color', state.colorList]]) {
    const taken = takenBy(field);
    const full = list.every((item) => taken.has(item));
    // Si alguien te ganó el que tenías marcado, se elige otro libre.
    if (!full && taken.has(profile[field])) profile[field] = freeValue(list, taken);
    for (const button of document.getElementById(id).children) {
      const value = button.dataset.value;
      button.disabled = !full && taken.has(value);
      button.classList.toggle('selected', value === profile[field]);
      button.setAttribute('aria-pressed', String(value === profile[field]));
    }
  }
  const card = document.querySelector('.id-card');
  card.style.setProperty('--c', profile.color);
  card.querySelector('.avatar').textContent = profile.emoji;
}

function profileScreen() {
  const input = h('input', {
    type: 'text',
    maxLength: 20,
    value: profile.name,
    placeholder: 'Tu nombre o apodo',
    'aria-label': 'Tu nombre',
    autocomplete: 'off',
    enterKeyHint: 'go',
    oninput: (e) => (profile.name = e.target.value),
  });
  const picker = (id, field, list, label, content) =>
    h(
      'div',
      { id, class: id },
      list.map((value) =>
        h(
          'button',
          {
            type: 'button',
            'data-value': value,
            'aria-label': label(value),
            style: field === 'color' ? { '--c': value } : null,
            onclick: () => {
              profile[field] = value;
              paintPickers();
            },
          },
          content(value),
        ),
      ),
    );
  const hasOffline = state.roster.some((p) => !p.online && !p.me);

  return [
    !state.me && h('h1', { class: 'logo' }, '¿Quién es el más?'),
    h(
      'form',
      {
        class: 'stack',
        onsubmit: (e) => {
          e.preventDefault();
          if (!profile.name.trim()) {
            input.focus();
            return toast('Escribe tu nombre');
          }
          join({ ...profile });
        },
      },
      h('div', { class: 'id-card', style: { '--c': profile.color } }, h('span', { class: 'avatar' }, profile.emoji), input),
      h('p', { class: 'muted center' }, 'Tu color'),
      picker('color-picker', 'color', state.colorList, (c) => `Color ${c}`, () => null),
      h('p', { class: 'muted center' }, 'Tu emoji'),
      picker('emoji-picker', 'emoji', state.emojiList, (e) => e, (e) => e),
      dock(
        h('button', { class: 'btn primary wide', type: 'submit' }, state.me ? 'Guardar cambios' : '¡Entrar al juego!'),
        state.me
          ? h(
              'button',
              {
                class: 'link',
                type: 'button',
                onclick: () => {
                  changingName = false;
                  profile = null;
                  render();
                },
              },
              'Cancelar',
            )
          : hasOffline &&
              h(
                'button',
                {
                  class: 'link',
                  type: 'button',
                  onclick: () => {
                    claiming = true;
                    render();
                  },
                },
                '¿Ya habías entrado? Recupera tu personaje',
              ),
      ),
    ),
  ];
}

function claimScreen() {
  const offline = state.roster.filter((p) => !p.online);
  return [
    h('h2', { class: 'center' }, '¿Cuál eras tú?'),
    offline.length
      ? h(
          'div',
          { class: 'people' },
          offline.map((p) => h('button', { class: 'tile', style: { '--c': p.color }, onclick: () => join({ claim: p.id }) }, person(p))),
        )
      : h('p', { class: 'center muted' }, 'No hay personajes desconectados'),
    dock(
      h(
        'button',
        {
          class: 'btn ghost wide',
          onclick: () => {
            claiming = false;
            render();
          },
        },
        'Volver',
      ),
    ),
  ];
}

function waitingScreen() {
  return [
    h(
      'section',
      { class: 'hero-block' },
      h('div', { class: 'person hero float', style: { '--c': state.me.color } }, h('span', { class: 'avatar' }, state.me.emoji)),
      h('h2', { class: 'center' }, `¡Estás dentro, ${state.me.name}!`),
      h('p', { class: 'center muted' }, state.mode === 'propias' ? 'Esta vez ustedes escriben las preguntas ✍️' : 'El juego empieza en un momento'),
    ),
    crowd(false),
    dock(
      h(
        'button',
        {
          class: 'btn ghost wide',
          onclick: () => {
            changingName = true;
            profile = null;
            render();
          },
        },
        '✏️ Cambiar nombre, color o emoji',
      ),
    ),
  ];
}

/* ---------- Escribir preguntas ---------- */

function composeQuestion(text) {
  let body = text.trim();
  if (!body) return '';
  if (!/^¿|^qui[eé]n/i.test(body)) body = PREFIXES[prefix].start + body;
  if (!body.startsWith('¿')) body = `¿${body[0].toUpperCase()}${body.slice(1)}`;
  return body.endsWith('?') ? body : `${body}?`;
}

function writingScreen() {
  const { mine, done, perPlayer } = state;
  const writing = !done && mine.length < perPlayer;

  const lead = h('span', { class: 'writer-lead' }, PREFIXES[prefix].start.trim());
  const input = h('textarea', {
    rows: 2,
    maxLength: 120,
    value: draftQuestion,
    placeholder: PREFIXES[prefix].example,
    'aria-label': 'Completa la pregunta',
    enterKeyHint: 'send',
    oninput: (e) => (draftQuestion = e.target.value),
    onkeydown: (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      e.target.form.requestSubmit();
    },
  });
  const toggle = h(
    'div',
    { class: 'segmented' },
    PREFIXES.map((option, i) =>
      h(
        'button',
        {
          type: 'button',
          class: i === prefix ? 'selected' : '',
          onclick: (e) => {
            prefix = i;
            toggle.querySelector('.selected').classList.remove('selected');
            e.currentTarget.classList.add('selected');
            lead.textContent = option.start.trim();
            input.placeholder = option.example;
          },
        },
        option.label,
      ),
    ),
  );
  const submit = async (e) => {
    e.preventDefault();
    const text = composeQuestion(input.value);
    if (!text) return toast('Escribe algo primero');
    if (await post('/api/question', { text })) {
      draftQuestion = '';
      input.value = '';
    }
  };

  return [
    h(
      'header',
      { class: 'stack tight' },
      h('h2', { class: 'center' }, 'Escribe tus preguntas'),
      h(
        'div',
        { class: 'dots', role: 'img', 'aria-label': `${mine.length} de ${perPlayer}` },
        Array.from({ length: perPlayer }, (_, i) => h('span', { class: i < mine.length ? 'on' : '' })),
      ),
      h('p', { class: 'center muted' }, 'Son anónimas 🤫'),
    ),
    writing &&
      h(
        'form',
        { class: 'sheet stack tight', onsubmit: submit },
        toggle,
        h('label', { class: 'writer-box' }, lead, input),
        h('button', { class: 'btn pink wide', type: 'submit' }, 'Agregar pregunta'),
      ),
    h(
      'ul',
      { class: 'questions' },
      mine.map((q) =>
        h(
          'li',
          {},
          h('span', {}, q.text),
          !done &&
            h(
              'button',
              { class: 'remove', 'aria-label': 'Borrar pregunta', onclick: () => post('/api/question/remove', { questionId: q.id }) },
              '×',
            ),
        ),
      ),
    ),
    done && crowd(true),
    dock(
      h(
        'button',
        { class: `btn wide ${done ? 'ghost' : 'primary'}`, onclick: () => post('/api/done', { done: !done }) },
        done ? 'Seguir escribiendo' : 'Ya terminé ✅',
      ),
    ),
  ];
}

/* ---------- Votar ---------- */

function voteScreen() {
  const confirm = h('button', { class: 'btn primary wide', onclick: sendVote });
  const grid = h('div', { class: 'people' });
  if (!state.roster.some((p) => p.id === selected)) selected = null;

  // Elegir no reconstruye la pantalla: solo marca la tarjeta y actualiza el botón.
  const paint = () => {
    for (const tile of grid.children) {
      const on = tile.dataset.id === selected;
      tile.classList.toggle('selected', on);
      tile.setAttribute('aria-pressed', String(on));
    }
    grid.classList.toggle('choosing', selected !== null);
    confirm.disabled = selected === null;
    const choice = state.roster.find((p) => p.id === selected);
    confirm.textContent = choice ? `Votar por ${choice.name} ${choice.emoji}` : 'Toca a alguien';
  };

  grid.append(
    ...state.roster.map((p) =>
      h(
        'button',
        {
          class: 'tile',
          'data-id': p.id,
          style: { '--c': p.color },
          onclick: () => {
            selected = p.id;
            navigator.vibrate?.(10);
            paint();
          },
        },
        person(p),
        p.me && h('small', { class: 'tag' }, 'tú'),
      ),
    ),
  );
  paint();

  return [topBar(), h('h2', { class: 'question-card' }, state.question), grid, dock(confirm)];
}

function votedScreen() {
  const choice = state.roster.find((p) => p.id === state.myVote);
  return [
    topBar(),
    h('h2', { class: 'question-card' }, state.question),
    h(
      'section',
      { class: 'my-vote', style: { '--c': choice.color } },
      h('span', { class: 'avatar pop' }, choice.emoji),
      h('div', {}, h('p', { class: 'muted' }, 'Tu voto secreto'), h('strong', {}, choice.name)),
    ),
    crowd(true),
    dock(
      h(
        'button',
        {
          class: 'btn ghost wide',
          onclick: () => {
            selected = state.myVote;
            changingVote = true;
            render();
          },
        },
        'Cambiar mi voto',
      ),
    ),
  ];
}

/* ---------- Resultados ---------- */

function drumScreen() {
  return [
    topBar(),
    h('h2', { class: 'question-card' }, state.question),
    h('section', { class: 'drum' }, h('div', { class: 'big-emoji pulse' }, '🥁'), h('h2', {}, 'Y el más es…')),
  ];
}

function ranking(results) {
  const top = results[0].votes;
  return h(
    'ol',
    { class: 'ranking' },
    results.map((r, pos) =>
      h(
        'li',
        {
          class: r.id === state.me.id ? 'mine' : '',
          style: { '--c': r.color, '--w': `${(r.votes / top) * 100}%`, '--d': `${Math.min(pos, 12) * 0.07}s` },
        },
        h('span', { class: 'fill' }),
        h('span', { class: 'who' }, `${r.emoji} ${r.name}`),
        r.id === state.myVote && h('small', {}, 'tu voto'),
        h('strong', {}, r.votes),
      ),
    ),
  );
}

function resultScreen() {
  const top = state.results[0]?.votes ?? 0;
  const winners = state.results.filter((r) => r.votes === top);
  const iWon = winners.some((r) => r.id === state.me.id);
  if (top) confetti(iWon ? 140 : 60);
  if (iWon) navigator.vibrate?.([80, 60, 160]);

  let verdict = 'Nadie votó 🙈';
  if (top) verdict = iWon ? '¡Te tocó a ti! 😎' : winners.length > 1 ? '¡Empate!' : `Con ${top} ${top === 1 ? 'voto' : 'votos'}`;

  return [
    topBar(),
    h('p', { class: 'center asked' }, state.question),
    h(
      'section',
      { class: 'podium' },
      h(
        'div',
        { class: `winners ${winners.length > 2 ? 'many' : ''}` },
        winners.map((p) => person(p, 'hero crown pop')),
      ),
      h('p', { class: 'verdict' }, verdict),
    ),
    top > 0 && ranking(state.results),
    h('p', { class: 'center muted small foot' }, 'Esperando la siguiente pregunta…'),
  ];
}

function finalScreen() {
  const { awards, legend } = state.final;
  const won = (award) => award.winners.some((p) => p.id === state.me.id);
  const mine = awards.filter(won).length;
  confetti(120);

  return [
    h('h1', { class: 'logo' }, 'Premios de la noche'),
    legend.length > 0 &&
      h(
        'section',
        { class: 'sheet legend' },
        h('p', { class: 'muted' }, `🏆 La leyenda de la fiesta · ${legend[0].votes} votos`),
        h('div', { class: `winners ${legend.length > 2 ? 'many' : ''}` }, legend.map((p) => person(p, 'hero crown pop'))),
      ),
    h('p', { class: 'verdict center' }, mine ? `Ganaste ${mine} ${mine === 1 ? 'título' : 'títulos'} 🎖️` : 'Saliste limpio 😇'),
    h(
      'ul',
      { class: 'awards-list' },
      awards.map((a) =>
        h(
          'li',
          { class: won(a) ? 'mine' : '' },
          h('p', {}, a.question),
          h(
            'div',
            { class: 'award-winners' },
            a.winners.length
              ? a.winners.map((p) => h('span', { style: { '--c': p.color } }, `${p.emoji} ${p.name}`))
              : h('em', { class: 'muted' }, 'Sin votos'),
          ),
        ),
      ),
    ),
  ];
}
