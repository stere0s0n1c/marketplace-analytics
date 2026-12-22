const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ALL, rub, newStore } = require('./helpers.js');

test('отчёт на данных из задания сходится с ручным расчётом', async () => {
  const store = await newStore();
  const rows = store.report(ALL).map((r) => [r.product, r.marketplace_code, r.revenue, r.cost, r.expenses, r.profit, r.margin]);
  assert.deepEqual(rows, [
    ['Товар Б', 'ozon', rub(2400), rub(1200), rub(440), rub(760), 31.7],
    ['Товар А', 'ozon', rub(3000), rub(1800), rub(550), rub(650), 21.7],
    ['Товар А', 'wb', rub(1500), rub(1000), rub(300), rub(200), 13.3],
  ]);
  const totals = store.totals(ALL);
  assert.deepEqual(
    [totals.revenue, totals.cost, totals.expenses, totals.profit, totals.margin, totals.stock_value, totals.stock_qty],
    [rub(6900), rub(4000), rub(1290), rub(1610), 23.3, rub(2800), 4]
  );
});

test('итоги равны сумме строк в любом разрезе', async () => {
  const store = await newStore();
  const totals = store.totals(ALL);
  for (const group of ['both', 'product', 'marketplace']) {
    const sum = (key) => store.report(ALL, group).reduce((acc, row) => acc + row[key], 0);
    for (const key of ['qty', 'revenue', 'cost', 'expenses', 'profit']) assert.equal(sum(key), totals[key], `${group}: ${key}`);
  }
});

test('фильтр по периоду не меняет себестоимость: FIFO считается по всей истории', async () => {
  const store = await newStore();
  const totals = store.totals({ from: '2026-12-06', to: '2026-12-06', marketplace: 'all' });
  assert.equal(totals.cost, rub(1000)); // партия по 800 ₽ ушла днём раньше
  assert.equal(totals.profit, rub(200));
});

test('фильтр по площадке оставляет только её продажи, а остаток общий', async () => {
  const store = await newStore();
  const onlyWb = { ...ALL, marketplace: 'wb' };
  const totals = store.totals(onlyWb);
  assert.deepEqual([totals.revenue, totals.profit, totals.stock_value], [rub(1500), rub(200), rub(2800)]);
  assert.deepEqual(store.sales(onlyWb).map((sale) => sale.marketplace_code), ['wb']);
  assert.equal(store.report(onlyWb).length, 1);
});

test('расходы новой продажи попадают каждый в свою строку и вычитаются из прибыли', async () => {
  const store = await newStore();
  store.addSale({
    date: '2026-12-08', marketplace: 'ozon', product: 'Товар Б', qty: 1, unitPrice: rub(1200),
    commission: rub(120), logistics: rub(70), ads: rub(10),
  });
  const totals = store.totals(ALL);
  assert.deepEqual([totals.commission, totals.logistics, totals.ads], [rub(690 + 120), rub(270 + 70), rub(330 + 10)]);
  const sale = store.sales(ALL).at(-1);
  assert.deepEqual(
    [sale.commission, sale.logistics, sale.ads, sale.expenses, sale.cost, sale.profit],
    [rub(120), rub(70), rub(10), rub(200), rub(600), rub(400)]
  );
  assert.equal(totals.profit, rub(1610 + 400));
});

test('остаток показывается на конец выбранного периода', async () => {
  const store = await newStore();
  const valueOn = (to) => store.totals({ ...ALL, to }).stock_value;
  assert.equal(valueOn('2026-12-02'), rub(800));
  assert.equal(valueOn('2026-12-04'), rub(6800));
  assert.equal(valueOn('2026-12-05'), rub(5000));
  assert.equal(valueOn('2026-12-07'), rub(2800));
});

test('закупка, внесённая задним числом, пересчитывает прошлые продажи', async () => {
  const store = await newStore();
  store.addReceipt({ date: '2026-11-30', product: 'Товар А', qty: 1, unitCost: rub(500) });
  const [first, second] = store.sales(ALL);
  assert.equal(first.cost, rub(500 + 800));
  assert.equal(second.cost, rub(1000));
  assert.equal(store.totals(ALL).profit, rub(1610 + 500));
});

