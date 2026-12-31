'use strict';

const CONFETTI = ['#ff5d73', '#ff8a3d', '#ffc233', '#8fd14f', '#2fd39a', '#22c7d6', '#3da5ff', '#9b6bff', '#ff5cc0'];
const SUSPENSE_MS = 2600;

const app = document.getElementById('app');

// Crea elementos sin innerHTML: los nombres y preguntas los escriben personas.
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'style') for (const [k, v] of Object.entries(value)) el.style.setProperty(k, v);
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key in el) el[key] = value;
    else el.setAttribute(key, value);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

// Dibuja la pantalla ignorando lo vacío (replaceChildren pintaría "null" como texto).
function show(...nodes) {
  app.replaceChildren(...nodes.flat().filter(Boolean));
}

function person(p, extra = '') {
  return h(
    'div',
    { class: `person ${extra}`, style: { '--c': p.color } },
    h('span', { class: 'avatar' }, p.emoji),
    h('span', { class: 'name' }, p.name),
  );
}

let toastTimer;
function toast(message) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3000);
}

async function api(url, body, headers = {}) {
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Algo salió mal');
  return data;
}

// Pide el estado cada segundo y avisa si se pierde la conexión.
function poll(load, onState) {
  let failures = 0;
  let timer;
  let seq = 0;
  async function run() {
    clearTimeout(timer);
    const mine = ++seq;
    try {
      const state = await load();
      if (mine !== seq) return; // llegó una respuesta más nueva
      failures = 0;
      onState(state);
    } catch (err) {
      if (mine !== seq) return;
      if (++failures === 3) toast('Sin conexión, reintentando…');
    }
    timer = setTimeout(run, 900);
  }
  document.addEventListener('visibilitychange', () => document.hidden || run());
  run();
  return run;
}

function confetti(amount = 140) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const layer = h('div', { class: 'confetti', 'aria-hidden': 'true' });
  for (let i = 0; i < amount; i++) {
    layer.append(
      h('i', {
        style: {
          left: `${Math.random() * 100}%`,
          background: CONFETTI[i % CONFETTI.length],
          'animation-delay': `${Math.random() * 0.8}s`,
          'animation-duration': `${2.4 + Math.random() * 2}s`,
          '--drift': `${(Math.random() - 0.5) * 240}px`,
        },
      }),
    );
  }
  document.body.append(layer);
  setTimeout(() => layer.remove(), 5500);
}
