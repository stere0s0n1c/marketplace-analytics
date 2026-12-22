/*
 * Структура базы, данные из задания и запросы отчёта.
 * Деньги хранятся в копейках целыми числами, даты строками ГГГГ-ММ-ДД.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Schema = factory();
})(globalThis, function () {
  const DDL = `
CREATE TABLE marketplaces (
  id   INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL
);

CREATE TABLE products (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);

-- Один товар на разных площадках имеет разные идентификаторы
CREATE TABLE listings (
  id             INTEGER PRIMARY KEY,
  product_id     INTEGER NOT NULL REFERENCES products(id),
  marketplace_id INTEGER NOT NULL REFERENCES marketplaces(id),
  external_id    TEXT NOT NULL,
  UNIQUE (marketplace_id, external_id)
);

-- Каждое поступление это отдельная партия со своей ценой
CREATE TABLE receipts (
  id          INTEGER PRIMARY KEY,
  product_id  INTEGER NOT NULL REFERENCES products(id),
  received_on TEXT    NOT NULL,
  qty         INTEGER NOT NULL CHECK (qty > 0),
  unit_cost   INTEGER NOT NULL CHECK (unit_cost >= 0)
);

-- external_id защищает от повторной загрузки одной и той же продажи
CREATE TABLE sales (
  id          INTEGER PRIMARY KEY,
  listing_id  INTEGER NOT NULL REFERENCES listings(id),
  external_id TEXT    NOT NULL,
  sold_on     TEXT    NOT NULL,
  qty         INTEGER NOT NULL CHECK (qty > 0),
  unit_price  INTEGER NOT NULL CHECK (unit_price >= 0),
  UNIQUE (listing_id, external_id)
);

CREATE TABLE expenses (
  id      INTEGER PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  kind    TEXT    NOT NULL CHECK (kind IN ('commission', 'logistics', 'ads')),
  amount  INTEGER NOT NULL CHECK (amount >= 0),
  UNIQUE (sale_id, kind)
);

-- Возвраты заложены в структуру, в расчёте и на экране их пока нет
CREATE TABLE returns (
  id          INTEGER PRIMARY KEY,
  sale_id     INTEGER NOT NULL REFERENCES sales(id),
  external_id TEXT    NOT NULL,
  returned_on TEXT    NOT NULL,
  qty         INTEGER NOT NULL CHECK (qty > 0),
  restocked   INTEGER NOT NULL DEFAULT 1 CHECK (restocked IN (0, 1)),
  UNIQUE (sale_id, external_id)
);

-- Результат FIFO: какая партия ушла на какую продажу. Пересобирается целиком.
-- receipt_id IS NULL: закупки не хватило, себестоимость неизвестна.
CREATE TABLE allocations (
  id         INTEGER PRIMARY KEY,
  sale_id    INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  receipt_id INTEGER REFERENCES receipts(id),
  qty        INTEGER NOT NULL CHECK (qty > 0),
  unit_cost  INTEGER,
  CHECK ((receipt_id IS NULL) = (unit_cost IS NULL))
);

CREATE INDEX sales_by_date          ON sales(sold_on);
CREATE INDEX receipts_by_date       ON receipts(received_on);
CREATE INDEX allocations_by_sale    ON allocations(sale_id);
CREATE INDEX allocations_by_receipt ON allocations(receipt_id);

-- Одна строка на продажу. Итоги, таблица и расшифровка читают только её,
-- поэтому не могут разойтись между собой.
CREATE VIEW sale_facts AS
SELECT s.id   AS sale_id,
       s.sold_on,
       p.id   AS product_id,
       p.name AS product,
       m.code AS marketplace_code,
       m.name AS marketplace,
       s.qty,
       s.unit_price,
       s.qty * s.unit_price AS revenue,
       (SELECT COALESCE(SUM(a.qty * a.unit_cost), 0) FROM allocations a WHERE a.sale_id = s.id) AS cost,
       (SELECT COALESCE(SUM(a.qty), 0) FROM allocations a WHERE a.sale_id = s.id AND a.receipt_id IS NULL) AS qty_without_cost,
       (SELECT COALESCE(SUM(e.amount), 0) FROM expenses e WHERE e.sale_id = s.id AND e.kind = 'commission') AS commission,
       (SELECT COALESCE(SUM(e.amount), 0) FROM expenses e WHERE e.sale_id = s.id AND e.kind = 'logistics') AS logistics,
       (SELECT COALESCE(SUM(e.amount), 0) FROM expenses e WHERE e.sale_id = s.id AND e.kind = 'ads') AS ads
FROM sales s
JOIN listings l     ON l.id = s.listing_id
JOIN products p     ON p.id = l.product_id
JOIN marketplaces m ON m.id = l.marketplace_id;
`;

  const SEED = `
INSERT INTO marketplaces (id, code, name) VALUES (1, 'ozon', 'Ozon'), (2, 'wb', 'Wildberries');
INSERT INTO products (id, name) VALUES (1, 'Товар А'), (2, 'Товар Б');
INSERT INTO listings (id, product_id, marketplace_id, external_id) VALUES
  (1, 1, 1, 'OZ-100500'), (2, 1, 2, 'WB-778001'), (3, 2, 1, 'OZ-100777');
INSERT INTO receipts (id, product_id, received_on, qty, unit_cost) VALUES
  (1, 1, '2026-12-01', 1,  80000),
  (2, 1, '2026-12-03', 3, 100000),
  (3, 2, '2026-12-04', 5,  60000);
INSERT INTO sales (id, listing_id, external_id, sold_on, qty, unit_price) VALUES
  (1, 1, 'demo-1', '2026-12-05', 2, 150000),
  (2, 2, 'demo-2', '2026-12-06', 1, 150000),
  (3, 3, 'demo-3', '2026-12-07', 2, 120000);
INSERT INTO expenses (sale_id, kind, amount) VALUES
  (1, 'commission', 30000), (1, 'logistics', 10000), (1, 'ads', 15000),
  (2, 'commission', 15000), (2, 'logistics',  5000), (2, 'ads', 10000),
  (3, 'commission', 24000), (3, 'logistics', 12000), (3, 'ads',  8000);
`;

  const GROUPS = {
    both: { fields: 'product_id, product, marketplace_code, marketplace', by: 'GROUP BY product_id, marketplace_code' },
    product: { fields: 'product_id, product, NULL AS marketplace_code, NULL AS marketplace', by: 'GROUP BY product_id' },
    marketplace: { fields: 'NULL AS product_id, NULL AS product, marketplace_code, marketplace', by: 'GROUP BY marketplace_code' },
    total: { fields: 'COUNT(*) AS sales_count', by: '' },
  };

  /** Главный отчёт. group: both, product, marketplace или total. */
  function report(group) {
    const { fields, by } = GROUPS[group];
    return `
SELECT ${fields},
       SUM(qty)                          AS qty,
       SUM(revenue)                      AS revenue,
       SUM(cost)                         AS cost,
       SUM(commission)                   AS commission,
       SUM(logistics)                    AS logistics,
       SUM(ads)                          AS ads,
       SUM(commission + logistics + ads) AS expenses,
       SUM(revenue - cost - commission - logistics - ads) AS profit,
       ROUND(100.0 * SUM(revenue - cost - commission - logistics - ads)
             / NULLIF(SUM(revenue), 0), 1) AS margin,
       SUM(qty_without_cost)             AS qty_without_cost
FROM sale_facts
WHERE sold_on BETWEEN :from AND :to
  AND (:marketplace = 'all' OR marketplace_code = :marketplace)
${by}
ORDER BY profit DESC`.trim();
  }

  /** Что осталось от каждой партии на конец дня :to. */
  const STOCK = `
SELECT r.id AS receipt_id,
       p.name AS product,
       r.received_on,
       r.qty,
       r.unit_cost,
       r.qty - COALESCE((
         SELECT SUM(a.qty)
         FROM allocations a
         JOIN sales s ON s.id = a.sale_id
         WHERE a.receipt_id = r.id AND s.sold_on <= :to
       ), 0) AS qty_left
FROM receipts r
JOIN products p ON p.id = r.product_id
WHERE r.received_on <= :to
ORDER BY p.name, r.received_on, r.id`.trim();

  const SALES = `
SELECT * FROM sale_facts
WHERE sold_on BETWEEN :from AND :to
  AND (:marketplace = 'all' OR marketplace_code = :marketplace)
ORDER BY sold_on, sale_id`.trim();

  const ALLOCATIONS = `
SELECT a.sale_id, a.receipt_id, a.qty, a.unit_cost, r.received_on
FROM allocations a
LEFT JOIN receipts r ON r.id = a.receipt_id
ORDER BY a.id`.trim();

  return { DDL, SEED, report, STOCK, SALES, ALLOCATIONS };
});