test('продажа, внесённая задним числом, сдвигает партии у следующих продаж', async () => {
  const store = await newStore();
  store.addSale({ date: '2026-12-04', marketplace: 'wb', product: 'Товар А', qty: 1, unitPrice: rub(1500) });
  assert.deepEqual(store.sales({ ...ALL, to: '2026-12-06' }).map((s) => s.cost), [rub(800), rub(2000), rub(1000)]);
  assert.equal(store.totals(ALL).qty_without_cost, 0);
});

test('продажа больше остатка сохраняется с пометкой, а после закупки пометка уходит', async () => {
  const store = await newStore();
  store.addSale({ date: '2026-12-08', marketplace: 'wb', product: 'Товар А', qty: 3, unitPrice: rub(1500) });
  assert.equal(store.totals(ALL).qty_without_cost, 2);
  store.addReceipt({ date: '2026-12-08', product: 'Товар А', qty: 2, unitCost: rub(900) });
  const totals = store.totals(ALL);
  assert.equal(totals.qty_without_cost, 0);
  assert.equal(totals.cost, rub(4000 + 1000 + 1800));
});

test('повторная загрузка той же продажи отклоняется и ничего не меняет', async () => {
  const store = await newStore();
  const before = store.totals(ALL);
  assert.throws(() =>
    store.addSale({ date: '2026-12-05', marketplace: 'ozon', product: 'Товар А', qty: 2, unitPrice: rub(1500), externalId: 'demo-1' })
  );
  assert.deepEqual(store.totals(ALL), before);
});

test('сорвавшаяся операция откатывается целиком, следующая проходит', async () => {
  const store = await newStore();
  assert.throws(
    () => store.addSale({ date: '2026-12-08', marketplace: 'market', product: 'Лишний товар', qty: 1, unitPrice: rub(100) }),
    /площадка/
  );
  assert.deepEqual(store.products(), ['Товар А', 'Товар Б']);
  store.addReceipt({ date: '2026-12-08', product: 'Товар А', qty: 1, unitCost: rub(900) });
  assert.equal(store.totals(ALL).stock_value, rub(2800 + 900));
});

test('удалённая закупка и удалённая продажа пересчитывают отчёт', async () => {
  const store = await newStore();
  store.removeReceipt(1); // партия по 800 ₽, из неё уже продали
  let totals = store.totals(ALL);
  assert.equal(totals.cost, rub(1000 * 3 + 1200));
  assert.equal(totals.qty_without_cost, 0);
  store.removeSale(2);
  totals = store.totals(ALL);
  assert.deepEqual([totals.revenue, totals.expenses, totals.stock_value], [rub(5400), rub(990), rub(1000 + 1800)]);
  assert.equal(store.all('SELECT COUNT(*) AS n FROM expenses')[0].n, 6);
});

test('неверные данные не попадают в базу', async () => {
  const store = await newStore();
  const good = { date: '2026-12-08', product: 'Товар А', qty: 1, unitCost: rub(900) };
  for (const bad of [{ qty: 0 }, { qty: 1.5 }, { unitCost: -1 }, { date: '2026-02-30' }, { date: '' }, { product: '  ' }]) {
    assert.throws(() => store.addReceipt({ ...good, ...bad }), undefined, JSON.stringify(bad));
  }
  assert.equal(store.stock(ALL.to).length, 3);
});

test('повреждённый файл базы распознаётся', async () => {
  const bytes = (await newStore()).export();
  const broken = async (data) => (await newStore(data)).check();
  await assert.rejects(broken(new TextEncoder().encode('это не база')));
  await assert.rejects(broken(bytes.slice(0, 20000)));
  await broken(bytes);
});

test('сохранённая база открывается с теми же цифрами', async () => {
  const store = await newStore();
  store.addSale({ date: '2026-12-09', marketplace: 'wb', product: 'Товар Б', qty: 1, unitPrice: rub(1300), commission: rub(130) });
  const copy = await newStore(store.export());
  assert.deepEqual(copy.totals(ALL), store.totals(ALL));
  copy.addReceipt({ date: '2026-12-10', product: 'Новый товар', qty: 2, unitCost: rub(100) });
  assert.ok(copy.products().includes('Новый товар'));
});
