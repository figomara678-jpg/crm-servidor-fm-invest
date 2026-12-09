// robo-intervalos.js — Os 500 intervalos de cadência do robô (regra do Fernando).
//
// COMO FORAM GERADOS (documentado a pedido do Fernando):
//   1. Monta-se a lista de TODOS os segundos possíveis entre 300 e 7200
//      (5 a 120 minutos): 300, 301, 302, ..., 7200. São 6901 valores.
//   2. Essa lista é embaralhada com Fisher-Yates, usando crypto.randomBytes
//      como fonte de aleatoriedade (criptograficamente forte, sem Math.random).
//   3. Tomam-se os 500 primeiros valores do embaralhamento. Como a lista de
//      origem não tem repetições, os 500 intervalos são TODOS DISTINTOS
//      entre si, todos entre 300 e 7200 segundos.
//   4. O conjunto inteiro e o índice atual são persistidos em robo.json.
//      Ao esgotar o conjunto, ele é reembaralhado (garantindo que o primeiro
//      intervalo do novo embaralhamento seja diferente do último usado) e o
//      índice volta a 0. Assim nenhum intervalo se repete em sequência.
//
// USO: os intervalos espaçam envios para leads diferentes E entram como
// jitter sobre os offsets em dias da cadência de follow-up do mesmo lead.

const crypto = require('crypto');

const INTERVALO_MIN = 300; // 5 minutos
const INTERVALO_MAX = 7200; // 120 minutos
const QUANTIDADE = 500;

// Embaralha um array in-place (Fisher-Yates) com aleatoriedade de crypto.randomBytes.
function embaralhar(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    // randomInt(0, i+1) usa crypto e evita viés de módulo.
    const j = crypto.randomInt(0, i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

// Gera os 500 intervalos distintos, já embaralhados.
// ultimoUsado (opcional): ao reembaralhar depois de esgotar o conjunto, garante
// que o primeiro intervalo do novo conjunto seja diferente do último usado.
function gerarIntervalos(ultimoUsado) {
  const todos = [];
  for (let s = INTERVALO_MIN; s <= INTERVALO_MAX; s++) todos.push(s);
  embaralhar(todos);
  const conjunto = todos.slice(0, QUANTIDADE);
  if (ultimoUsado !== undefined && ultimoUsado !== null && conjunto[0] === ultimoUsado) {
    // Troca o primeiro com outra posição qualquer (nunca o último usado).
    const j = crypto.randomInt(1, conjunto.length);
    const tmp = conjunto[0];
    conjunto[0] = conjunto[j];
    conjunto[j] = tmp;
  }
  return conjunto;
}

// Consome o próximo intervalo do estado do robô (robo.intervalos / robo.indice).
// Ao esgotar, reembaralha e volta o índice a 0. Retorna { segundos, reembaralhou }.
function proximoIntervalo(robo) {
  if (!Array.isArray(robo.intervalos) || robo.intervalos.length !== QUANTIDADE) {
    robo.intervalos = gerarIntervalos();
    robo.indice = 0;
  }
  if (typeof robo.indice !== 'number' || robo.indice < 0 || robo.indice >= robo.intervalos.length) {
    robo.indice = 0;
  }
  const segundos = robo.intervalos[robo.indice];
  const ultimoUsado = segundos;
  robo.indice += 1;
  let reembaralhou = false;
  if (robo.indice >= robo.intervalos.length) {
    robo.intervalos = gerarIntervalos(ultimoUsado);
    robo.indice = 0;
    reembaralhou = true;
  }
  return { segundos, reembaralhou };
}

// Valida um conjunto de intervalos (usado nos testes e na carga do robo.json).
function validarIntervalos(arr) {
  if (!Array.isArray(arr) || arr.length !== QUANTIDADE) {
    return { ok: false, erro: `esperava ${QUANTIDADE} intervalos, recebeu ${Array.isArray(arr) ? arr.length : 'não-array'}` };
  }
  const vistos = new Set();
  for (const s of arr) {
    if (typeof s !== 'number' || !Number.isInteger(s) || s < INTERVALO_MIN || s > INTERVALO_MAX) {
      return { ok: false, erro: `intervalo fora do range 300-7200: ${s}` };
    }
    if (vistos.has(s)) return { ok: false, erro: `intervalo repetido: ${s}` };
    vistos.add(s);
  }
  return { ok: true, distintos: vistos.size, min: Math.min(...arr), max: Math.max(...arr) };
}

module.exports = { INTERVALO_MIN, INTERVALO_MAX, QUANTIDADE, gerarIntervalos, proximoIntervalo, validarIntervalos, embaralhar };
