const { test } = require('node:test');
const assert = require('node:assert/strict');
const { allocate } = require('../src/fifo.js');

const receipt = (id, date, qty, unitCost, productId = 1) => ({ id, productId, date, qty, unitCost });
const sale = (id, date, qty, productId = 1) => ({ id, productId, date, qty });

test('продажа забирает сначала самую раннюю партию, потом следующую', () => {
  const result = allocate(
    [receipt(2, '2026-12-03', 3, 1000), receipt(1, '2026-12-01', 1, 800)],
    [sale(1, '2026-12-05', 2)]
  );
  assert.deepEqual(result, [
    { saleId: 1, receiptId: 1, qty: 1, unitCost: 800 },
    { saleId: 1, receiptId: 2, qty: 1, unitCost: 1000 },
  ]);
});

test('партии разных товаров не смешиваются', () => {
  const result = allocate(
    [receipt(1, '2026-12-01', 5, 100, 1), receipt(2, '2026-12-01', 5, 900, 2)],
    [sale(1, '2026-12-02', 1, 2)]
  );
  assert.deepEqual(result, [{ saleId: 1, receiptId: 2, qty: 1, unitCost: 900 }]);
});

test('если товара не хватило, продажа принята, а недостача видна отдельной строкой', () => {
  const result = allocate([receipt(1, '2026-12-01', 1, 800)], [sale(1, '2026-12-02', 3)]);
  assert.deepEqual(result, [
    { saleId: 1, receiptId: 1, qty: 1, unitCost: 800 },
    { saleId: 1, receiptId: null, qty: 2, unitCost: null },
  ]);
});

test('партия, которая пришла после продажи, на эту продажу не списывается', () => {
  const result = allocate([receipt(1, '2026-12-10', 5, 800)], [sale(1, '2026-12-02', 1)]);
  assert.deepEqual(result, [{ saleId: 1, receiptId: null, qty: 1, unitCost: null }]);
});

test('товар, который пришёл в день продажи, можно продать в тот же день', () => {
  const result = allocate([receipt(9, '2026-12-02', 1, 800)], [sale(1, '2026-12-02', 1)]);
  assert.equal(result[0].receiptId, 9);
});

// Случайные истории: сколько закуплено, столько же должно найтись в продажах и остатках.
test('закупки = себестоимость продаж + остаток, на 300 случайных историях', () => {
  let seed = 20261222;
  const random = (max) => (seed = (seed * 48271) % 2147483647) % max;
  const day = () => `2026-12-${String(1 + random(28)).padStart(2, '0')}`;
  for (let round = 0; round < 300; round += 1) {
    const receipts = Array.from({ length: 1 + random(8) }, (_, i) =>
      receipt(i + 1, day(), 1 + random(9), 1 + random(5000), 1 + random(2)));
    const sales = Array.from({ length: random(10) }, (_, i) => sale(i + 1, day(), 1 + random(6), 1 + random(2)));
    const result = allocate(receipts, sales);

    for (const s of sales) {
      const qty = result.filter((a) => a.saleId === s.id).reduce((sum, a) => sum + a.qty, 0);
      assert.equal(qty, s.qty, 'каждая продажа разложена целиком');
    }
    let bought = 0;
    let sold = 0;
    let left = 0;
    for (const r of receipts) {
      const used = result.filter((a) => a.receiptId === r.id);
      const usedQty = used.reduce((sum, a) => sum + a.qty, 0);
      assert.ok(usedQty <= r.qty, 'из партии нельзя списать больше, чем в ней было');
      bought += r.qty * r.unitCost;
      sold += used.reduce((sum, a) => sum + a.qty * a.unitCost, 0);
      left += (r.qty - usedQty) * r.unitCost;
    }
    assert.equal(bought, sold + left);
  }
});
