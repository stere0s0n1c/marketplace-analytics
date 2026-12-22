const initSqlJs = require('../vendor/sql-wasm-inline.js');
const Store = require('../src/store.js');

const ALL = { from: '0001-01-01', to: '9999-12-31', marketplace: 'all' };
const rub = (value) => Math.round(value * 100);

async function newStore(bytes) {
  return new Store(await initSqlJs(), bytes);
}

module.exports = { ALL, rub, newStore };
