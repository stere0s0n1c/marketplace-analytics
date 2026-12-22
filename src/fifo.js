/*
 * Себестоимость по FIFO: первыми списываются самые ранние закупки.
 *
 * Расчёт каждый раз идёт по всей истории с начала. Поэтому закупка или
 * продажа, внесённая задним числом, сама встаёт на своё место.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Fifo = factory();
})(globalThis, function () {
  const RECEIPT = 0; // в один день сначала приходит товар, потом продаётся
  const SALE = 1;

  /**
   * receipts: [{ id, productId, date, qty, unitCost }]
   * sales:    [{ id, productId, date, qty }]
   * Возвращает [{ saleId, receiptId, qty, unitCost }].
   * Если товара не хватило, остаток продажи возвращается строкой
   * с receiptId = null и unitCost = null: себестоимость неизвестна.
   */
  function allocate(receipts, sales) {
    const events = [
      ...receipts.map((item) => ({ kind: RECEIPT, item })),
      ...sales.map((item) => ({ kind: SALE, item })),
    ].sort(
      (a, b) =>
        (a.item.date < b.item.date ? -1 : a.item.date > b.item.date ? 1 : 0) ||
        a.kind - b.kind ||
        a.item.id - b.item.id
    );

    const batchesByProduct = new Map();
    const allocations = [];

    for (const { kind, item } of events) {
      if (!batchesByProduct.has(item.productId)) batchesByProduct.set(item.productId, []);
      const batches = batchesByProduct.get(item.productId);

      if (kind === RECEIPT) {
        batches.push({ receiptId: item.id, left: item.qty, unitCost: item.unitCost });
        continue;
      }

      let need = item.qty;
      while (need > 0 && batches.length > 0) {
        const batch = batches[0];
        const qty = Math.min(need, batch.left);
        allocations.push({ saleId: item.id, receiptId: batch.receiptId, qty, unitCost: batch.unitCost });
        batch.left -= qty;
        need -= qty;
        if (batch.left === 0) batches.shift();
      }
      if (need > 0) allocations.push({ saleId: item.id, receiptId: null, qty: need, unitCost: null });
    }
    return allocations;
  }

  return { allocate };
});
