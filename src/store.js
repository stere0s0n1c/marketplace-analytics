/* Работа с базой: чтение отчётов и добавление операций с пересчётом FIFO. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./fifo.js'), require('./schema.js'));
  else root.Store = factory(root.Fifo, root.Schema);
})(globalThis, function (Fifo, Schema) {
  const EXPENSE_KINDS = ['commission', 'logistics', 'ads'];

  class Store {
    /** SQL: загруженный sql.js. bytes: сохранённая база, без неё берутся данные из задания. */
    constructor(SQL, bytes) {
      this.db = bytes ? new SQL.Database(bytes) : new SQL.Database();
      this.db.run('PRAGMA foreign_keys = ON');
      if (!bytes) {
        this.db.run(Schema.DDL);
        this.db.run(Schema.SEED);
        this.recalculate();
      }
    }

    all(sql, params = {}) {
      const statement = this.db.prepare(sql);
      try {
        statement.bind(Object.fromEntries(Object.entries(params).map(([name, value]) => [':' + name, value])));
        const rows = [];
        while (statement.step()) rows.push(statement.getAsObject());
        return rows;
      } finally {
        statement.free();
      }
    }

    insert(table, values) {
      const names = Object.keys(values);
      this.db.run(
        `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
        Object.values(values)
      );
      return this.all('SELECT last_insert_rowid() AS id')[0].id;
    }

    /** Либо сохраняется всё вместе с пересчётом, либо ничего. */
    transaction(change) {
      this.db.run('BEGIN');
      try {
        const result = change();
        this.recalculate();
        this.db.run('COMMIT');
        return result;
      } catch (error) {
        this.db.run('ROLLBACK');
        throw error;
      }
    }

    recalculate() {
      const receipts = this.all(
        'SELECT id, product_id AS productId, received_on AS date, qty, unit_cost AS unitCost FROM receipts'
      );
      const sales = this.all(
        `SELECT s.id, l.product_id AS productId, s.sold_on AS date, s.qty
         FROM sales s JOIN listings l ON l.id = s.listing_id`
      );
      this.db.run('DELETE FROM allocations');
      const statement = this.db.prepare(
        'INSERT INTO allocations (sale_id, receipt_id, qty, unit_cost) VALUES (?, ?, ?, ?)'
      );
      for (const a of Fifo.allocate(receipts, sales)) statement.run([a.saleId, a.receiptId, a.qty, a.unitCost]);
      statement.free();
    }

    addReceipt({ date, product, qty, unitCost }) {
      checkDate(date);
      checkQty(qty);
      checkMoney(unitCost, 'Цена закупки');
      const name = String(product || '').trim();
      if (!name) throw new Error('Укажите товар');
      return this.transaction(() =>
        this.insert('receipts', { product_id: this.productId(name), received_on: date, qty, unit_cost: unitCost })
      );
    }

    addSale({ date, marketplace, product, qty, unitPrice, commission = 0, logistics = 0, ads = 0, externalId }) {
      checkDate(date);
      checkQty(qty);
      checkMoney(unitPrice, 'Цена продажи');
      const expenses = { commission, logistics, ads };
      for (const kind of EXPENSE_KINDS) checkMoney(expenses[kind], 'Расход');
      const name = String(product || '').trim();
      if (!name) throw new Error('Укажите товар');
      return this.transaction(() => {
        const saleId = this.insert('sales', {
          listing_id: this.listingId(this.productId(name), marketplace),
          external_id: externalId || 'manual-' + (this.all('SELECT COALESCE(MAX(id), 0) AS id FROM sales')[0].id + 1),
          sold_on: date,
          qty,
          unit_price: unitPrice,
        });
        for (const kind of EXPENSE_KINDS) this.insert('expenses', { sale_id: saleId, kind, amount: expenses[kind] });
        return saleId;
      });
    }

    removeSale(id) {
      this.transaction(() => this.db.run('DELETE FROM sales WHERE id = ?', [id]));
    }

    removeReceipt(id) {
      this.transaction(() => {
        this.db.run('DELETE FROM allocations'); // списания ссылаются на партию, их соберёт пересчёт
        this.db.run('DELETE FROM receipts WHERE id = ?', [id]);
      });
    }

    productId(name) {
      const found = this.all('SELECT id FROM products WHERE name = :name', { name })[0];
      return found ? found.id : this.insert('products', { name });
    }

    listingId(productId, marketplaceCode) {
      const marketplace = this.all('SELECT id FROM marketplaces WHERE code = :code', { code: marketplaceCode })[0];
      if (!marketplace) throw new Error('Неизвестная площадка');
      const found = this.all(
        'SELECT id FROM listings WHERE product_id = :product AND marketplace_id = :marketplace ORDER BY id LIMIT 1',
        { product: productId, marketplace: marketplace.id }
      )[0];
      if (found) return found.id;
      return this.insert('listings', {
        product_id: productId,
        marketplace_id: marketplace.id,
        external_id: `manual-${productId}`,
      });
    }

    /** Текст запроса, из которого строится таблица на экране. */
    static sql(group) {
      return Schema.report(group);
    }

    report(filter, group = 'both') {
      return this.all(Schema.report(group), filter);
    }

    /** Итоги за период. Остаток общий для всех площадок и берётся на конец периода. */
    totals(filter) {
      const row = this.report(filter, 'total')[0];
      const totals = Object.fromEntries(
        Object.entries(row).map(([key, value]) => [key, key === 'margin' ? value : value || 0])
      );
      const stock = this.stock(filter.to);
      totals.stock_qty = stock.reduce((sum, batch) => sum + batch.qty_left, 0);
      totals.stock_value = stock.reduce((sum, batch) => sum + batch.qty_left * batch.unit_cost, 0);
      return totals;
    }

    sales(filter) {
      const parts = new Map();
      for (const part of this.all(Schema.ALLOCATIONS)) {
        if (!parts.has(part.sale_id)) parts.set(part.sale_id, []);
        parts.get(part.sale_id).push(part);
      }
      return this.all(Schema.SALES, filter).map((sale) => ({
        ...sale,
        expenses: sale.commission + sale.logistics + sale.ads,
        profit: sale.revenue - sale.cost - sale.commission - sale.logistics - sale.ads,
        batches: parts.get(sale.sale_id) || [],
      }));
    }

    stock(to) {
      return this.all(Schema.STOCK, { to });
    }

    products() {
      return this.all('SELECT name FROM products ORDER BY name').map((row) => row.name);
    }

    marketplaces() {
      return this.all('SELECT code, name FROM marketplaces ORDER BY id');
    }

    /** Бросает ошибку, если сохранённый файл повреждён или в нём нет нужных таблиц. */
    check() {
      const [{ quick_check: result }] = this.all('PRAGMA quick_check');
      if (result !== 'ok') throw new Error(result);
      const everything = { from: '0001-01-01', to: '9999-12-31', marketplace: 'all' };
      this.totals(everything);
      this.sales(everything);
    }

    /** Файл базы целиком. После export() sql.js сбрасывает настройки, возвращаем проверку связей. */
    export() {
      const bytes = this.db.export();
      this.db.run('PRAGMA foreign_keys = ON');
      return bytes;
    }
  }

  function checkDate(value) {
    const valid = /^\d{4}-\d{2}-\d{2}$/.test(value || '') && !Number.isNaN(Date.parse(value));
    if (!valid || new Date(value).toISOString().slice(0, 10) !== value) throw new Error('Укажите дату');
  }

  function checkQty(value) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error('Количество должно быть целым числом больше нуля');
  }

  function checkMoney(value, label) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${label}: укажите сумму не меньше нуля`);
  }

  return Store;
});
