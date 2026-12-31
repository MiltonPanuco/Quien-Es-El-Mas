'use strict';
// Prueba de extremo a extremo: levanta el servidor y juega partidas con muchos jugadores.

const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 3999;
const KEY = 'prueba';
const BASE = `http://localhost:${PORT}`;
const PLAYERS = 40; // más que los 32 colores, para probar el caso de lista agotada
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qem-'));

async function call(url, body, key) {
  const res = await fetch(BASE + url, {
    method: body ? 'POST' : 'GET',
    headers: key ? { 'x-host-key': key } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const type = res.headers.get('content-type');
  return { status: res.status, data: type.includes('json') ? await res.json() : await res.text() };
}
const host = (action, extra = {}) => call('/api/host/action', { action, ...extra }, KEY);
const hostState = async () => (await call('/api/host/state', null, KEY)).data;
const view = async (id) => (await call(`/api/state?id=${id}`)).data;

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST_KEY: KEY, DATA_DIR: dataDir, PUBLIC_URL: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    await new Promise((resolve, reject) => {
      server.stdout.once('data', resolve);
      server.once('exit', () => reject(new Error('el servidor no arrancó')));
    });

    for (const url of ['/', '/host', '/style.css', '/common.js', '/player.js', '/host.js']) {
      assert.strictEqual((await call(url)).status, 200, url);
    }
    assert.strictEqual((await call('/api/host/state')).status, 403, 'sin clave no hay acceso');
    assert.strictEqual((await call('/api/host/action', { action: 'start' }, 'mala')).status, 403);
    assert.match((await call(`/api/host/qr?url=${encodeURIComponent(BASE)}`, null, KEY)).data, /<svg/);

    const { emojiList: E, colorList: C } = await view('');
    const join = (body) => call('/api/join', body);
    const first = await join({ name: 'José', emoji: E[0], color: C[0] });
    assert.strictEqual(first.status, 200);
    assert.strictEqual((await host('start')).status, 400, 'no empieza con un solo jugador');
    assert.strictEqual((await join({ name: ' jose ', emoji: E[1], color: C[1] })).status, 400, 'nombre repetido');
    assert.strictEqual((await join({ name: 'Ana', emoji: E[0], color: C[1] })).status, 400, 'emoji repetido');
    assert.strictEqual((await join({ name: 'Ana', emoji: E[1], color: C[0] })).status, 400, 'color repetido');
    assert.strictEqual((await join({ name: 'Ana', emoji: '<b>', color: C[1] })).status, 400, 'emoji inventado');
    assert.strictEqual((await join({ name: 'Ana', emoji: E[1], color: 'red' })).status, 400, 'color inventado');
    assert.strictEqual((await join({ claim: first.data.id })).status, 400, 'no se roba a alguien conectado');

    const ids = [first.data.id];
    for (let i = 1; i < PLAYERS; i++) {
      const res = await join({ name: `Persona ${i}`, emoji: E[i], color: C[i % C.length] });
      assert.strictEqual(res.status, 200, `jugador ${i}: ${res.data.error}`);
      ids.push(res.data.id);
    }
    assert.strictEqual((await hostState()).players.length, PLAYERS);

    const edited = await join({ id: ids[0], name: 'José Luis', emoji: E[0], color: C[0] });
    assert.strictEqual(edited.data.id, ids[0], 'editar no crea otro jugador');

    await host('settings', { rounds: 2, timer: 0, shuffle: false, categories: [], custom: ['A', 'B', 'C'] });
    let state = (await host('start')).data;
    assert.strictEqual(state.question, 'A');
    assert.strictEqual(state.total, 2);
    const round = state.round;

    assert.strictEqual((await call('/api/vote', { id: ids[0], round, choice: 'nadie' })).status, 400);
    await Promise.all(ids.slice(0, -1).map((id) => call('/api/vote', { id, round, choice: ids[3] })));
    await call('/api/vote', { id: ids[0], round, choice: ids[5] }); // cambia su voto
    state = await hostState();
    assert.strictEqual(state.phase, 'voting', 'falta un voto');
    assert.strictEqual(state.results, null, 'los votos no se ven antes de revelar');

    await call('/api/vote', { id: ids.at(-1), round, choice: ids[5] });
    state = await hostState();
    assert.strictEqual(state.phase, 'results', 'se revela al votar todos');
    assert.deepStrictEqual(state.results.map((r) => [r.id, r.votes]), [[ids[3], PLAYERS - 2], [ids[5], 2]]);

    state = (await host('next', { round })).data;
    assert.strictEqual(state.question, 'B');
    state = (await host('next', { round })).data;
    assert.strictEqual(state.question, 'B', 'un doble clic no salta preguntas');

    await call('/api/vote', { id: ids[0], round: state.round, choice: ids[7] });
    state = (await host('reveal')).data;
    await host('kick', { id: ids[7] });
    state = (await host('next', { round: state.round })).data;
    assert.strictEqual(state.phase, 'final');
    assert.deepStrictEqual(state.final.awards.map((a) => a.winners[0].id), [ids[3], ids[7]], 'el premio se conserva');
    assert.strictEqual(state.final.legend[0].id, ids[3]);

    // Modo con preguntas escritas por los jugadores
    await host('lobby');
    await host('settings', { mode: 'propias', perPlayer: 2 });
    state = (await host('start')).data;
    assert.strictEqual(state.phase, 'writing');
    assert.strictEqual((await host('vote_now')).status, 400, 'sin preguntas no se vota');
    const ask = (id, text) => call('/api/question', { id, text });
    assert.strictEqual((await ask(ids[0], '¿Quién es el más alto?')).status, 200);
    assert.strictEqual((await ask(ids[1], '¿quién es el más alto?')).status, 400, 'repetida');
    assert.strictEqual((await ask(ids[0], '¿Quién es el más bajo?')).status, 200);
    assert.strictEqual((await ask(ids[0], '¿Quién es el más rápido?')).status, 400, 'límite por persona');
    await ask(ids[2], '¿Quién es el más lento?');
    let mine = await view(ids[2]);
    assert.strictEqual(mine.mine.length, 1, 'cada quien solo ve las suyas');
    await call('/api/question/remove', { id: ids[0], questionId: mine.mine[0].id });
    mine = await view(ids[2]);
    assert.strictEqual(mine.mine.length, 1, 'no se pueden borrar preguntas ajenas');
    for (const id of ids) await call('/api/done', { id, done: true });
    state = await hostState();
    assert.strictEqual(state.phase, 'voting', 'empieza solo cuando todos terminan');
    assert.strictEqual(state.total, 3, 'se juegan todas las escritas');

    // Banco de preguntas por categorías
    await host('lobby');
    await host('settings', { mode: 'clasico', categories: ['Fiesta'], custom: ['Mía'], rounds: 10, shuffle: true });
    state = (await host('start')).data;
    assert.strictEqual(state.total, 10);

    console.log(`OK: partidas completas en ambos modos con ${PLAYERS} jugadores`);
  } finally {
    server.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
