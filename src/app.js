/* Экран. Все цифры берутся из Store, здесь только показ и ввод. */
(function () {
  const STORAGE_KEY = 'marketplace-analytics.v1';
  const EXPENSES = [
    ['commission', 'Комиссия'],
    ['ads', 'Реклама'],
    ['logistics', 'Логистика'],
  ];
  const METRICS = {
    profit: 'Прибыль',
    revenue: 'Выручка',
    margin: 'Маржа',
    cost: 'Себестоимость проданного товара',
    expenses: 'Расходы площадок',
    commission: 'Комиссия',
    ads: 'Реклама',
    logistics: 'Логистика',
    stock: 'Деньги в остатках',
  };
  const COLUMNS = [
    ['qty', 'Продано, шт.'],
    ['revenue', 'Выручка'],
    ['cost', 'Себестоимость'],
    ['expenses', 'Расходы'],
    ['profit', 'Прибыль'],
    ['margin', 'Маржа'],
  ];
  const GROUPS = { both: 'Товар и площадка', product: 'Товары', marketplace: 'Площадки' };
  const NEW_PRODUCT = '__new__';

  const state = { from: '', to: '', marketplace: 'all', group: 'both', sort: 'profit', direction: -1, tab: 'sales' };
  let SQL;
  let store;
  let beforeChange; // копия базы до последнего изменения, для кнопки «Отменить»
  let knownData; // что лежало в хранилище, когда эта вкладка читала или писала его последний раз
  let pressedOutside = false;
  let toastTimer;
  let resetTimer;

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  /* Форматы */
  const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (value) => String(value).replace(/[&<>"']/g, (char) => escapes[char]);
  const minus = (text) => text.replace('-', '−');
  const whole = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
  const cents = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const amount = (kopecks) => minus((kopecks % 100 ? cents : whole).format(kopecks / 100));
  const money = (kopecks) => amount(kopecks) + '\u00a0₽';
  // Крупные суммы в заголовках без копеек, точные стоят в таблице и расшифровке
  const headline = (kopecks) => (Math.abs(kopecks) < 1e7 ? money(kopecks) : money(Math.round(kopecks / 100) * 100));
  const pieces = (qty) => whole.format(qty) + '\u00a0шт.';
  const tenth = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const percent = (value) => (value === null ? 'нет' : minus(tenth.format(value)) + '%');
  const share = (part, all) => percent(all ? (100 * part) / all : null);
  const today = () => {
    const now = new Date();
    return isoDate(now.getFullYear(), now.getMonth(), now.getDate());
  };
  const isoDate = (year, month, day) => new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
  const date = (iso) => {
    const [year, month, day] = iso.split('-');
    return year === String(new Date().getFullYear()) ? `${day}.${month}` : `${day}.${month}.${year}`;
  };
  const tag = (code, name) => `<span class="tag tag-${esc(code)}">${esc(name)}</span>`;

  const filter = () => ({
    from: state.from || '0001-01-01',
    to: state.to || '9999-12-31',
    marketplace: state.marketplace,
  });

  function periodText() {
    if (!state.from && !state.to) return 'за всё время';
    if (state.from === state.to) return `за ${date(state.from)}`;
    return [state.from && `с ${date(state.from)}`, state.to && `по ${date(state.to)}`].filter(Boolean).join(' ');
  }

  const marketplaceName = (code) => store.marketplaces().find((m) => m.code === code)?.name;

  /* Хранение в браузере */
  function load() {
    try {
      knownData = localStorage.getItem(STORAGE_KEY);
      if (knownData) {
        const saved = new Store(SQL, Uint8Array.from(atob(knownData), (char) => char.charCodeAt(0)));
        saved.check();
        return saved;
      }
    } catch (error) {
      console.info('Сохранённая база не прочиталась:', error.message);
      toast('Сохранённые данные не прочитались, поэтому показаны исходные.');
    }
    return new Store(SQL);
  }

  /** Если данные изменила другая вкладка, берём их. Возвращает true, когда пришлось обновиться. */
  function refresh() {
    try {
      if (localStorage.getItem(STORAGE_KEY) === knownData) return false;
    } catch {
      return false;
    }
    store = load();
    beforeChange = undefined;
    return true;
  }

  function refreshScreen() {
    if (!refresh()) return;
    render();
    toast('Данные изменились в другой вкладке, цифры обновлены.');
  }

  function save() {
    try {
      let text = '';
      for (const byte of store.export()) text += String.fromCharCode(byte);
      knownData = btoa(text);
      localStorage.setItem(STORAGE_KEY, knownData);
    } catch (error) {
      $('#storage-note').textContent = 'Браузер не разрешил сохранить данные: после перезагрузки вернутся исходные.';
    }
  }

  /* Показ */
  function render() {
    const before = new Map($$('[data-figure]').map((node) => [node.dataset.figure, node.textContent]));
    const totals = store.totals(filter());
    renderFilters();
    renderWarning(totals);
    renderResult(totals);
    renderSplit(totals);
    renderProducts(totals);
    renderStock();
    renderOperations();
    $('#sql').textContent = Store.sql(state.group);
    for (const node of $$('[data-figure]')) {
      const old = before.get(node.dataset.figure);
      if (old !== undefined && old !== node.textContent) node.classList.add('is-changed');
    }
  }

  function renderFilters() {
    const form = $('#filters');
    for (const name of ['from', 'to']) {
      if (document.activeElement !== form[name]) form[name].value = state[name]; // не мешаем набирать дату
    }
    $('#period-error').hidden = true;
    const [monthStart, monthEnd] = currentMonth();
    const period = !state.from && !state.to ? 'all' : state.from === monthStart && state.to === monthEnd ? 'month' : '';
    for (const button of $$('[data-period]')) button.setAttribute('aria-pressed', button.dataset.period === period);
    $('#marketplaces').innerHTML = [{ code: 'all', name: 'Все площадки' }, ...store.marketplaces()]
      .map((m) => `<button type="button" data-marketplace="${esc(m.code)}" aria-pressed="${m.code === state.marketplace}">${esc(m.name)}</button>`)
      .join('');
  }

  function renderWarning(totals) {
    const missing = new Map(); // товар → сколько штук и к какой дате нужна закупка
    for (const sale of store.sales(filter())) {
      if (!sale.qty_without_cost) continue;
      const item = missing.get(sale.product) || { qty: 0, date: sale.sold_on };
      item.qty += sale.qty_without_cost;
      missing.set(sale.product, item);
    }
    const [first] = missing;
    const html = totals.qty_without_cost
      ? `<div class="warn">
          <p><b>Не хватает закупки:</b> ${[...missing].map(([name, item]) => `${esc(name)} (${pieces(item.qty)}, поступление нужно не позже ${date(item.date)})`).join(', ')}.
          Себестоимость этих штук неизвестна и не вычтена, поэтому прибыль завышена.</p>
          <button type="button" class="btn" data-action="add-receipt" data-product="${esc(first[0])}" data-date="${first[1].date}">Добавить поступление</button>
        </div>`
      : '';
    // Блок читают программы экранного доступа, поэтому меняем его, только когда изменился текст
    if ($('#warning').dataset.html !== html) {
      $('#warning').dataset.html = html;
      $('#warning').innerHTML = html;
    }
  }

  function renderResult(t) {
    const figure = (metric, value, note) => `
      <div>
        <p class="label">${metric === 'expenses' ? 'Расходы' : METRICS[metric]}</p>
        <button type="button" class="figure${t[metric] < 0 ? ' is-loss' : ''}" data-details="${metric}" data-figure="${metric}">${value}</button>
        <p class="note">${note}</p>
      </div>`;
    const stockDate = state.to && state.to < today() ? `на конец ${date(state.to)}` : 'на сегодня';
    $('#result').innerHTML = `
      <div>
        <p class="label">${t.profit < 0 ? 'Убыток' : 'Прибыль'} ${periodText()}${state.marketplace === 'all' ? '' : ', ' + esc(marketplaceName(state.marketplace))}</p>
        <button type="button" class="figure figure-main ${profitClass(t)}" data-details="profit" data-figure="profit">${headline(t.profit)}</button>
        <p class="story">${story(t)}</p>
        <p class="note">Нажмите на любую цифру, чтобы увидеть, из чего она сложилась.</p>
      </div>
      <div class="figures">
        ${figure('revenue', headline(t.revenue), `продано ${pieces(t.qty)}`)}
        ${figure('margin', percent(t.margin), 'доля прибыли в выручке')}
        ${figure('expenses', headline(t.expenses), t.revenue ? `${share(t.expenses, t.revenue)} выручки` : 'комиссия, реклама, логистика')}
        ${figure('stock', headline(t.stock_value), `${pieces(t.stock_qty)} ${stockDate}${state.marketplace === 'all' ? '' : ', общие для всех площадок'}`)}
      </div>`;
  }

  /** Цвет прибыли: убыток, обычная или завышенная из-за нехватки закупки. */
  const profitClass = (row) => (row.profit < 0 ? 'is-loss' : row.qty_without_cost ? 'is-doubtful' : 'is-profit');

  /** Короткий вывод для того, кто открыл страницу на минуту. */
  function story(t) {
    if (!t.sales_count) return 'За этот период продаж нет.';
    const place = (row) => `${esc(row.product)} на ${esc(row.marketplace)}`;
    const rows = store.report(filter(), 'both');
    const complete = rows.filter((row) => !row.qty_without_cost); // без закупки прибыль завышена, сравнивать нельзя
    const losing = rows.filter((row) => row.profit < 0).reverse();
    const costly = rows.filter((row) => row.revenue > 0).sort((a, b) => b.expenses / b.revenue - a.expenses / a.revenue)[0];
    const [kind, name] = [...EXPENSES].sort((a, b) => t[b[0]] - t[a[0]])[0];
    const sentences = [];
    if (t.qty_without_cost) sentences.push('Прибыль завышена: не по всем продажам есть закупка.');
    if (complete[0]?.profit > 0) sentences.push(`Больше всего принёс ${place(complete[0])}: ${money(complete[0].profit)}.`);
    if (losing.length) {
      sentences.push(`В минусе ${losing.slice(0, 2).map((row) => `${place(row)} (${money(row.profit)})`).join(', ')}${losing.length > 2 ? ` и ещё ${losing.length - 2}` : ''}.`);
    }
    if (t[kind] > 0) sentences.push(`Самый крупный расход площадок: ${name.toLowerCase()}, ${money(t[kind])}.`);
    if (rows.length > 1 && costly?.expenses > 0) {
      sentences.push(`Дороже всего продавать ${place(costly)}: расходы забирают ${share(costly.expenses, costly.revenue)} выручки.`);
    }
    return sentences.join(' ');
  }

  function renderSplit(t) {
    const parts = [['cost', 'Себестоимость', t.cost], ...EXPENSES.map(([key, name]) => [key, name, t[key]])];
    if (t.profit >= 0) parts.push(['profit', 'Прибыль', t.profit]);
    const section = $('#split');
    section.hidden = !t.sales_count;
    section.innerHTML = `
      <div class="section-head"><h2 id="split-title">Куда ушла выручка</h2>
        ${t.profit < 0 ? `<p class="mark">Затраты больше выручки на ${money(-t.profit)}</p>` : ''}</div>
      <div class="bar" aria-hidden="true">${parts
        .filter(([, , value]) => value > 0)
        .map(([key, , value]) => `<span class="color-${key}" style="flex-grow:${value}"></span>`)
        .join('')}</div>
      <ul class="split">${parts
        .map(([key, name, value]) => `
        <li><button type="button" data-details="${key}">
          <i class="color-${key}"></i><span>${name}</span><span class="number">${headline(value)}</span>
          <span class="share">${share(value, t.revenue)}</span>
        </button></li>`)
        .join('')}</ul>`;
  }

  function renderProducts(t) {
    const rows = store.report(filter(), state.group);
    const value = (row) => (state.sort === 'name' ? rowName(row) : row[state.sort] ?? -Infinity);
    rows.sort((a, b) => (value(a) < value(b) ? -1 : value(a) > value(b) ? 1 : 0) * state.direction);
    const head = [['name', GROUPS[state.group]], ...COLUMNS]
      .map(([key, name]) => `<th scope="col"${key === state.sort ? ` aria-sort="${state.direction < 0 ? 'descending' : 'ascending'}"` : ''}><button type="button" data-sort="${key}">${name}</button></th>`)
      .join('');
    const cells = (row) => `
      <td data-label="Продано, шт.">${whole.format(row.qty)}</td>
      <td data-label="Выручка">${money(row.revenue)}</td>
      <td data-label="Себестоимость">${money(row.cost)}${row.qty_without_cost ? `<small class="mark">нет закупки на ${pieces(row.qty_without_cost)}</small>` : ''}</td>
      <td data-label="Расходы">${money(row.expenses)}<small>${share(row.expenses, row.revenue)} выручки</small></td>
      <td data-label="Прибыль" class="${profitClass(row)}">${money(row.profit)}${row.qty_without_cost ? '<small>завышена</small>' : ''}</td>
      <td data-label="Маржа">${percent(row.margin)}</td>`;
    $('#products').innerHTML = `
      <div class="section-head">
        <h2 id="products-title">Товары и площадки</h2>
        <div class="group" role="group" aria-label="Как сгруппировать">${Object.entries(GROUPS)
          .map(([key, name]) => `<button type="button" data-group="${key}" aria-pressed="${key === state.group}">${name}</button>`)
          .join('')}</div>
      </div>
      ${rows.length
        ? `<table>
        <thead><tr>${head}</tr></thead>
        <tbody>${rows
          .map((row) => `<tr><td class="name"><button type="button" data-details="profit" data-product="${row.product_id ?? ''}" data-place="${row.marketplace_code ?? ''}">${row.product ? esc(row.product) : esc(row.marketplace)}</button> ${row.product && row.marketplace ? tag(row.marketplace_code, row.marketplace) : ''}</td>${cells(row)}</tr>`)
          .join('')}</tbody>
        ${rows.length > 1 ? `<tfoot><tr><td class="name">Итого</td>${cells(t)}</tr></tfoot>` : ''}
      </table>`
        : '<p class="empty">За этот период продаж нет.</p>'}`;
  }

  const rowName = (row) => [row.product, row.marketplace].filter(Boolean).join(' ').toLowerCase();

  function renderStock() {
    const batches = store.stock(filter().to).filter((batch) => batch.qty_left > 0);
    const total = batches.reduce((sum, batch) => sum + batch.qty_left * batch.unit_cost, 0);
    $('#stock').innerHTML = `
      <div class="section-head"><h2 id="stock-title">Остатки</h2>
        <p class="note">${state.to && state.to < today() ? `на конец ${date(state.to)}` : 'на сегодня'}, по партиям</p></div>
      ${batches.length
        ? `<table>
        <thead><tr><th scope="col">Товар</th><th scope="col">Осталось</th><th scope="col">Цена закупки</th><th scope="col">Сумма</th></tr></thead>
        <tbody>${batches
          .map((batch) => `<tr>
            <td class="name">${esc(batch.product)}<small>партия от ${date(batch.received_on)}</small></td>
            <td data-label="Осталось">${pieces(batch.qty_left)}</td>
            <td data-label="Цена закупки">${money(batch.unit_cost)}</td>
            <td data-label="Сумма">${money(batch.qty_left * batch.unit_cost)}</td></tr>`)
          .join('')}</tbody>
        <tfoot><tr><td class="name">Итого</td><td data-label="Осталось">${pieces(batches.reduce((sum, b) => sum + b.qty_left, 0))}</td><td></td><td data-label="Сумма">${money(total)}</td></tr></tfoot>
      </table>`
        : '<p class="empty">Товара на складе нет.</p>'}`;
  }

  function renderOperations() {
    const range = filter();
    const sales = store.sales(range);
    const receipts = store.stock(range.to).filter((batch) => batch.received_on >= range.from).sort((a, b) => (a.received_on < b.received_on ? -1 : 1));
    const salesTable = () => `
      <thead><tr><th scope="col">Продажа</th><th scope="col">Кол-во</th><th scope="col">Цена</th><th scope="col">Сумма</th><th scope="col">Прибыль</th><th><span class="hidden">Удалить</span></th></tr></thead>
      <tbody>${sales
        .map((sale) => `<tr>
          <td class="name"><button type="button" data-details="profit" data-sale="${sale.sale_id}">${esc(sale.product)}</button> ${tag(sale.marketplace_code, sale.marketplace)}<small>${date(sale.sold_on)}</small></td>
          <td data-label="Кол-во">${pieces(sale.qty)}</td>
          <td data-label="Цена">${money(sale.unit_price)}</td>
          <td data-label="Сумма">${money(sale.revenue)}</td>
          <td data-label="Прибыль" class="${profitClass(sale)}">${money(sale.profit)}${sale.qty_without_cost ? '<small>завышена</small>' : ''}</td>
          ${removeCell('remove-sale', sale.sale_id, `Удалить продажу: ${sale.product}, ${date(sale.sold_on)}`)}</tr>`)
        .join('')}</tbody>`;
    const receiptsTable = () => `
      <thead><tr><th scope="col">Поступление</th><th scope="col">Пришло</th><th scope="col">Цена закупки</th><th scope="col">Сумма</th><th scope="col">Осталось</th><th><span class="hidden">Удалить</span></th></tr></thead>
      <tbody>${receipts
        .map((batch) => `<tr>
          <td class="name">${esc(batch.product)}<small>${date(batch.received_on)}</small></td>
          <td data-label="Пришло">${pieces(batch.qty)}</td>
          <td data-label="Цена закупки">${money(batch.unit_cost)}</td>
          <td data-label="Сумма">${money(batch.qty * batch.unit_cost)}</td>
          <td data-label="Осталось">${pieces(batch.qty_left)}</td>
          ${removeCell('remove-receipt', batch.receipt_id, `Удалить поступление: ${batch.product}, ${date(batch.received_on)}`)}</tr>`)
        .join('')}</tbody>`;
    const tabs = [['sales', `Продажи, ${sales.length}`], ['receipts', `Поступления, ${receipts.length}`]];
    const list = state.tab === 'sales' ? sales : receipts;
    $('#operations').innerHTML = `
      <div class="section-head"><h2 id="operations-title">Операции</h2>
        <div class="group" role="group" aria-label="Какие операции показать">${tabs
          .map(([key, name]) => `<button type="button" data-tab="${key}" aria-pressed="${key === state.tab}">${name}</button>`)
          .join('')}</div></div>
      ${list.length ? `<table class="four">${state.tab === 'sales' ? salesTable() : receiptsTable()}</table>` : '<p class="empty">За этот период операций нет.</p>'}`;
  }

  const removeCell = (action, id, label) =>
    `<td class="remove"><button type="button" data-action="${action}" data-id="${id}" aria-label="${esc(label)}" title="Удалить">×</button></td>`;

  /* Расшифровка цифры */
  function openDetails(metric, scope = {}) {
    const dialog = $('#details');
    dialog.innerHTML = metric === 'stock' ? stockDetails() : salesDetails(metric, scope);
    dialog.showModal();
    dialog.scrollTop = 0;
  }

  function detailsHead(title, value) {
    return `<div class="dialog-head"><div><h2 id="details-title">${title}: ${value}</h2></div>
      <button type="button" class="close" data-action="close" aria-label="Закрыть">×</button></div>`;
  }

  function salesDetails(metric, { product, place, sale: saleId }) {
    const sales = store.sales(filter()).filter(
      (s) =>
        (!product || s.product_id === Number(product)) &&
        (!place || s.marketplace_code === place) &&
        (!saleId || s.sale_id === Number(saleId))
    );
    const sum = (key) => sales.reduce((total, sale) => total + sale[key], 0);
    const [revenue, cost, expenses, profit] = ['revenue', 'cost', 'expenses', 'profit'].map(sum);
    const plus = (key) => (sales.length > 1 && sales.length < 7 ? sales.map((s) => amount(s[key])).join(' + ') + ' = ' : '') + money(sum(key));
    const formulas = {
      profit: `выручка ${amount(revenue)} − себестоимость ${amount(cost)} − расходы ${amount(expenses)} = ${money(profit)}`,
      margin: `прибыль ${amount(profit)} ÷ выручка ${amount(revenue)} = ${share(profit, revenue)}`,
      expenses: `${EXPENSES.map(([key, name]) => `${name.toLowerCase()} ${amount(sum(key))}`).join(' + ')} = ${money(expenses)}`,
    };
    const value = metric === 'margin' ? share(profit, revenue) : money(sum(metric));
    const first = sales[0];
    const what = !first
      ? ''
      : [product || saleId ? first.product : '', place || saleId ? first.marketplace : state.marketplace === 'all' ? '' : marketplaceName(state.marketplace)]
          .filter(Boolean)
          .join(' на ');
    return `${detailsHead(METRICS[metric], value)}
      <p class="note">${[esc(what), saleId && first ? date(first.sold_on) : periodText()].filter(Boolean).join(', ')}</p>
      ${sales.length
        ? `<p class="formula">${formulas[metric] || plus(metric)}</p><div>${sales.map((sale) => saleCalc(sale, metric)).join('')}</div>`
        : '<p class="empty">За этот период продаж нет.</p>'}`;
  }

  function saleCalc(sale, metric) {
    const focus = (...keys) => (keys.includes(metric) ? ' class="is-focus"' : '');
    const batches = sale.batches
      .map((part) => part.receipt_id === null
        ? `<span class="mark">${whole.format(part.qty)} без закупки, себестоимость неизвестна</span>`
        : `${whole.format(part.qty)} × ${amount(part.unit_cost)} (партия от ${date(part.received_on)})`)
      .join(' + ');
    return `<div class="calc">
      <h3><span>${esc(sale.product)} ${tag(sale.marketplace_code, sale.marketplace)}</span><span>${date(sale.sold_on)}</span></h3>
      <dl>
        <dt${focus('revenue')}>Выручка</dt><dd${focus('revenue')}>${whole.format(sale.qty)} × ${amount(sale.unit_price)} = ${money(sale.revenue)}</dd>
        <dt${focus('cost')}>Себестоимость</dt><dd${focus('cost')}>${batches} = ${money(sale.cost)}</dd>
        <dt${focus('expenses')}>Расходы</dt><dd${focus('expenses')}>${EXPENSES.map(([key, name]) => `<span${focus(key)}>${name.toLowerCase()} ${amount(sale[key])}</span>`).join(' + ')} = ${money(sale.expenses)}</dd>
        <dt${focus('profit', 'margin')}>Прибыль</dt><dd${focus('profit', 'margin')}>${amount(sale.revenue)} − ${amount(sale.cost)} − ${amount(sale.expenses)} = ${money(sale.profit)}, маржа ${share(sale.profit, sale.revenue)}</dd>
      </dl></div>`;
  }

  function stockDetails() {
    const batches = store.stock(filter().to);
    const total = batches.reduce((sum, batch) => sum + batch.qty_left * batch.unit_cost, 0);
    const left = batches.filter((batch) => batch.qty_left > 0);
    return `${detailsHead(METRICS.stock, money(total))}
      <p class="note">${state.to && state.to < today() ? `На конец ${date(state.to)}` : 'На сегодня'}. Первыми списываются самые ранние партии, поэтому остаётся товар из последних.</p>
      ${left.length > 1 && left.length < 7 ? `<p class="formula">${left.map((b) => amount(b.qty_left * b.unit_cost)).join(' + ')} = ${money(total)}</p>` : ''}
      <div>${batches
        .map((batch) => `<div class="calc">
          <h3><span>${esc(batch.product)}</span><span>партия от ${date(batch.received_on)}</span></h3>
          <dl><dt>Количество</dt><dd>пришло ${batch.qty} − продано ${batch.qty - batch.qty_left} = осталось ${batch.qty_left}</dd>
          <dt>Сумма</dt><dd>${batch.qty_left} × ${amount(batch.unit_cost)} = ${money(batch.qty_left * batch.unit_cost)}</dd></dl></div>`)
        .join('') || '<p class="empty">Поступлений ещё не было.</p>'}</div>`;
  }

  /* Добавление операции */
  function openAdd(type = 'sale', product, day = today()) {
    const form = $('#add-form');
    form.reset();
    form.type.value = type;
    form.date.max = today();
    form.date.value = day;
    form.marketplace.innerHTML = store.marketplaces().map((m) => `<option value="${esc(m.code)}">${esc(m.name)}</option>`).join('');
    if (state.marketplace !== 'all') form.marketplace.value = state.marketplace;
    syncAddForm(product);
    $('#add').showModal();
  }

  function syncAddForm(product) {
    const form = $('#add-form');
    const isSale = form.type.value === 'sale';
    const selected = product || form.product.value;
    const names = store.products();
    form.product.innerHTML =
      names.map((name) => `<option value="${esc(name)}">${esc(name)}</option>`).join('') +
      `<option value="${NEW_PRODUCT}">Новый товар…</option>`;
    form.product.value = names.includes(selected) || selected === NEW_PRODUCT ? selected : names[0] || NEW_PRODUCT;
    const isNew = form.product.value === NEW_PRODUCT;
    for (const node of $$('[data-for="sale"]', form)) node.hidden = !isSale;
    $('[data-for="new-product"]', form).hidden = !isNew;
    form.newProduct.required = isNew;
    // Скрытые поля не должны мешать сохранению
    for (const field of $$('input, select', form)) if (field.name !== 'type') field.disabled = Boolean(field.closest('[hidden]'));
    $('#price-label').textContent = isSale ? 'Цена за единицу, ₽' : 'Цена закупки за единицу, ₽';
    $('#add-error').hidden = true;
  }

  function submitAdd(event) {
    event.preventDefault();
    const form = event.target;
    const rubles = (name) => Math.round((form[name].valueAsNumber || 0) * 100);
    const isSale = form.type.value === 'sale';
    const operation = {
      date: form.date.value,
      product: form.product.value === NEW_PRODUCT ? form.newProduct.value : form.product.value,
      qty: form.qty.valueAsNumber,
    };
    refresh(); // операция ляжет поверх свежих данных, если их успела изменить другая вкладка
    const before = store.totals(filter());
    const copy = store.export();
    try {
      if (isSale) {
        store.addSale({
          ...operation,
          marketplace: form.marketplace.value,
          unitPrice: rubles('price'),
          commission: rubles('commission'),
          logistics: rubles('logistics'),
          ads: rubles('ads'),
        });
      } else {
        store.addReceipt({ ...operation, unitCost: rubles('price') });
      }
    } catch (error) {
      $('#add-error').textContent = error.message;
      $('#add-error').hidden = false;
      return;
    }
    beforeChange = copy;
    state.tab = isSale ? 'sales' : 'receipts';
    $('#add').close();
    const range = filter();
    const visible =
      operation.date >= range.from && operation.date <= range.to &&
      (!isSale || state.marketplace === 'all' || state.marketplace === form.marketplace.value);
    const saved = isSale ? 'Продажа сохранена' : 'Поступление сохранено';
    changed(visible ? `${saved}.` : `${saved}, но в выбранный период или площадку не попадает.`, before, !visible);
  }

  function remove(kind, id) {
    if (refresh()) return askAgain();
    const before = store.totals(filter());
    beforeChange = store.export();
    if (kind === 'sale') store.removeSale(id);
    else store.removeReceipt(id);
    changed(kind === 'sale' ? 'Продажа удалена.' : 'Поступление удалено.', before);
    $('#toast [data-action="undo"]').focus();
    return undefined;
  }

  function askAgain() {
    render();
    toast('Данные изменились в другой вкладке. Проверьте цифры и повторите.');
  }

  /** Сохраняет, перерисовывает и говорит, что именно изменилось. */
  function changed(message, before, offerAll = false) {
    save();
    render();
    const after = store.totals(filter());
    const difference =
      before.profit !== after.profit
        ? ` Прибыль была ${money(before.profit)}, стала ${money(after.profit)}.`
        : before.stock_value !== after.stock_value
          ? ` Деньги в остатках были ${money(before.stock_value)}, стали ${money(after.stock_value)}.`
          : '';
    toast(`${message}${difference}
      ${offerAll ? '<button type="button" data-action="show-all">Показать всё</button>' : ''}
      <button type="button" data-action="undo">Отменить</button>`);
  }

  /** Сообщение с кнопкой остаётся, пока его не закроют или не сменит следующее. */
  function toast(html) {
    clearTimeout(toastTimer);
    const hasButton = html.includes('<button');
    $('#toast').innerHTML = html && `<p>${html}</p>${hasButton ? '<button type="button" class="close" data-action="hide-toast" aria-label="Закрыть сообщение">×</button>' : ''}`;
    if (html && !hasButton) toastTimer = setTimeout(() => toast(''), 6000);
  }

  /* События */
  function currentMonth() {
    const now = new Date();
    return [isoDate(now.getFullYear(), now.getMonth(), 1), isoDate(now.getFullYear(), now.getMonth() + 1, 0)];
  }

  const actions = {
    add: () => openAdd(),
    'add-receipt': (button) => openAdd('receipt', button.dataset.product, button.dataset.date),
    'hide-toast': () => toast(''),
    close: (button) => button.closest('dialog').close(),
    'remove-sale': (button) => remove('sale', Number(button.dataset.id)),
    'remove-receipt': (button) => remove('receipt', Number(button.dataset.id)),
    undo: () => {
      if (refresh() || !beforeChange) return askAgain();
      store = new Store(SQL, beforeChange);
      beforeChange = undefined;
      save();
      render();
      toast('Изменение отменено.');
      $('#operations [aria-pressed="true"]').focus({ preventScroll: true });
      return undefined;
    },
    'show-all': () => {
      Object.assign(state, { from: '', to: '', marketplace: 'all' });
      toast('');
      render();
    },
    download: () => {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([store.export()], { type: 'application/vnd.sqlite3' }));
      link.download = 'marketplace-analytics.sqlite';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    },
    reset: (button) => {
      clearTimeout(resetTimer);
      if (button.dataset.sure !== 'yes') {
        button.dataset.sure = 'yes';
        button.textContent = 'Точно вернуть? Добавленные операции удалятся';
        resetTimer = setTimeout(() => calmReset(button), 5000);
        return;
      }
      calmReset(button);
      store = new Store(SQL);
      beforeChange = undefined;
      knownData = null;
      try { localStorage.removeItem(STORAGE_KEY); } catch { /* хранилище недоступно, сбрасывать нечего */ }
      render();
      toast('Исходные данные возвращены.');
    },
  };

  function calmReset(button) {
    button.dataset.sure = '';
    button.textContent = 'Вернуть исходные данные';
  }

  function onClick(event) {
    if (event.target.id === 'details' && pressedOutside) return event.target.close();
    const button = event.target.closest('button');
    if (!button) return undefined;
    const { action, details, period, marketplace, group, sort, tab } = button.dataset;
    if (action) return actions[action](button);
    if (details) return openDetails(details, button.dataset);
    if (period) [state.from, state.to] = period === 'month' ? currentMonth() : ['', ''];
    else if (marketplace) state.marketplace = marketplace;
    else if (group) state.group = group;
    else if (tab) state.tab = tab;
    else if (sort) {
      state.direction = state.sort === sort ? -state.direction : sort === 'name' ? 1 : -1;
      state.sort = sort;
    } else return undefined;
    render();
    refocus(button);
    return undefined;
  }

  /** После перерисовки кнопка новая: возвращаем на неё фокус, чтобы клавиатура не теряла место. */
  function refocus(button) {
    const [name, value] = Object.entries(button.dataset)[0];
    $$(`[data-${name}]`).find((node) => node.dataset[name] === value)?.focus({ preventScroll: true });
  }

  /** Нажали мимо окна или внутри него: отступы окна браузер тоже считает самим окном. */
  function onPointerDown(event) {
    const box = event.target instanceof HTMLDialogElement && event.target.getBoundingClientRect();
    pressedOutside = Boolean(box) && (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom);
  }

  function onPeriodChange(event) {
    const { from, to } = event.currentTarget;
    // Пока год набирают с клавиатуры, браузер отдаёт даты вроде 0002-12-06: ждём полную
    if ([from.value, to.value].some((value) => value && value < '2000')) return;
    if (from.value && to.value && from.value > to.value) {
      $('#period-error').hidden = false;
      return;
    }
    [state.from, state.to] = [from.value, to.value];
    render();
  }

  async function start() {
    try {
      SQL = await initSqlJs();
      store = load();
    } catch (error) {
      console.error(error);
      $('#loading').textContent = 'Не удалось открыть базу. Нужен браузер не старше 2022 года: Chrome, Safari, Firefox или Edge.';
      return;
    }
    $('#loading').remove();
    $('#footer').hidden = false;
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('click', onClick);
    window.addEventListener('storage', refreshScreen);
    window.addEventListener('focus', refreshScreen);
    $('#filters').addEventListener('change', onPeriodChange);
    $('#filters').addEventListener('submit', (event) => event.preventDefault());
    $('#add-form').addEventListener('submit', submitAdd);
    $('#add-form').addEventListener('change', (event) => {
      if (event.target.name === 'type' || event.target.name === 'product') syncAddForm();
    });
    render();
  }

  start();
})();
