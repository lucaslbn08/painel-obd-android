/* Painel OBD – viagens, garagem (abastecimentos e manutenção), alertas, desempenho, HUD,
   relatório para o mecânico, personalização, ajustes, exportação e backup. */
(function () {
  const { $, fmt, fmtInt, money, moneyShort, esc, parseNum, today, dateBR, dur, store, settings, saveSettings, DEFAULTS,
    on, toast, dialog, form, show, onBack, android, beep } = U;
  const ts2date = t => { const d = new Date(t); return new Date(d - d.getTimezoneOffset() * 60000).toISOString(); };
  const dmy = t => dateBR(ts2date(t));
  const hm = t => ts2date(t).slice(11, 16);
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const csvCell = v => (v == null || v === '' ? '' : typeof v === 'number' ? String(Math.round(v * 1000) / 1000).replace('.', ',') : `"${String(v).replace(/"/g, '""')}"`);
  const csv = (head, rows) => [head.join(';')].concat(rows.map(r => r.map(csvCell).join(';'))).join('\n');
  const stamp = () => ts2date(Date.now()).slice(0, 16).replace(/[T:]/g, '-');

  /* ============================== HODÔMETRO ============================== */
  const Odo = {
    get data() { return store.json('odo', { base: null, added: 0 }); },
    value() { const o = Odo.data; const cur = Trips.current(); return o.base == null ? null : o.base + o.added + (cur ? cur.km : 0); },
    set(km) { store.put('odo', { base: km, added: 0, at: Date.now() }); syncNative(); },
    add(km) { const o = Odo.data; o.added += km; store.put('odo', o); syncNative(); }
  };

  /* ============================== VIAGENS ============================== */
  const Trips = (() => {
    let cur = null, lastTs = null, offSince = null, lastSave = 0;
    const list = () => store.json('trips', []);
    function finish() {
      if (!cur) return;
      const t = cur; cur = null; lastTs = null; offSince = null;
      store.put('tripCur', null);
      if (t.km >= 0.1 || t.moving + t.idle >= 120) {
        t.end = t.last || Date.now();
        const l = list(); l.unshift(t); store.put('trips', l.slice(0, 500));
        Odo.add(t.km);
      }
      if (U.pane === 'trips-pane') render();
      if (U.pane === 'garage-pane' && window.Garage) window.Garage.render();
    }
    // viagem que ficou aberta (app fechado no meio): finaliza agora
    const pending = store.json('tripCur', null);
    if (pending) { cur = pending; finish(); }

    on('data', (batch, ts) => {
      if (!(batch[0x0C] || batch[0x0D])) return;
      const rpm = App.num(0x0C), spd = App.num(0x0D) || 0;
      const running = (rpm || 0) > 300 || spd > 0;
      if (!cur) {
        if (!running) return;
        cur = { id: uid(), start: Date.now(), last: Date.now(), km: 0, fuel: 0, fuelKnown: false, moving: 0, idle: 0, maxSpd: 0, maxRpm: 0, maxEct: null, demo: App.S.demo };
        lastTs = ts;
      }
      const dt = lastTs ? Math.min(5, Math.max(0, (ts - lastTs) / 1000)) : 0; lastTs = ts;
      if (running) offSince = null;
      else { offSince = offSince || ts; if (ts - offSince > 90000) { finish(); return; } }
      cur.km += spd * dt / 3600;
      const lph = App.fuelRate();
      if (lph != null) { cur.fuel += lph * dt / 3600; cur.fuelKnown = true; }
      if (spd > 2) cur.moving += dt; else if (running) cur.idle += dt;
      cur.maxSpd = Math.max(cur.maxSpd, spd); cur.maxRpm = Math.max(cur.maxRpm, rpm || 0);
      const ect = App.num(0x05, 0x67); if (ect != null) cur.maxEct = Math.max(cur.maxEct == null ? -99 : cur.maxEct, ect);
      cur.last = Date.now();
      if (Date.now() - lastSave > 10000) { lastSave = Date.now(); store.put('tripCur', cur); }
      if (U.pane === 'trips-pane') { renderLive(); if (Date.now() - (render.t || 0) > 5000) { render.t = Date.now(); render(); } }
    });
    on('disconnected', () => finish());

    const avg = t => (t.fuelKnown && t.fuel > 0.02 && t.km > 0.2 ? t.km / t.fuel : null);
    const avgSpd = t => (t.moving + t.idle > 30 ? t.km / ((t.moving + t.idle) / 3600) : null);
    function tripStats(t) {
      return `<div class="stats">
        <div><b class="num">${fmt(t.km, 1)}</b><span>km</span></div>
        <div><b class="num">${dur(t.moving + t.idle)}</b><span>duração</span></div>
        <div><b class="num">${fmt(avg(t), 1)}</b><span>km/L</span></div>
        <div><b class="num">${t.fuelKnown ? fmt(t.fuel, 2) : '—'}</b><span>litros</span></div>
        <div><b class="num">${fmt(avgSpd(t), 0)}</b><span>km/h média</span></div>
        <div><b class="num">${fmt(t.maxSpd, 0)}</b><span>km/h máx.</span></div>
      </div>`;
    }
    function renderLive() {
      $('trip-live').innerHTML = cur
        ? `<div class="card-h"><b>Viagem em andamento</b><span class="pill live">● AO VIVO</span></div>${tripStats(cur)}<p class="hint" style="margin:6px 14px 12px">Começou às ${hm(cur.start)} · parado ${dur(cur.idle)} · rotação máx. ${fmtInt(cur.maxRpm)} rpm${cur.maxEct != null ? ` · motor até ${cur.maxEct} °C` : ''}</p>`
        : `<div class="empty">Nenhuma viagem em andamento.<br><small>Ela começa sozinha quando o app estiver conectado e o motor ligado.</small></div>`;
    }
    function render() {
      renderLive();
      const l = list();
      const now = new Date(), month = (cur ? [cur] : []).concat(l).filter(t => { const d = new Date(t.start); return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear(); });
      const km = month.reduce((s, t) => s + t.km, 0), fuelTrips = month.filter(t => t.fuelKnown);
      const fkm = fuelTrips.reduce((s, t) => s + t.km, 0), fl = fuelTrips.reduce((s, t) => s + t.fuel, 0);
      const price = window.Garage ? window.Garage.lastPrice() : null;
      $('trip-month').innerHTML = `<div class="stats">
        <div><b class="num">${fmt(km, 0)}</b><span>km no mês</span></div>
        <div><b class="num">${month.length}</b><span>viagens</span></div>
        <div><b class="num">${fl > 0.05 ? fmt(fkm / fl, 1) : '—'}</b><span>km/L médio</span></div>
        <div><b class="num">${fl > 0 ? fmt(fl, 1) : '—'}</b><span>litros (est.)</span></div>
        <div><b class="num">${price && fl > 0 ? moneyShort(fl * price) : '—'}</b><span>gasto estimado</span></div>
        <div><b class="num">${Odo.value() != null ? fmtInt(Odo.value()) : '—'}</b><span>hodômetro</span></div>
      </div>`;
      $('trip-list').innerHTML = l.length ? l.slice(0, 100).map(t => `
        <div class="row trip" data-id="${t.id}">
          <div class="n"><b>${dmy(t.start)} · ${hm(t.start)}–${hm(t.end || t.last)}${t.demo ? ' <span class="pill nsup">DEMO</span>' : ''}</b>
            <small>${dur(t.moving + t.idle)} · máx. ${fmt(t.maxSpd, 0)} km/h${t.fuelKnown ? ' · ' + fmt(t.fuel, 2) + ' L' : ''}</small></div>
          <div class="val"><b class="num">${fmt(t.km, 1)}</b><span class="u">km</span><small class="num">${avg(t) ? fmt(avg(t), 1) + ' km/L' : ''}</small></div>
        </div>`).join('') : '<div class="empty">As viagens aparecem aqui automaticamente.</div>';
    }
    $('trip-list').addEventListener('click', async e => {
      const r = e.target.closest('.trip'); if (!r) return;
      const l = list(), t = l.find(x => x.id === r.dataset.id); if (!t) return;
      const i = await dialog(`Viagem de ${dmy(t.start)}`,
        `Das ${hm(t.start)} às ${hm(t.end || t.last)}\nDistância: ${fmt(t.km, 2)} km\nDuração: ${dur(t.moving + t.idle)} (parado ${dur(t.idle)})\n` +
        `Combustível: ${t.fuelKnown ? fmt(t.fuel, 2) + ' L' : 'não calculado'}\nMédia: ${avg(t) ? fmt(avg(t), 1) + ' km/L' : '—'}\n` +
        `Velocidade média: ${fmt(avgSpd(t), 0)} km/h · máxima: ${fmt(t.maxSpd, 0)} km/h\nRotação máxima: ${fmtInt(t.maxRpm)} rpm\nTemperatura máxima do motor: ${t.maxEct != null ? t.maxEct + ' °C' : '—'}`,
        [['Excluir', 'danger'], ['Fechar', 'accent']]);
      if (i === 0 && (await dialog('Excluir viagem?', 'Os km dela continuam no hodômetro do app.', [['Cancelar', ''], ['Excluir', 'danger']])) === 1) {
        store.put('trips', l.filter(x => x.id !== t.id)); render();
      }
    });
    function toCsv() {
      return csv(['Data', 'Início', 'Fim', 'Distância (km)', 'Duração (min)', 'Tempo parado (min)', 'Combustível (L)', 'Média (km/L)',
        'Vel. média (km/h)', 'Vel. máxima (km/h)', 'Rotação máxima (rpm)', 'Temp. máxima motor (°C)'],
      list().map(t => [dmy(t.start), hm(t.start), hm(t.end || t.last), t.km, (t.moving + t.idle) / 60, t.idle / 60,
        t.fuelKnown ? t.fuel : '', avg(t), avgSpd(t), t.maxSpd, t.maxRpm, t.maxEct]));
    }
    $('btn-trips-csv').onclick = () => exportOne('viagens', toCsv());
    on('pane', id => { if (id === 'trips-pane') render(); });
    return { current: () => cur, render, list, toCsv, finish };
  })();
  window.Trips = Trips;

  /* ============================== GARAGEM ============================== */
  const PRESETS = [
    ['Troca de óleo do motor', 5000, 6], ['Filtro de óleo', 5000, 6], ['Filtro de ar do motor', 10000, 12],
    ['Filtro de combustível', 20000, 12], ['Filtro do ar-condicionado', 10000, 12], ['Velas de ignição', 30000, 0],
    ['Fluido de freio', 0, 24], ['Líquido de arrefecimento', 40000, 24], ['Alinhamento e balanceamento', 10000, 0],
    ['Pastilhas de freio (verificar)', 20000, 0], ['Correia dentada (confira o manual)', 50000, 48], ['Pneus (rodízio)', 10000, 0]
  ];
  const Garage = (() => {
    const fuels = () => store.json('fuelLogs', []).sort((a, b) => a.km - b.km || a.date.localeCompare(b.date));
    const items = () => store.json('maint', []);
    const lastPrice = () => { const f = fuels(); return f.length ? f[f.length - 1].price : null; };

    // consumo real: entre dois tanques cheios
    function fuelStats() {
      const f = fuels(), out = {};
      let prevFull = null, litersSince = 0, costSince = 0;
      for (const e of f) {
        litersSince += e.liters; costSince += e.total || 0;
        if (e.full) {
          if (prevFull && e.km > prevFull.km) out[e.id] = { kml: (e.km - prevFull.km) / litersSince, rkm: costSince / (e.km - prevFull.km), from: prevFull, to: e, liters: litersSince };
          prevFull = e; litersSince = 0; costSince = 0;
        }
      }
      return out;
    }
    function maintStatus(it) {
      const odo = Odo.value();
      let kmLeft = null, daysLeft = null, frac = 0;
      if (it.everyKm && it.lastKm != null && odo != null) { kmLeft = it.lastKm + it.everyKm - odo; frac = Math.max(frac, 1 - kmLeft / it.everyKm); }
      if (it.everyMonths && it.lastDate) {
        const due = new Date(it.lastDate); due.setMonth(due.getMonth() + it.everyMonths);
        daysLeft = Math.round((due - new Date()) / 86400000);
        frac = Math.max(frac, 1 - daysLeft / (it.everyMonths * 30.4));
      }
      const over = (kmLeft != null && kmLeft <= 0) || (daysLeft != null && daysLeft <= 0);
      const soon = !over && ((kmLeft != null && kmLeft <= Math.max(500, it.everyKm * 0.1)) || (daysLeft != null && daysLeft <= 30));
      return { kmLeft, daysLeft, frac: Math.min(1, Math.max(0, frac)), state: over ? 'over' : soon ? 'soon' : 'ok' };
    }
    const leftText = s => {
      const p = [];
      if (s.kmLeft != null) p.push(s.kmLeft <= 0 ? `venceu há ${fmtInt(-s.kmLeft)} km` : `faltam ${fmtInt(s.kmLeft)} km`);
      if (s.daysLeft != null) p.push(s.daysLeft <= 0 ? `venceu há ${-s.daysLeft} dias` : s.daysLeft > 60 ? `${Math.round(s.daysLeft / 30.4)} meses` : `${s.daysLeft} dias`);
      return p.join(' · ') || 'defina a última troca';
    };

    function render() {
      const odo = Odo.value();
      $('odo-val').textContent = odo != null ? fmtInt(odo) + ' km' : 'Não definido';
      $('odo-hint').textContent = odo != null ? 'O app soma sozinho os km de cada viagem.' : 'Digite o km do painel do carro uma vez; depois o app soma sozinho os km rodados.';
      // manutenção
      const its = items();
      $('maint-list').innerHTML = its.length ? its.map(it => {
        const s = maintStatus(it);
        return `<div class="maint ${s.state}" data-id="${it.id}">
          <div class="mh"><b>${esc(it.name)}</b><span class="pill ${s.state === 'over' ? 'bad' : s.state === 'soon' ? 'inc' : 'ok'}">${s.state === 'over' ? 'VENCIDA' : s.state === 'soon' ? 'EM BREVE' : 'EM DIA'}</span></div>
          <div class="bar"><i style="width:${Math.round(s.frac * 100)}%"></i></div>
          <div class="mf"><small>${leftText(s)}${it.lastKm != null || it.lastDate ? ` · última: ${it.lastKm != null ? fmtInt(it.lastKm) + ' km' : ''}${it.lastDate ? ' em ' + dateBR(it.lastDate) : ''}` : ''}</small>
          <button class="btn mini" data-done="${it.id}">Feito hoje</button></div></div>`;
      }).join('') : '<div class="empty">Nenhum item. Toque em “Adicionar” para registrar troca de óleo, filtros, etc.</div>';
      // abastecimentos
      const f = fuels(), st = fuelStats(), pairs = Object.values(st);
      const totL = pairs.reduce((s, p) => s + p.liters, 0), totKm = pairs.reduce((s, p) => s + (p.to.km - p.from.km), 0);
      const now = new Date(), monthCost = f.filter(e => { const d = new Date(e.date); return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear(); }).reduce((s, e) => s + (e.total || 0), 0);
      const costKm = pairs.length ? pairs.reduce((s, p) => s + p.rkm * (p.to.km - p.from.km), 0) / totKm : null;
      $('fuel-sum').innerHTML = `<div class="stats">
        <div><b class="num">${totL > 0 ? fmt(totKm / totL, 1) : '—'}</b><span>km/L real</span></div>
        <div><b class="num">${costKm != null ? money(costKm) : '—'}</b><span>por km</span></div>
        <div><b class="num">${moneyShort(monthCost)}</b><span>gasto no mês</span></div>
      </div>`;
      $('fuel-list').innerHTML = f.length ? f.slice().reverse().slice(0, 100).map(e => `
        <div class="row fuel" data-id="${e.id}"><div class="n"><b>${dateBR(e.date)} · ${fmtInt(e.km)} km</b>
          <small>${fmt(e.liters, 2)} L · ${money(e.price)}/L · ${esc(e.fuelName || (App.FUELS[e.fuel] || {}).label || e.fuel)}${e.full ? ' · cheio' : ' · parcial'}${e.station ? ' · ' + esc(e.station) : ''}</small></div>
          <div class="val"><b class="num">${money(e.total)}</b><small class="num">${st[e.id] ? fmt(st[e.id].kml, 1) + ' km/L' : ''}</small></div></div>`).join('')
        : '<div class="empty">Registre os abastecimentos para saber o consumo real e o custo por km.<br><small>Para calcular o consumo, encha o tanque e marque “Tanque cheio”.</small></div>';
      renderCalib(st);
      renderServices();
      renderDates();
      syncNative();
    }

    /* ---------- vencimentos por data (IPVA, licenciamento, seguro, revisão…) ---------- */
    const DATE_PRESETS = [['IPVA', true, 30], ['Licenciamento (CRLV)', true, 30], ['Seguro do carro', true, 30], ['Revisão programada', false, 15],
      ['Renovação da CNH', false, 60], ['Extintor (validade)', false, 30], ['Outro', false, 15]];
    const dates = () => store.json('dates', []).sort((a, b) => a.date.localeCompare(b.date));
    const daysTo = iso => Math.round((new Date(iso + 'T12:00:00') - new Date(today() + 'T12:00:00')) / 86400000);
    const whenTxt = d => (d === 0 ? 'vence hoje' : d === 1 ? 'vence amanhã' : d > 1 ? `vence em ${d} dias` : d === -1 ? 'venceu ontem' : `venceu há ${-d} dias`);
    function dateState(x) { const d = daysTo(x.date); return d < 0 ? 'over' : d <= (x.lead || 15) ? 'soon' : 'ok'; }
    function renderDates() {
      const l = dates();
      $('dates-list').innerHTML = l.length ? l.map(x => {
        const d = daysTo(x.date), st = dateState(x);
        return `<div class="maint ${st} date-it" data-id="${x.id}">
          <div class="mh"><b>${esc(x.name)}</b><span class="pill ${st === 'over' ? 'bad' : st === 'soon' ? 'inc' : 'ok'}">${st === 'over' ? 'VENCIDO' : st === 'soon' ? 'EM BREVE' : 'EM DIA'}</span></div>
          <div class="mf" style="margin-top:6px"><small>${whenTxt(d)} · ${dateBR(x.date)}${x.amount ? ' · ' + money(x.amount) : ''}${x.yearly ? ' · todo ano' : ''} · aviso ${x.lead || 15} dias antes</small>
          <button class="btn mini" data-paid="${x.id}">${x.yearly ? 'Pago' : 'Feito'}</button></div></div>`;
      }).join('') : '<div class="empty">Cadastre IPVA, licenciamento, seguro e revisão: o celular avisa antes de vencer, mesmo com o app fechado.</div>';
    }
    async function editDate(x) {
      const isNew = !x;
      if (isNew) {
        const p = await form('Novo vencimento', [{ key: 'preset', label: 'O que vence?', type: 'select', value: 0, options: DATE_PRESETS.map((p, i) => [i, p[0]]) }], { submit: 'Continuar' });
        if (!p) return;
        const pr = DATE_PRESETS[p.preset];
        x = { id: uid(), name: pr[0] === 'Outro' ? '' : pr[0], yearly: pr[1], lead: pr[2], date: '' };
      }
      const v = await form(isNew ? 'Novo vencimento' : 'Editar vencimento', [
        { key: 'name', label: 'Nome', type: 'text', value: x.name, required: true },
        { key: 'date', label: 'Data de vencimento', type: 'date', value: x.date, required: true },
        { key: 'amount', label: 'Valor (opcional)', type: 'number', value: x.amount, suffix: 'R$', hint: 'Ao marcar como pago, o valor pode ir para o relatório de gastos.' },
        { key: 'lead', label: 'Avisar com antecedência de', type: 'select', value: x.lead || 15, options: [[60, '60 dias'], [30, '30 dias'], [15, '15 dias'], [7, '7 dias'], [3, '3 dias']] },
        { key: 'yearly', label: 'Repete todo ano', type: 'toggle', value: !!x.yearly }
      ], { extra: isNew ? [] : [['Excluir', 'danger', 'del']] });
      if (!v) return;
      const l = store.json('dates', []).filter(y => y.id !== x.id);
      if (v._action !== 'del') l.push({ id: x.id, name: v.name, date: v.date, amount: v.amount || null, lead: +v.lead || 15, yearly: !!v.yearly });
      store.put('dates', l); render();
      if (isNew && v._action === 'ok') askNotif();
    }
    async function paidDate(id) {
      const l = store.json('dates', []), x = l.find(y => y.id === id); if (!x) return;
      const next = x.yearly ? (() => { const d = new Date(x.date + 'T12:00:00'); d.setFullYear(d.getFullYear() + 1); return d.toISOString().slice(0, 10); })() : '';
      const v = await form(`${x.name}: ${x.yearly ? 'pago' : 'feito'}`, [
        { key: 'total', label: 'Valor pago', type: 'number', value: x.amount, suffix: 'R$' },
        { key: 'reg', label: 'Lançar no relatório de gastos', type: 'toggle', value: true, hint: 'Entra em “Serviços e despesas” com a data de hoje.' },
        { key: 'next', label: x.yearly ? 'Próximo vencimento' : 'Próximo vencimento (deixe vazio para encerrar)', type: 'date', value: next }
      ], { submit: 'Confirmar' });
      if (!v) return;
      if (v.reg && v.total > 0) {
        const s = store.json('services', []);
        s.push({ id: uid(), date: today(), km: Odo.value() != null ? Math.round(Odo.value()) : null, desc: x.name, total: v.total, place: '', kind: 'despesa' });
        store.put('services', s);
      }
      const rest = l.filter(y => y.id !== id);
      if (v.next) rest.push({ ...x, date: v.next, amount: v.total || x.amount });
      store.put('dates', rest); render();
      toast(v.next ? `Próximo vencimento: ${dateBR(v.next)}` : 'Registrado');
    }
    $('btn-date-add').onclick = () => editDate();
    $('dates-list').addEventListener('click', e => {
      const p = e.target.closest('[data-paid]'); if (p) { paidDate(p.dataset.paid); return; }
      const r = e.target.closest('.date-it'); if (r) editDate(store.json('dates', []).find(y => y.id === r.dataset.id));
    });
    function dueDates() { return dates().map(x => [x, dateState(x), daysTo(x.date)]).filter(([, s]) => s !== 'ok'); }
    async function askNotif() {
      const B = U.BT;
      if (!B || typeof B.notifAllowed !== 'function' || B.notifAllowed()) return;
      if (store.get('notifAsked')) return;
      store.set('notifAsked', '1');
      if ((await dialog('Avisar no celular?', 'Para lembrar dos vencimentos mesmo com o app fechado, o Painel OBD precisa da permissão de notificações.', [['Agora não', ''], ['Permitir', 'accent']])) === 1) B.requestNotif();
    }

    /* ---------- serviços e despesas (histórico) ---------- */
    const services = () => store.json('services', []).sort((a, b) => b.date.localeCompare(a.date) || b.km - a.km);
    function renderServices() {
      const l = services(), year = String(new Date().getFullYear());
      const yearSum = l.filter(x => x.date.startsWith(year)).reduce((s, x) => s + (x.total || 0), 0);
      const fuelYear = fuels().filter(x => x.date.startsWith(year)).reduce((s, x) => s + (x.total || 0), 0);
      $('svc-sum').innerHTML = `<div class="stats">
        <div><b class="num">${moneyShort(yearSum)}</b><span>serviços em ${year}</span></div>
        <div><b class="num">${moneyShort(fuelYear)}</b><span>combustível em ${year}</span></div>
        <div><b class="num">${moneyShort(yearSum + fuelYear)}</b><span>total em ${year}</span></div></div>`;
      $('svc-list').innerHTML = l.length ? l.slice(0, 150).map(x => `
        <div class="row svc" data-id="${x.id}"><div class="n"><b>${esc(x.desc)}</b>
          <small>${dateBR(x.date)}${x.km != null ? ' · ' + fmtInt(x.km) + ' km' : ''}${x.place ? ' · ' + esc(x.place) : ''}${x.kind === 'despesa' ? ' · despesa' : ''}</small></div>
          <div class="val"><b class="num">${money(x.total)}</b></div></div>`).join('')
        : '<div class="empty">Registre aqui serviços e peças trocadas (amortecedor, pastilhas, óleo…) para ter o histórico do carro.</div>';
    }
    async function editService(x) {
      const isNew = !x; x = x || { id: uid(), date: today(), km: Odo.value() != null ? Math.round(Odo.value()) : null, kind: 'servico' };
      const v = await form(isNew ? 'Registrar serviço' : 'Editar serviço', [
        { key: 'desc', label: 'O que foi feito', type: 'text', value: x.desc, required: true, placeholder: 'Ex.: Troca de óleo, pastilhas de freio…' },
        { key: 'date', label: 'Data', type: 'date', value: x.date },
        { key: 'km', label: 'Hodômetro', type: 'number', value: x.km, suffix: 'km' },
        { key: 'total', label: 'Valor', type: 'number', value: x.total, suffix: 'R$' },
        { key: 'place', label: 'Onde (oficina)', type: 'text', value: x.place },
        { key: 'kind', label: 'Tipo', type: 'select', value: x.kind, options: [['servico', 'Serviço / peça'], ['despesa', 'Outra despesa (IPVA, seguro, lavagem…)']] }
      ], { extra: isNew ? [] : [['Excluir', 'danger', 'del']] });
      if (!v) return;
      const l = store.json('services', []).filter(y => y.id !== x.id);
      if (v._action !== 'del') {
        l.push({ ...x, desc: v.desc, date: v.date || today(), km: v.km, total: v.total || 0, place: v.place, kind: v.kind });
        if (v._action === 'ok' && isNew && v.kind === 'servico') syncMaint([{ desc: v.desc, date: v.date || today(), km: v.km }]);
      }
      store.put('services', l); render();
    }
    $('btn-svc-add').onclick = () => editService();
    $('svc-list').addEventListener('click', e => { const r = e.target.closest('.svc'); if (r) editService(store.json('services', []).find(x => x.id === r.dataset.id)); });
    function servicesCsv() {
      return csv(['Data', 'Hodômetro (km)', 'Descrição', 'Valor (R$)', 'Local', 'Tipo'],
        services().map(x => [dateBR(x.date), x.km, x.desc, x.total, x.place, x.kind === 'despesa' ? 'Despesa' : 'Serviço']));
    }
    $('btn-svc-csv').onclick = () => exportOne('servicos', servicesCsv());

    /** Atualiza (ou cria) os lembretes de manutenção a partir de serviços feitos. Retorna nomes alterados. */
    function syncMaint(list) {
      const its = items(), changed = [];
      for (const sv of list.slice().sort((a, b) => a.date.localeCompare(b.date))) {
        const m = Importer.matchMaint(sv.desc); if (!m) continue;
        let it = its.find(x => x.name === m[1]);
        if (!it) { it = { id: uid(), name: m[1], everyKm: m[2] || null, everyMonths: m[3] || null, lastKm: null, lastDate: null }; its.push(it); }
        if (!it.lastDate || sv.date >= it.lastDate) { it.lastDate = sv.date; if (sv.km != null) it.lastKm = sv.km; if (!changed.includes(it.name)) changed.push(it.name); }
      }
      store.put('maint', its);
      return changed;
    }

    /* ---------- importar do Drivvo ---------- */
    function importDrivvo(text) {
      const r = Importer.parseDrivvo(text);
      if (!r.fuel.length && !r.services.length) { dialog('Nada encontrado', 'Esse arquivo não parece ser uma exportação do Drivvo (CSV).'); return; }
      const fk = x => `${x.date}|${Math.round(x.km)}|${Math.round(x.liters * 100)}`, sk = x => `${x.date}|${Math.round(x.km || 0)}|${(x.desc || '').toLowerCase()}|${Math.round((x.total || 0) * 100)}`;
      const fl = store.json('fuelLogs', []), sl = store.json('services', []);
      const fSeen = new Set(fl.map(fk)), sSeen = new Set(sl.map(sk));
      let nf = 0, ns = 0;
      for (const e of r.fuel) if (!fSeen.has(fk(e))) { fSeen.add(fk(e)); fl.push({ id: uid(), ...e }); nf++; }
      for (const e of r.services) if (!sSeen.has(sk(e))) { sSeen.add(sk(e)); sl.push({ id: uid(), ...e }); ns++; }
      store.put('fuelLogs', fl); store.put('services', sl);
      const changed = syncMaint(r.services.filter(x => x.kind === 'servico'));
      const maxKm = Math.max(...r.fuel.map(x => x.km), ...r.services.map(x => x.km || 0));
      const odoBefore = Odo.value();
      if (odoBefore == null || maxKm > odoBefore) Odo.set(maxKm);
      render();
      const due = dueList();
      dialog('Importação concluída',
        `${nf} abastecimento(s) e ${ns} serviço(s) importados` + (r.fuel.length + r.services.length - nf - ns ? ` (${r.fuel.length + r.services.length - nf - ns} já existiam e foram ignorados)` : '') + '.\n\n' +
        (odoBefore == null || maxKm > odoBefore ? `Hodômetro ajustado para ${fmtInt(maxKm)} km (último registro). Se o carro já rodou mais, toque em “Ajustar”.\n\n` : '') +
        (changed.length ? `Lembretes atualizados pelo histórico: ${changed.join(', ')}.\n\n` : '') +
        (due.length ? 'Atenção: ' + due.map(([it, s]) => `${it.name} (${leftText(s)})`).join('; ') + '.' : ''));
    }
    $('btn-import').onclick = () => $('import-file').click();
    $('import-file').addEventListener('change', e => {
      const f = e.target.files[0]; if (!f) return;
      const rd = new FileReader(); rd.onload = () => { importDrivvo(rd.result); e.target.value = ''; }; rd.readAsText(f, 'utf-8');
    });

    // comparar consumo real (tanque cheio a tanque cheio) com o calculado pelo app nas viagens do mesmo período
    function renderCalib(st) {
      const pairs = Object.values(st); const box = $('calib-box');
      if (!pairs.length) { box.innerHTML = ''; return; }
      const p = pairs[pairs.length - 1];
      const t0 = new Date(p.from.date).getTime(), t1 = new Date(p.to.date).getTime() + 86400000;
      const tr = Trips.list().filter(t => t.fuelKnown && !t.demo && t.start >= t0 && t.start < t1);
      const km = tr.reduce((s, t) => s + t.km, 0), fl = tr.reduce((s, t) => s + t.fuel, 0);
      if (km < 30 || fl <= 0) { box.innerHTML = ''; return; }
      const appKml = km / fl, diff = Math.abs(appKml - p.kml) / p.kml;
      box.innerHTML = `<div class="banner ${diff > 0.08 ? 'warn' : 'ok'}" style="font-weight:600">No último tanque o consumo real foi <b>${fmt(p.kml, 1)} km/L</b> e o app calculou <b>${fmt(appKml, 1)} km/L</b>.
        ${diff > 0.08 ? '<br><button class="btn accent mini" id="btn-calib" style="margin-top:8px">Ajustar o cálculo do app</button>' : '<br>O cálculo do app está bem ajustado.'}</div>`;
      const b = $('btn-calib');
      if (b) b.onclick = () => {
        settings.consFactor = Math.round(settings.consFactor * appKml / p.kml * 1000) / 1000;
        saveSettings(); toast(`Consumo ajustado (fator ${fmt(settings.consFactor * 100, 0)}%)`); render();
      };
    }

    $('btn-odo').onclick = async () => {
      const v = await form('Hodômetro', [{ key: 'km', label: 'Km atual no painel do carro', type: 'number', value: Odo.value() != null ? Math.round(Odo.value()) : '', suffix: 'km', required: true }]);
      if (v && v.km >= 0) { Odo.set(v.km); toast('Hodômetro atualizado'); render(); }
    };

    // Abastecimento: preço por litro, litros e valor pago. Preencha dois e o app calcula o terceiro.
    async function editFuel(e, draft) {
      const isNew = !e || draft && draft.isNew;
      const all = store.json('fuelLogs', []);
      const lastOf = fuel => { const l = all.filter(x => x.fuel === fuel && x.price).sort((a, b) => a.date.localeCompare(b.date)); return l.length ? l[l.length - 1] : null; };
      e = e || { id: uid(), date: today(), km: Odo.value() != null ? Math.round(Odo.value()) : null, full: true, fuel: settings.fuel === 'flex' ? 'gasolina' : settings.fuel };
      if (isNew && !draft) { const last = lastOf(e.fuel); if (last) { e.price = last.price; e.station = last.station; } }
      const d = draft || e;
      const counts = {}; all.forEach(x => { if (x.station) counts[x.station] = (counts[x.station] || 0) + 1; });
      const stations = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
      const r3 = v => (v == null ? null : Math.round(v * 1000) / 1000);
      const v = await form(isNew ? 'Registrar abastecimento' : 'Editar abastecimento', [
        { key: 'date', label: 'Data', type: 'date', value: d.date },
        { key: 'km', label: 'Hodômetro (km do painel)', type: 'number', value: d.km, suffix: 'km', required: true },
        { key: 'fuel', label: 'Combustível', type: 'select', value: d.fuel, options: Object.entries(App.FUELS).filter(([k]) => k !== 'flex').map(([k, x]) => [k, x.label]) },
        { key: 'price', label: 'Preço do litro', type: 'number', value: r3(d.price), suffix: 'R$/L', hint: 'Já vem com o último preço que você pagou. Preencha 2 dos 3 campos (preço, litros, valor) e o terceiro é calculado sozinho.' },
        { key: 'total', label: 'Valor pago', type: 'number', value: d.total != null ? Math.round(d.total * 100) / 100 : null, suffix: 'R$' },
        { key: 'liters', label: 'Litros', type: 'number', value: r3(d.liters), suffix: 'L' },
        { key: 'station', label: 'Posto', type: 'text', value: d.station || '', list: stations, placeholder: 'Nome do posto (opcional)' },
        { key: 'full', label: 'Tanque cheio', type: 'toggle', value: d.full, hint: 'Marque quando encher o tanque: é assim que o app calcula o consumo real.' }
      ], {
        extra: isNew ? [] : [['Excluir', 'danger', 'del']],
        setup: els => {
          // ordem dos campos mexidos: o campo calculado é o que não foi mexido por último
          const order = d.price != null ? ['price'] : [];
          const val = k => parseNum(els[k].value);
          const put = (k, x, dec) => { els[k].value = x == null || !isFinite(x) ? '' : String(Math.round(x * 10 ** dec) / 10 ** dec).replace('.', ','); els[k].classList.add('calc'); };
          for (const k of ['price', 'total', 'liters']) els[k].addEventListener('input', () => {
            els[k].classList.remove('calc');
            const i = order.indexOf(k); if (i >= 0) order.splice(i, 1); order.push(k);
            const given = order.slice(-2), target = ['price', 'total', 'liters'].find(x => !given.includes(x));
            if (given.length < 2 || given.some(x => !(val(x) > 0))) return;
            if (target === 'total') put('total', val('price') * val('liters'), 2);
            if (target === 'liters') put('liters', val('total') / val('price'), 3);
            if (target === 'price') put('price', val('total') / val('liters'), 3);
          });
        }
      });
      if (!v) return;
      let l = all.filter(x => x.id !== e.id);
      if (v._action === 'del') { store.put('fuelLogs', l); render(); return; }
      let { price, total, liters } = v;
      if (!(price > 0) && total > 0 && liters > 0) price = total / liters;
      if (!(total > 0) && price > 0 && liters > 0) total = price * liters;
      if (!(liters > 0) && price > 0 && total > 0) liters = total / price;
      if (!(price > 0 && total > 0 && liters > 0)) {
        toast('Preencha 2 destes 3: preço do litro, valor pago ou litros', 4000);
        return editFuel(isNew ? null : e, { ...v, isNew, id: e.id });
      }
      const fuelName = isNew || v.fuel !== e.fuel ? null : e.fuelName;
      l.push({ ...e, id: e.id, date: v.date || today(), km: v.km, liters, total, price, fuel: v.fuel, fuelName, station: (v.station || '').trim(), full: v.full });
      if (Odo.value() == null || v.km > Odo.value()) Odo.set(v.km);
      store.put('fuelLogs', l); render();
      toast(isNew ? `Abastecimento salvo: ${fmt(liters, 2)} L a ${money(price)}/L` : 'Abastecimento atualizado');
    }
    $('btn-fuel-add').onclick = () => editFuel();
    $('fuel-list').addEventListener('click', e => { const r = e.target.closest('.fuel'); if (r) editFuel(store.json('fuelLogs', []).find(x => x.id === r.dataset.id)); });

    async function editItem(it) {
      const isNew = !it;
      if (isNew) {
        const p = await form('Adicionar manutenção', [{ key: 'preset', label: 'O que vai acompanhar?', type: 'select', value: 0, options: PRESETS.map((p, i) => [i, p[0]]).concat([['x', 'Outro (digitar)']]) }], { submit: 'Continuar' });
        if (!p) return;
        const pr = PRESETS[p.preset] || ['', 0, 0];
        it = { id: uid(), name: pr[0], everyKm: pr[1] || null, everyMonths: pr[2] || null, lastKm: Odo.value() != null ? Math.round(Odo.value()) : null, lastDate: today() };
      }
      const v = await form(isNew ? 'Nova manutenção' : 'Editar manutenção', [
        { key: 'name', label: 'Item', type: 'text', value: it.name, required: true },
        { key: 'everyKm', label: 'Repetir a cada', type: 'number', value: it.everyKm, suffix: 'km', hint: 'Deixe vazio se for só por tempo.' },
        { key: 'everyMonths', label: 'ou a cada', type: 'number', value: it.everyMonths, suffix: 'meses', hint: 'Deixe vazio se for só por km. Vale o que vencer primeiro.' },
        { key: 'lastKm', label: 'Última vez feita com', type: 'number', value: it.lastKm, suffix: 'km' },
        { key: 'lastDate', label: 'Data da última vez', type: 'date', value: it.lastDate }
      ], { extra: isNew ? [] : [['Excluir', 'danger', 'del']] });
      if (!v) return;
      let l = items().filter(x => x.id !== it.id);
      if (v._action !== 'del') l.push({ id: it.id, name: v.name, everyKm: v.everyKm || null, everyMonths: v.everyMonths || null, lastKm: v.lastKm, lastDate: v.lastDate || null });
      store.put('maint', l); render();
    }
    $('btn-maint-add').onclick = () => editItem();
    $('maint-list').addEventListener('click', async e => {
      const d = e.target.closest('[data-done]');
      if (d) {
        const l = items(), it = l.find(x => x.id === d.dataset.done);
        const odo = Odo.value();
        if ((await dialog(`${it.name}: feito hoje?`, `Registra como feito hoje${odo != null ? ` com ${fmtInt(odo)} km` : ''}. A próxima será calculada a partir daí.`, [['Cancelar', ''], ['Confirmar', 'accent']])) === 1) {
          it.lastDate = today(); if (odo != null) it.lastKm = Math.round(odo);
          store.put('maint', l); render(); toast('Registrado');
        }
        return;
      }
      const r = e.target.closest('.maint'); if (r) editItem(items().find(x => x.id === r.dataset.id));
    });

    function dueList() { return items().map(it => [it, maintStatus(it)]).filter(([, s]) => s.state !== 'ok'); }
    function itemsAll() { return items(); }
    function fuelCsv() {
      const st = fuelStats();
      return csv(['Data', 'Hodômetro (km)', 'Litros', 'Valor pago (R$)', 'Preço por litro (R$)', 'Combustível', 'Tanque cheio', 'Consumo real (km/L)', 'Custo por km (R$)'],
        fuels().map(e => [dateBR(e.date), e.km, e.liters, e.total, e.price, (App.FUELS[e.fuel] || {}).label || e.fuel, e.full ? 'Sim' : 'Não', st[e.id] ? st[e.id].kml : '', st[e.id] ? st[e.id].rkm : '']));
    }
    function maintCsv() {
      return csv(['Item', 'A cada (km)', 'A cada (meses)', 'Última vez (km)', 'Última vez (data)', 'Situação', 'Faltam (km)', 'Faltam (dias)'],
        items().map(it => { const s = maintStatus(it); return [it.name, it.everyKm, it.everyMonths, it.lastKm, dateBR(it.lastDate), { ok: 'Em dia', soon: 'Em breve', over: 'Vencida' }[s.state], s.kmLeft, s.daysLeft]; }));
    }
    $('btn-fuel-csv').onclick = () => exportOne('abastecimentos', fuelCsv());
    $('btn-maint-csv').onclick = () => exportOne('manutencoes', maintCsv());
    on('pane', id => { if (id === 'garage-pane') render(); });
    return { render, lastPrice, dueList, dueDates, dates, daysTo, whenTxt, fuelCsv, maintCsv, servicesCsv, maintStatus, leftText, importDrivvo, fuels, services, fuelStats, itemsAll, askNotif };
  })();
  window.Garage = Garage;



  /* ============================== NOTIFICAÇÕES E WIDGET (Android) ============================== */
  const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  var syncT = null; // var: pode ser chamado antes desta linha (hodômetro na inicialização)
  function syncNative() { clearTimeout(syncT); syncT = setTimeout(doSync, 400); }
  function buildNative() {
    const G = window.Garage; if (!G) return null;
    const items = [];
    for (const x of G.dates()) items.push({ id: 'd-' + x.id, title: x.name, text: x.amount ? money(x.amount) : '', date: x.date, lead: [x.lead || 15, 7, 1] });
    const maint = G.itemsAll().map(it => [it, G.maintStatus(it)]).filter(([, s]) => s.state !== 'ok');
    for (const [it, s] of maint) items.push({ id: 'm-' + it.id, title: 'Manutenção: ' + it.name, text: G.leftText(s), state: s.state });
    // widget
    const now = new Date(), ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const monthCost = G.fuels().filter(e => e.date.startsWith(ym)).reduce((s, e) => s + (e.total || 0), 0) + G.services().filter(e => e.date.startsWith(ym)).reduce((s, e) => s + (e.total || 0), 0);
    const pairs = Object.values(G.fuelStats()), lastPair = pairs.sort((a, b) => a.to.km - b.to.km)[pairs.length - 1];
    const price = G.lastPrice();
    const next = [];
    const over = [...G.dates().map(x => ({ title: x.name, date: x.date, k: G.daysTo(x.date) })), ...maint.map(([it, s]) => ({ title: it.name, text: G.leftText(s), k: s.state === 'over' ? -1 : 20 }))]
      .sort((a, b) => a.k - b.k);
    for (const n of over.slice(0, 2)) next.push(n.date ? { title: n.title, date: n.date } : { title: n.title, text: n.text });
    const odo = Odo.value();
    return {
      reminders: { items },
      widget: { odo: odo != null ? fmtInt(odo) + ' km' : 'defina na Garagem', monthLabel: 'Gasto em ' + MESES[now.getMonth()], month: moneyShort(monthCost),
        kml: [lastPair ? `Consumo real ${fmt(lastPair.kml, 1)} km/L` : '', price ? `litro ${money(price)}` : ''].filter(Boolean).join(' · '), next }
    };
  }
  function doSync() {
    const B = U.BT, d = buildNative(); if (!d) return;
    window.__native = d; // para os testes
    try { if (B && B.setReminders) B.setReminders(JSON.stringify(d.reminders)); if (B && B.updateWidget) B.updateWidget(JSON.stringify(d.widget)); } catch (_) {}
  }
  setTimeout(syncNative, 1500);
  setInterval(syncNative, 300000);

  /* ============================== RELATÓRIO DE GASTOS ============================== */
  const Gastos = (() => {
    const PER = [['mes', 'Este mês'], ['3m', '3 meses'], ['6m', '6 meses'], ['12m', '12 meses'], ['ano', 'Este ano'], ['tudo', 'Tudo']];
    const MES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
    let period = store.get('gastosPer') || '12m';
    const ym = d => d.slice(0, 7);
    const mLabel = k => `${MES[+k.slice(5, 7) - 1]}/${k.slice(2, 4)}`;
    const nextM = k => { let y = +k.slice(0, 4), m = +k.slice(5, 7) + 1; if (m > 12) { m = 1; y++; } return `${y}-${String(m).padStart(2, '0')}`; };
    function fromMonth(allFirst) {
      const n = new Date(), y = n.getFullYear(), m = n.getMonth();
      const back = { mes: 0, '3m': 2, '6m': 5, '12m': 11 }[period];
      if (back != null) { const d = new Date(y, m - back, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; }
      if (period === 'ano') return `${y}-01`;
      return allFirst || `${y}-${String(m + 1).padStart(2, '0')}`;
    }
    function compute() {
      const fuels = Garage.fuels(), svcs = Garage.services(), pairs = Garage.fuelStats();
      const first = [...fuels, ...svcs].map(x => ym(x.date)).sort()[0];
      const from = fromMonth(first), now = new Date(), to = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
      const months = []; for (let k = from; k <= to; k = nextM(k)) months.push(k);
      const M = Object.fromEntries(months.map(k => [k, { k, fuel: 0, liters: 0, n: 0, svc: 0, kmPair: 0, lPair: 0 }]));
      // hodômetro no fim de cada mês (pelo último registro com km até ali)
      const odoPts = [...fuels, ...svcs.filter(s => s.km)].map(x => [x.date, x.km]).sort((a, b) => a[0].localeCompare(b[0]));
      const odoAt = k => { let v = null; for (const [d, km] of odoPts) { if (ym(d) <= k) v = v == null ? km : Math.max(v, km); else break; } return v; };
      const prevK = k => { let y = +k.slice(0, 4), m = +k.slice(5, 7) - 1; if (m < 1) { m = 12; y--; } return `${y}-${String(m).padStart(2, '0')}`; };
      const inR = d => ym(d) >= from && ym(d) <= to;
      const st = {}, prices = [];
      for (const e of fuels) {
        if (!inR(e.date)) continue;
        const m = M[ym(e.date)]; m.fuel += e.total || 0; m.liters += e.liters || 0; m.n++;
        const name = (e.station || '').trim() || '(posto não informado)';
        const s = (st[name] = st[name] || { name, n: 0, liters: 0, total: 0 }); s.n++; s.liters += e.liters || 0; s.total += e.total || 0;
        if (e.price) prices.push([e.date, e.price, name]);
      }
      for (const x of svcs) if (inR(x.date)) M[ym(x.date)].svc += x.total || 0;
      for (const id in pairs) { const p = pairs[id]; if (inR(p.to.date)) { const m = M[ym(p.to.date)]; m.kmPair += p.to.km - p.from.km; m.lPair += p.liters; } }
      for (const k of months) { const a = odoAt(k), b = odoAt(prevK(k)); M[k].km = a != null && b != null && a > b ? a - b : null; }
      const list = months.map(k => M[k]);
      const T = list.reduce((t, m) => ({ fuel: t.fuel + m.fuel, liters: t.liters + m.liters, n: t.n + m.n, svc: t.svc + m.svc, km: t.km + (m.km || 0), kmPair: t.kmPair + m.kmPair, lPair: t.lPair + m.lPair }), { fuel: 0, liters: 0, n: 0, svc: 0, km: 0, kmPair: 0, lPair: 0 });
      const stations = Object.values(st).sort((a, b) => b.total - a.total);
      const elig = stations.filter(s => s.n >= 2 && s.liters > 0);
      const cheapest = elig.length > 1 ? elig.reduce((a, b) => (a.total / a.liters <= b.total / b.liters ? a : b)) : null;
      prices.sort((a, b) => a[0].localeCompare(b[0]));
      return { from, to, list, T, stations, cheapest, prices };
    }

    function render() {
      $('gastos-per').innerHTML = PER.map(([k, l]) => `<button data-p="${k}" class="${k === period ? 'on' : ''}">${l}</button>`).join('');
      const R = compute(), T = R.T, total = T.fuel + T.svc;
      const nMonths = R.list.length || 1;
      const lo = R.prices.length ? R.prices.reduce((a, b) => (b[1] < a[1] ? b : a)) : null, hi = R.prices.length ? R.prices.reduce((a, b) => (b[1] > a[1] ? b : a)) : null;
      $('gastos-sum').innerHTML = `<div class="stats">
        <div><b class="num">${moneyShort(total)}</b><span>gasto total</span></div>
        <div><b class="num">${moneyShort(T.fuel)}</b><span>combustível</span></div>
        <div><b class="num">${moneyShort(T.svc)}</b><span>serviços e despesas</span></div>
        <div><b class="num">${moneyShort(total / nMonths)}</b><span>média por mês</span></div>
        <div><b class="num">${T.km ? money(total / T.km) : '—'}</b><span>custo por km</span></div>
        <div><b class="num">${T.km ? fmtInt(T.km) : '—'}</b><span>km rodados</span></div>
        <div><b class="num">${fmt(T.liters, 0)}</b><span>litros (${T.n} abast.)</span></div>
        <div><b class="num">${T.liters ? money(T.fuel / T.liters) : '—'}</b><span>preço médio/L</span></div>
        <div><b class="num">${T.lPair ? fmt(T.kmPair / T.lPair, 1) : '—'}</b><span>km/L real</span></div>
      </div>${lo ? `<p class="hint" style="margin:8px 14px 12px">Litro mais barato: <b>${money(lo[1])}</b> em ${dateBR(lo[0])} (${esc(lo[2])}) · mais caro: <b>${money(hi[1])}</b> em ${dateBR(hi[0])} (${esc(hi[2])})</p>` : ''}`;
      requestAnimationFrame(() => {
        barChart($('gastos-bars'), R.list.map(m => mLabel(m.k)), [R.list.map(m => m.fuel), R.list.map(m => m.svc)], ['#1fd4ff', '#ffb23e']);
        lineChart($('gastos-price'), R.prices.map(p => [new Date(p[0]).getTime(), p[1]]));
      });
      $('gastos-months').innerHTML = R.list.slice().reverse().map(m => `
        <div class="row"><div class="n"><b>${mLabel(m.k)}</b><small>${m.n ? `${fmt(m.liters, 1)} L · ${money(m.fuel / m.liters)}/L` : 'sem abastecimento'}${m.km ? ` · ${fmtInt(m.km)} km` : ''}${m.lPair ? ` · ${fmt(m.kmPair / m.lPair, 1)} km/L` : ''}</small></div>
        <div class="val"><b class="num">${money(m.fuel + m.svc)}</b><small class="num">${m.svc ? `comb. ${moneyShort(m.fuel)} · serv. ${moneyShort(m.svc)}` : ''}</small></div></div>`).join('') || '<div class="empty">Sem dados no período</div>';
      $('gastos-stations').innerHTML = R.stations.length ? R.stations.map(s => `
        <div class="row"><div class="n"><b>${esc(s.name)}${R.cheapest === s ? ' <span class="pill ok">MAIS BARATO</span>' : ''}</b><small>${s.n} abastecimento(s) · ${fmt(s.liters, 1)} L</small></div>
        <div class="val"><b class="num">${money(s.liters ? s.total / s.liters : null)}</b><span class="u">/L</span><small class="num">${money(s.total)} no total</small></div></div>`).join('') : '<div class="empty">Sem abastecimentos no período</div>';
      Gastos.last = R;
    }

    function toCsv() {
      const R = Gastos.last || compute();
      const rows = R.list.map(m => [mLabel(m.k), m.fuel, m.liters, m.liters ? m.fuel / m.liters : '', m.svc, m.fuel + m.svc, m.km, m.lPair ? m.kmPair / m.lPair : '', m.km ? (m.fuel + m.svc) / m.km : '']);
      const T = R.T;
      rows.push(['TOTAL', T.fuel, T.liters, T.liters ? T.fuel / T.liters : '', T.svc, T.fuel + T.svc, T.km || '', T.lPair ? T.kmPair / T.lPair : '', T.km ? (T.fuel + T.svc) / T.km : '']);
      let out = csv(['Mês', 'Combustível (R$)', 'Litros', 'Preço médio (R$/L)', 'Serviços e despesas (R$)', 'Total (R$)', 'Km rodados', 'Consumo real (km/L)', 'Custo por km (R$)'], rows);
      out += '\n\n' + csv(['Posto', 'Abastecimentos', 'Litros', 'Gasto (R$)', 'Preço médio (R$/L)'], R.stations.map(s => [s.name, s.n, s.liters, s.total, s.liters ? s.total / s.liters : '']));
      return out;
    }

    $('gastos-per').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; period = b.dataset.p; store.set('gastosPer', period); render(); });
    $('btn-gastos-csv').onclick = () => exportOne('relatorio_gastos', toCsv());
    on('pane', id => { if (id === 'gastos-pane') render(); });
    return { render, toCsv, compute };
  })();

  /* ---------- gráficos simples (canvas) ---------- */
  function prepCanvas(cv) {
    const d = Math.min(window.devicePixelRatio || 1, 3), w = cv.clientWidth, h = cv.clientHeight;
    cv.width = w * d; cv.height = h * d; const g = cv.getContext('2d'); g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, w, h); g.font = '10px Roboto, sans-serif'; return [g, w, h];
  }
  function barChart(cv, labels, series, colors) {
    const [g, w, h] = prepCanvas(cv);
    const tot = labels.map((_, i) => series.reduce((s, a) => s + (a[i] || 0), 0)), max = Math.max(1, ...tot);
    const L = 44, B = 22, T = 10, gw = w - L - 8, gh = h - B - T, bw = gw / labels.length;
    const step = Math.pow(10, Math.floor(Math.log10(max))) * (max / Math.pow(10, Math.floor(Math.log10(max))) > 5 ? 2 : 1);
    g.textAlign = 'right'; g.textBaseline = 'middle';
    for (let v = 0; v <= max * 1.001; v += step) {
      const y = T + gh - v / max * gh; g.strokeStyle = '#1f2b38'; g.beginPath(); g.moveTo(L, y); g.lineTo(w - 8, y); g.stroke();
      g.fillStyle = '#7f8d9b'; g.fillText(v >= 1000 ? (v / 1000).toLocaleString('pt-BR') + ' mil' : String(v), L - 6, y);
    }
    labels.forEach((lab, i) => {
      let y = T + gh;
      series.forEach((a, si) => { const v = a[i] || 0, bh = v / max * gh; g.fillStyle = colors[si]; g.fillRect(L + i * bw + bw * 0.18, y - bh, bw * 0.64, bh); y -= bh; });
      const every = Math.max(1, Math.ceil(labels.length / Math.max(1, Math.floor(gw / 38))));
      if ((labels.length - 1 - i) % every === 0) { g.fillStyle = '#7f8d9b'; g.textAlign = 'center'; g.fillText(lab, L + i * bw + bw / 2, h - 9); }
    });
  }
  function lineChart(cv, pts) {
    const [g, w, h] = prepCanvas(cv);
    if (pts.length < 2) { g.fillStyle = '#7f8d9b'; g.textAlign = 'center'; g.font = '12px Roboto, sans-serif'; g.fillText('Registre abastecimentos para ver o preço ao longo do tempo', w / 2, h / 2); return; }
    let lo = Math.min(...pts.map(p => p[1])), hi = Math.max(...pts.map(p => p[1])); if (hi - lo < 0.05) { lo -= 0.1; hi += 0.1; }
    const pad = (hi - lo) * 0.15; lo -= pad; hi += pad;
    const t0 = pts[0][0], t1 = pts[pts.length - 1][0] || t0 + 1, L = 44, B = 22, T = 10, gw = w - L - 10, gh = h - B - T;
    const X = t => L + (t - t0) / Math.max(1, t1 - t0) * gw, Y = v => T + (1 - (v - lo) / (hi - lo)) * gh;
    g.textAlign = 'right'; g.textBaseline = 'middle';
    for (let i = 0; i <= 3; i++) { const v = lo + (hi - lo) * i / 3, y = Y(v); g.strokeStyle = '#1f2b38'; g.beginPath(); g.moveTo(L, y); g.lineTo(w - 10, y); g.stroke(); g.fillStyle = '#7f8d9b'; g.fillText(v.toFixed(2).replace('.', ','), L - 6, y); }
    g.textAlign = 'center';
    [t0, (t0 + t1) / 2, t1].forEach(t => { const d = new Date(t); g.fillText(`${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getFullYear()).slice(2)}`, Math.min(w - 30, Math.max(L + 20, X(t))), h - 9); });
    g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(X(p[0]), Y(p[1])) : g.moveTo(X(p[0]), Y(p[1]))));
    g.strokeStyle = '#1fd4ff'; g.lineWidth = 2; g.lineJoin = 'round'; g.stroke();
    pts.forEach(p => { g.beginPath(); g.arc(X(p[0]), Y(p[1]), 2.6, 0, Math.PI * 2); g.fillStyle = '#1fd4ff'; g.fill(); });
  }

  /* ============================== ALERTAS ============================== */
  const Alerts = (() => {
    const last = {};
    let batBadSince = null, milBase = null, countBase = null;
    function alert(key, msg, level = 'warn', speech) {
      const a = settings.alerts;
      if (Date.now() - (last[key] || 0) < 90000) return;
      last[key] = Date.now();
      const bar = $('alert-bar');
      bar.textContent = msg; bar.className = 'show ' + level;
      clearTimeout(alert.t); alert.t = setTimeout(() => (bar.className = ''), 7000);
      if (a.vib) android.vibrate(level === 'danger' ? [0, 450, 150, 450, 150, 450] : [0, 300, 150, 300]);
      if (a.sound) beep(level);
      if (a.voice) setTimeout(() => android.speak(speech || msg), a.sound ? 700 : 0);
    }
    $('alert-bar').onclick = () => ($('alert-bar').className = '');
    on('connected', () => {
      milBase = null; countBase = null; batBadSince = null;
      if (settings.alerts.maint) setTimeout(checkMaint, 4000);
    });
    on('data', (batch, ts) => {
      const a = settings.alerts;
      const ect = App.num(0x05, 0x67);
      if (ect != null && a.temp && ect >= a.temp) alert('temp', `Temperatura do motor alta: ${ect} °C`, 'danger', `Atenção: temperatura do motor alta, ${ect} graus`);
      const [v] = App.battery();
      if (a.battery && v != null) {
        const st = App.batteryState(v);
        if (st === 'danger') {
          batBadSince = batBadSince || ts;
          if (ts - batBadSince > 15000) {
            const running = App.engineRunning();
            alert('bat', running ? `Alternador/bateria: ${fmt(v, 1)} V com o motor ligado` : `Bateria fraca: ${fmt(v, 1)} V`, 'danger',
              running ? `Atenção: tensão de ${fmt(v, 1)} volts com o motor ligado. Verifique o alternador.` : `Atenção: bateria fraca, ${fmt(v, 1)} volts`);
          }
        } else batBadSince = null;
      }
      const rpm = App.num(0x0C), spd = App.num(0x0D);
      if (a.rpm > 0 && rpm != null && rpm >= a.rpm) alert('rpm', `Rotação alta: ${fmtInt(rpm)} rpm`, 'warn', 'Rotação alta');
      if (a.speed > 0 && spd != null && spd >= a.speed) alert('spd', `Velocidade acima de ${a.speed} km/h`, 'warn', `Velocidade acima de ${a.speed}`);
      if (batch[0x01] && a.dtc) {
        const raw = App.S.raw[0x01]; const b0 = raw ? parseInt(raw.split(' ')[0], 16) : 0;
        const mil = !!(b0 & 0x80), count = b0 & 0x7F;
        if (milBase === null) { milBase = mil; countBase = count; }
        else if ((mil && !milBase) || count > countBase) {
          milBase = mil; countBase = count;
          alert('dtc', 'Nova falha detectada no motor', 'danger', 'Atenção: nova falha detectada no motor');
          if (App.S.engine) App.S.engine.submit('dtcquiet');
        } else { milBase = mil; countBase = count; }
      }
    });
    function checkMaint() {
      const dd = Garage.dueDates();
      const due = Garage.dueList(); if (!due.length && !dd.length) return;
      if (dd.length) {
        const day0 = today(); if (store.get('maintAlertDay') === day0) return;
        const [x, , d] = dd[0];
        if (!due.length) {
          store.set('maintAlertDay', day0);
          alert('maint', `${x.name}: ${Garage.whenTxt(d)}${dd.length > 1 ? ` (+${dd.length - 1})` : ''}`, d < 0 ? 'danger' : 'warn', `Lembrete: ${x.name}, ${Garage.whenTxt(d)}`);
          return;
        }
      }
      const day = today(); if (store.get('maintAlertDay') === day) return;
      store.set('maintAlertDay', day);
      const [it, s] = due.sort((x, y) => (x[1].state === 'over' ? -1 : 1))[0];
      alert('maint', `Manutenção: ${it.name} – ${Garage.leftText(s)}${due.length > 1 ? ` (+${due.length - 1})` : ''}`, 'warn',
        `Lembrete de manutenção: ${it.name}, ${Garage.leftText(s).replace('km', 'quilômetros')}`);
    }
    return { alert, test: () => { last.test = 0; alert('test', 'Teste de alerta: tudo funcionando', 'warn', 'Teste de alerta do Painel OBD'); } };
  })();

  /* ============================== DESEMPENHO ============================== */
  const Perf = (() => {
    const TESTS = { '0-60': [0, 60], '0-100': [0, 100], '60-100': [60, 100], '80-120': [80, 120] };
    let type = '0-100', state = 'idle', prev = null, t0 = null, lastZero = null, raf = null, rates = [];
    const results = () => store.json('perf', []);
    function setFocus(onf) { if (App.S.engine) App.S.engine.focus = onf ? [0x0D] : null; }
    function msg(t, cls = '') { $('perf-msg').textContent = t; $('perf-msg').className = 'perf-msg ' + cls; }
    function arm() {
      if (!App.S.connected) { toast('Conecte ao carro primeiro'); return; }
      state = 'armed'; prev = null; t0 = null; rates = []; setFocus(true);
      $('perf-go').textContent = 'Cancelar'; $('perf-time').textContent = '0,00';
      const [a] = TESTS[type];
      msg(a === 0 ? 'Pare o carro. O tempo começa quando ele andar.' : `Fique abaixo de ${a} km/h e acelere fundo. O tempo começa ao passar de ${a}.`);
    }
    function cancel(text) {
      state = 'idle'; setFocus(false); cancelAnimationFrame(raf);
      $('perf-go').textContent = 'Preparar'; if (text) msg(text);
    }
    function tick() { if (state === 'run') { $('perf-time').textContent = fmt((performance.now() - t0.perf) / 1000, 2); raf = requestAnimationFrame(tick); } }
    on('data', (batch, ts) => {
      if (!(0x0D in batch)) return;
      const v = batch[0x0D][1];
      if (U.pane === 'perf-pane') $('perf-speed').textContent = v;
      if (state === 'idle' || state === 'done') return;
      if (prev) rates.push(ts - prev.ts);
      const [a, b] = TESTS[type];
      if (state === 'armed') {
        if (a === 0) {
          if (v === 0) { lastZero = ts; msg('Pronto! Pode acelerar.', 'ok'); }
          else if (prev && prev.v === 0 && lastZero) {          // saiu do zero entre as duas leituras
            const start = (lastZero + ts) / 2;
            t0 = { ts: start, perf: performance.now() - (ts - start) }; state = 'run'; msg('Medindo…', 'run'); tick();
          } else msg('Pare o carro para começar.');
        } else {
          if (v < a - 3) msg('Pronto! Acelere fundo.', 'ok');
          else if (prev && prev.v < a && v >= a) {
            const start = prev.ts + (a - prev.v) / (v - prev.v) * (ts - prev.ts);
            t0 = { ts: start, perf: performance.now() - (ts - start) }; state = 'run'; msg('Medindo…', 'run'); tick();
          } else if (v >= a) msg(`Desacelere para menos de ${a} km/h.`);
        }
      } else if (state === 'run') {
        if (v >= b && prev) {
          const end = prev.v >= b ? ts : prev.ts + (b - prev.v) / (v - prev.v) * (ts - prev.ts);
          const time = (end - t0.ts) / 1000;
          const hz = rates.length ? 1000 / (rates.reduce((s, x) => s + x, 0) / rates.length) : 0;
          state = 'done'; setFocus(false); cancelAnimationFrame(raf);
          $('perf-time').textContent = fmt(time, 2);
          const l = results(); const best = !l.some(r => r.type === type && r.time <= time);
          l.unshift({ id: uid(), type, time, at: Date.now(), hz, demo: App.S.demo }); store.put('perf', l.slice(0, 100));
          msg(`${type} km/h em ${fmt(time, 2)} s${best ? ' · novo recorde!' : ''} (precisão ±${fmt(hz ? 0.5 / hz : 0, 2)} s)`, 'ok');
          $('perf-go').textContent = 'Preparar'; render();
          if (settings.alerts.voice) android.speak(`${type.replace('-', ' a ')}: ${fmt(time, 1)} segundos`);
        } else if (v < (prev ? prev.v : v) - 8 || (ts - t0.ts) > 90000) cancel('Teste cancelado (o carro desacelerou). Toque em Preparar para tentar de novo.');
      }
      prev = { ts, v };
    });
    function render() {
      document.querySelectorAll('#perf-types button').forEach(b => b.classList.toggle('on', b.dataset.t === type));
      const l = results();
      $('perf-list').innerHTML = l.length ? l.slice(0, 30).map(r => {
        const best = Math.min(...l.filter(x => x.type === r.type).map(x => x.time)) === r.time;
        return `<div class="row"><div class="n"><b>${r.type} km/h${best ? ' <span class="pill ok">MELHOR</span>' : ''}${r.demo ? ' <span class="pill nsup">DEMO</span>' : ''}</b><small>${dmy(r.at)} ${hm(r.at)} · ${fmt(r.hz, 1)} leituras/s</small></div><div class="val"><b class="num">${fmt(r.time, 2)}</b><span class="u">s</span></div></div>`;
      }).join('') : '<div class="empty">Nenhum teste ainda.</div>';
    }
    $('perf-types').onclick = e => { const b = e.target.closest('button'); if (!b) return; if (state === 'run' || state === 'armed') cancel(); type = b.dataset.t; render(); msg('Toque em Preparar.'); };
    $('perf-go').onclick = () => (state === 'armed' || state === 'run' ? cancel('Cancelado.') : arm());
    $('perf-clear').onclick = async () => { if ((await dialog('Apagar resultados?', 'Todos os tempos salvos serão apagados.', [['Cancelar', ''], ['Apagar', 'danger']])) === 1) { store.put('perf', []); render(); } };
    on('pane', id => { if (id === 'perf-pane') render(); else if (state === 'armed' || state === 'run') cancel('Teste cancelado ao sair da tela.'); });
    on('disconnected', () => { if (state !== 'idle') cancel('Desconectado.'); });
    return { results };
  })();

  /* ============================== MODO HUD ============================== */
  const Hud = (() => {
    let open = false, ctrlT;
    function apply() {
      $('hud').classList.toggle('mirror', !!settings.hud.mirror);
      $('hud-unit').textContent = settings.hud.main === 'rpm' ? 'rpm' : 'km/h';
    }
    function enter() { open = true; apply(); $('hud').classList.add('show'); android.brightness(true); update(); showCtrl(); }
    function exit() { open = false; $('hud').classList.remove('show'); android.brightness(false); }
    function showCtrl() { $('hud').classList.add('ctrl'); clearTimeout(ctrlT); ctrlT = setTimeout(() => $('hud').classList.remove('ctrl'), 4000); }
    function update() {
      if (!open) return;
      const rpm = App.num(0x0C), spd = App.num(0x0D);
      const main = settings.hud.main === 'rpm' ? rpm : spd;
      $('hud-main').textContent = main == null ? '--' : Math.round(main);
      $('hud-bar').style.width = Math.min(100, (rpm || 0) / 70) + '%';
      $('hud-bar').className = (rpm || 0) > 6000 ? 'red' : '';
      const ect = App.num(0x05, 0x67), c = App.consumptionNow();
      $('hud-sub').innerHTML = `<span>${ect != null ? ect + '°C' : '--'}</span><span>${c ? fmt(c.v, 1) + ' ' + c.unit : '--'}</span><span>${settings.hud.main === 'rpm' ? (spd != null ? spd + ' km/h' : '--') : (rpm != null ? fmtInt(rpm) + ' rpm' : '--')}</span>`;
    }
    on('data', update);
    $('hud').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) { showCtrl(); return; }
      if (b.dataset.h === 'mirror') settings.hud.mirror = !settings.hud.mirror;
      if (b.dataset.h === 'main') settings.hud.main = settings.hud.main === 'rpm' ? 'speed' : 'rpm';
      if (b.dataset.h === 'exit') { exit(); return; }
      saveSettings(); apply(); update(); showCtrl();
    });
    onBack(() => { if (open) { exit(); return true; } return false; });
    return { enter };
  })();
  $('btn-hud').onclick = () => Hud.enter();

  /* ============================== RELATÓRIO PARA O MECÂNICO ============================== */
  const Report = (() => {
    let waiting = false;
    $('btn-report').onclick = () => {
      if (App.S.connected) { waiting = true; App.job('report'); return; }
      if (App.S.lastDtc) build(App.S.lastDtc, App.S.lastFreeze || []);
      else toast('Conecte ao carro para gerar o relatório');
    };
    on('report', (res, rows) => { if (waiting) { waiting = false; build(res, rows); } });

    function build(res, rows) {
      const W = 1080, P = 56;
      const draw = (g, real) => {
        let y = 0;
        const C = { bg: '#ffffff', ink: '#14202b', mute: '#5d6b78', line: '#dfe5ea', head: '#0b1a24', acc: '#0aa5cc', red: '#d92d2d', amb: '#c97a00', grn: '#16924c' };
        const font = (s, w = 400) => (g.font = `${w} ${s}px Roboto, Arial, sans-serif`);
        const text = (t, x, yy, s, w, col, align = 'left') => { if (real) { font(s, w); g.fillStyle = col; g.textAlign = align; g.fillText(t, x, yy); } };
        const wrap = (t, x, maxW, s, w, col, lh) => {
          font(s, w); const words = String(t).split(' '); let line = '';
          for (const wd of words) {
            const test = line ? line + ' ' + wd : wd;
            if (g.measureText(test).width > maxW && line) { text(line, x, y, s, w, col); y += lh; line = wd; } else line = test;
          }
          if (line) { text(line, x, y, s, w, col); y += lh; }
        };
        const section = t => { y += 26; text(t.toUpperCase(), P, y, 24, 800, C.acc); y += 14; if (real) { g.fillStyle = C.line; g.fillRect(P, y, W - 2 * P, 2); } y += 38; };
        const kv = (k, v, col) => { text(k, P, y, 27, 400, C.mute); font(27, 700); wrapRight(v, col); };
        const wrapRight = (v, col) => { text(String(v), W - P, y, 27, 700, col || C.ink, 'right'); y += 44; };
        if (real) { g.fillStyle = C.bg; g.fillRect(0, 0, W, g.canvas.height); g.fillStyle = C.head; g.fillRect(0, 0, W, 190); }
        text('Relatório de diagnóstico', P, 92, 52, 800, '#ffffff');
        text(`${dmy(Date.now())} às ${hm(Date.now())} · Painel OBD`, P, 145, 28, 400, '#8fd8ec');
        y = 210;
        const info = App.S.info || {};
        section('Veículo');
        kv('Chassi (VIN)', info.vin || 'Não informado');
        kv('Hodômetro', Odo.value() != null ? fmtInt(Odo.value()) + ' km' : '—');
        kv('Protocolo', (info.protocol || '—').replace(' · central do motor', ''));
        if (App.S.values[0x1C]) kv('Padrão OBD', App.S.values[0x1C]);
        const [bv, bsrc] = App.battery();
        if (bv != null) kv('Bateria', `${fmt(bv, 1)} V (${bsrc})`);
        const rd = res.readiness;
        section('Luz de injeção e falhas');
        if (rd) kv('Luz de injeção', rd.mil ? 'ACESA' : 'Apagada', rd.mil ? C.red : C.grn);
        const all = [['stored', 'Armazenada', C.red], ['pending', 'Pendente', C.amb], ['permanent', 'Permanente', '#a0378c']];
        let n = 0;
        for (const [k, label, col] of all) for (const code of res[k] || []) {
          n++; y += 6;
          text(code, P, y, 34, 800, col); text(label.toUpperCase(), P + 150, y - 4, 20, 800, col);
          y += 10; const save = y; y = save + 30; wrap(DTC.describe(code), P + 150, W - 2 * P - 150, 27, 400, C.ink, 36); y += 10;
        }
        if (!n) kv('Códigos de falha', 'Nenhum', C.grn);
        if (rows && rows.length) {
          section('Congelamento de dados (momento da falha)');
          for (const r of rows) { text(r[0], P, y, 25, 400, C.mute); text(`${r[1]} ${r[2] || ''}`.trim(), W - P, y, 25, 700, C.ink, 'right'); y += 38; }
        }
        if (rd) {
          section('Prontidão dos monitores');
          for (const [name, s] of rd.monitors.filter(m => m[1] !== 'nsup')) {
            text(name, P, y, 26, 400, C.ink);
            text(s === 'ok' ? 'PRONTO' : 'INCOMPLETO', W - P, y, 24, 800, s === 'ok' ? C.grn : C.amb, 'right'); y += 40;
          }
        }
        const live = [0x0C, 0x05, 0x04, 0x0B, 0x10, 0x0F, 0x0E, 0x06, 0x07, 0x14, 0x15, 0x11, 0x5C, 0x2F].filter(p => App.S.values[p] != null);
        if (live.length) {
          section('Dados no momento do relatório');
          for (const p of live) { text(OBD.nameOf(p), P, y, 25, 400, C.mute); text(`${OBD.fmtValue(p, App.S.values[p])} ${OBD.unitOf(p)}`.trim(), W - P, y, 25, 700, C.ink, 'right'); y += 38; }
        }
        y += 30; text('Gerado pelo app Painel OBD (leitura OBD-II genérica).', P, y, 22, 400, C.mute); y += 40;
        return y;
      };
      const tmp = document.createElement('canvas').getContext('2d');
      const H = draw(tmp, false);
      const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
      draw(cv.getContext('2d'), true);
      const url = cv.toDataURL('image/png');
      $('report-img').src = url;
      $('report-wrap').classList.add('show');
      $('report-share').onclick = () => {
        const name = `relatorio-obd-${stamp()}.png`;
        const where = android.shareImage(url, name);
        toast(where ? `Salvo em ${where}` : 'Não foi possível compartilhar');
      };
    }
    $('report-close').onclick = () => $('report-wrap').classList.remove('show');
    return { build };
  })();

  /* ============================== PERSONALIZAR PAINEL ============================== */
  function renderCustom() {
    const opts = (withEmpty, gaugeOnly) => Object.entries(App.M).filter(([, m]) => !gaugeOnly || m.g)
      .map(([k, m]) => [k, m.label + (App.S.connected && !App.available(k) ? ' (não disponível neste carro)' : '')]);
    const sel = (val, list, key, i) => `<select data-k="${key}" data-i="${i}">${list.map(([k, l]) => `<option value="${k}"${k === val ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    $('custom-small').innerHTML = settings.dash.small.map((v, i) => `<label class="field"><span>Mostrador ${i + 1}</span>${sel(v, opts(false, true), 'small', i)}</label>`).join('');
    $('custom-tiles').innerHTML = settings.dash.tiles.map((v, i) => `<label class="field"><span>Bloco ${i + 1}</span>${sel(v, [['', '(vazio)']].concat(opts(true, false)), 'tiles', i)}</label>`).join('');
  }
  $('custom-pane').addEventListener('change', e => {
    const s = e.target.closest('select[data-k]'); if (!s) return;
    settings.dash[s.dataset.k][+s.dataset.i] = s.value; saveSettings(); App.buildDash(); toast('Painel atualizado');
  });
  $('custom-reset').onclick = () => { settings.dash = JSON.parse(JSON.stringify(DEFAULTS.dash)); saveSettings(); App.buildDash(); renderCustom(); toast('Painel padrão restaurado'); };
  on('pane', id => { if (id === 'custom-pane') renderCustom(); });

  /* ============================== AJUSTES ============================== */
  function renderSettings() {
    const a = settings.alerts, f = App.FUELS;
    const num = (key, label, val, suffix, hint) => `<label class="field"><span>${label}</span><div class="inp"><input data-set="${key}" inputmode="decimal" value="${val == null ? '' : String(val).replace('.', ',')}"><em>${suffix}</em></div>${hint ? `<small>${hint}</small>` : ''}</label>`;
    const tog = (key, label, val, hint) => `<label class="field toggle"><span>${label}</span><input type="checkbox" data-set="${key}"${val ? ' checked' : ''}><i class="sw"></i>${hint ? `<small>${hint}</small>` : ''}</label>`;
    const dev = store.get('deviceName') || store.get('device');
    $('settings-body').innerHTML = `
      <div class="section-title">Motor e consumo</div>
      <div class="card form-card">
        ${num('disp', 'Cilindrada do motor', settings.disp, 'litros', 'Ex.: 1.7 → 1,7. Usada para calcular o consumo em carros sem sensor de fluxo de ar.')}
        <label class="field"><span>Combustível que costuma usar</span><select data-set="fuel">${Object.entries(f).map(([k, x]) => `<option value="${k}"${k === settings.fuel ? ' selected' : ''}>${x.label}</option>`).join('')}</select></label>
        ${num('ethanolPct', 'Etanol na gasolina', settings.ethanolPct, '%', 'No Brasil a gasolina comum tem 27%.')}
        ${num('ve', 'Eficiência volumétrica', settings.ve, '%', 'Avançado. 85% serve para a maioria dos motores aspirados.')}
        ${num('consFactor', 'Ajuste fino do consumo', Math.round(settings.consFactor * 100), '%', 'O app ajusta sozinho quando você registra dois abastecimentos com tanque cheio.')}
      </div>
      <div class="section-title">Bateria</div>
      <div class="card form-card"><div class="field"><span>Leitura da tensão</span><small>${esc(App.voltageStatus())}</small>
        <div class="actions" style="margin-top:8px"><button class="btn mini" id="btn-vauto">Refazer correção automática</button><button class="btn mini" id="btn-vmanual">Calibrar com multímetro</button></div></div></div>
      <div class="section-title">Alertas</div>
      <div class="card form-card">
        ${tog('alerts.sound', 'Som', a.sound)}${tog('alerts.voice', 'Voz', a.voice, 'Fala o alerta em português.')}${tog('alerts.vib', 'Vibração', a.vib)}
        ${num('alerts.temp', 'Temperatura do motor acima de', a.temp, '°C', '0 desliga.')}
        ${tog('alerts.battery', 'Bateria fraca / alternador', a.battery)}
        ${tog('alerts.dtc', 'Nova falha no motor', a.dtc)}
        ${tog('alerts.maint', 'Lembretes de manutenção', a.maint, 'Avisa ao conectar, uma vez por dia.')}
        ${num('alerts.rpm', 'Rotação acima de', a.rpm, 'rpm', '0 desliga.')}
        ${num('alerts.speed', 'Velocidade acima de', a.speed, 'km/h', '0 desliga.')}
        <div class="field"><button class="btn" id="btn-alert-test">Testar alerta</button></div>
      </div>
      <div class="section-title">Notificações e widget</div>
      <div class="card form-card">
        <div class="field"><span>Lembretes no celular</span><small>${!U.BT || !U.BT.notifAllowed ? 'Disponível no app Android.' : U.BT.notifAllowed() ? 'Permitidos. Os avisos de vencimentos e manutenção chegam por volta das 9h, mesmo com o app fechado.' : 'Ainda não permitidos: sem isso o celular não consegue avisar dos vencimentos.'}</small>
          <div class="actions" style="margin-top:8px">${U.BT && U.BT.notifAllowed && !U.BT.notifAllowed() ? '<button class="btn mini accent" id="btn-notif">Permitir notificações</button>' : ''}<button class="btn mini" id="btn-notif-test">Testar notificação</button></div></div>
        <div class="field"><span>Widget na tela inicial</span><small>Mostra hodômetro, gasto do mês, consumo e os próximos vencimentos.</small>
          <div class="actions" style="margin-top:8px"><button class="btn mini accent" id="btn-widget">Adicionar widget</button></div></div>
      </div>
      <div class="section-title">Conexão</div>
      <div class="card form-card">
        ${tog('autoConnect', 'Conectar automaticamente', settings.autoConnect, 'Ao abrir o app (e se a conexão cair), tenta o último adaptador usado.')}
        <div class="field"><span>Adaptador salvo</span><small>${dev ? esc(dev) : 'Nenhum ainda'}</small>${dev ? '<button class="btn mini" id="btn-forget">Esquecer</button>' : ''}</div>
      </div>
      <div class="section-title">Seus dados</div>
      <div class="card form-card">
        <div class="field"><span>Tudo fica salvo no próprio celular</span><small>Viagens, abastecimentos, manutenções, testes e ajustes continuam salvos mesmo fechando o app ou instalando versões novas. Só se perdem se o app for desinstalado, por isso faça backup de vez em quando.</small></div>
        <div class="actions" style="padding:4px 0 12px">
          <button class="btn accent" id="btn-backup">Fazer backup</button>
          <button class="btn" id="btn-restore">Restaurar backup</button>
          <button class="btn" id="btn-export-all">Exportar planilhas</button>
          <button class="btn" id="btn-import2">Importar do Drivvo</button>
          <button class="btn danger" id="btn-wipe">Apagar tudo</button>
        </div>
        <input type="file" id="restore-file" accept=".json,application/json,text/plain,*/*" hidden>
      </div>
      <p class="hint" style="text-align:center;margin:18px 0 8px">Painel OBD · versão ${esc(android.version())}</p>`;
  }
  $('settings-pane').addEventListener('change', e => {
    const el = e.target.closest('[data-set]'); if (!el) return;
    const path = el.dataset.set.split('.');
    let v = el.type === 'checkbox' ? el.checked : el.tagName === 'SELECT' ? el.value : parseNum(el.value);
    if (v === null) v = 0;
    if (path[0] === 'consFactor') v = Math.max(0.3, Math.min(3, v / 100));
    if (path[0] === 'disp' && v > 20) v = v / 1000;  // digitou em cc
    let o = settings; for (let i = 0; i < path.length - 1; i++) o = o[path[i]];
    o[path[path.length - 1]] = v; saveSettings();
    if (path[0] === 'disp') renderSettings();
    toast('Ajuste salvo');
  });
  $('settings-pane').addEventListener('click', async e => {
    const id = e.target.id;
    if (id === 'btn-alert-test') Alerts.test();
    if (id === 'btn-notif') { window.onNotifPermission = ok => { toast(ok ? 'Notificações permitidas' : 'Permissão negada: libere em Configurações > Apps > Painel OBD'); renderSettings(); syncNative(); }; U.BT.requestNotif(); }
    if (id === 'btn-notif-test') { if (U.BT && U.BT.testNotification) { if (U.BT.notifAllowed && !U.BT.notifAllowed()) toast('Permita as notificações primeiro'); else { U.BT.testNotification(); toast('Notificação enviada'); } } else toast('Disponível no app Android'); }
    if (id === 'btn-widget') {
      syncNative();
      const ok = U.BT && U.BT.pinWidget && U.BT.pinWidget();
      if (!ok) dialog('Adicionar widget', 'Na tela inicial do celular:\n\n1. Segure o dedo numa área vazia.\n2. Toque em “Widgets”.\n3. Procure “Painel OBD” e arraste para a tela.');
      else toast('Confirme na janela do Android para colocar o widget');
    }
    if (id === 'btn-vauto') { App.resetAutoVoltage(true); toast('Vai aprender de novo: deixe o motor ligado e quente por uns 2 minutos'); renderSettings(); }
    if (id === 'btn-vmanual') App.calibrateBattery();
    if (id === 'btn-forget') { store.set('device', ''); store.set('deviceName', ''); renderSettings(); toast('Adaptador esquecido'); }
    if (id === 'btn-backup') backup();
    if (id === 'btn-restore') $('restore-file').click();
    if (id === 'btn-export-all') exportAll();
    if (id === 'btn-import2') $('import-file').click();
    if (id === 'btn-wipe' && (await dialog('Apagar todos os dados?', 'Viagens, abastecimentos, serviços, manutenções, testes, hodômetro e ajustes serão apagados deste celular. Faça um backup antes se quiser guardar.', [['Cancelar', ''], ['Apagar tudo', 'danger']])) === 1) {
      ['trips', 'tripCur', 'fuelLogs', 'maint', 'services', 'dates', 'odo', 'perf', 'settings', 'vcal', 'vauto', 'maintAlertDay'].forEach(k => localStorage.removeItem(k));
      location.reload();
    }
  });
  $('settings-pane').addEventListener('change', e => { if (e.target.id === 'restore-file' && e.target.files[0]) restore(e.target.files[0]); });
  on('pane', id => { if (id === 'settings-pane') renderSettings(); });

  /* ============================== EXPORTAR E BACKUP ============================== */
  const KEYS = ['settings', 'trips', 'fuelLogs', 'maint', 'services', 'dates', 'vauto', 'odo', 'perf', 'vcal', 'device', 'deviceName'];
  async function exportOne(name, text) {
    const file = `${name}_${stamp()}.csv`;
    const where = await Files.save(file, text, 'text/csv');
    const i = await dialog('Planilha salva', `Arquivo: ${where || file}\n\nAbre no Excel, Google Planilhas ou WPS.`, [['OK', ''], ['Compartilhar', 'accent']]);
    if (i === 1) Files.share(file, text, 'text/csv');
  }
  async function exportAll() {
    const s = stamp(), out = [];
    for (const [n, t] of [['relatorio_gastos', Gastos.toCsv()], ['viagens', Trips.toCsv()], ['abastecimentos', Garage.fuelCsv()], ['manutencoes', Garage.maintCsv()], ['servicos', Garage.servicesCsv()]]) out.push(await Files.save(`${n}_${s}.csv`, t, 'text/csv'));
    dialog('Planilhas salvas', `5 arquivos salvos:\n\n${out.join('\n')}`);
  }
  async function backup() {
    const data = {}; KEYS.forEach(k => (data[k] = localStorage.getItem(k)));
    const text = JSON.stringify({ app: 'painel-obd', version: 1, created: new Date().toISOString(), data }, null, 1);
    const file = `painel-obd-backup_${stamp()}.json`;
    const where = await Files.save(file, text, 'application/json');
    const i = await dialog('Backup salvo', `Arquivo: ${where || file}\n\nGuarde uma cópia fora do celular (Google Drive, WhatsApp, e-mail) para não perder se trocar de aparelho.`, [['OK', ''], ['Enviar para…', 'accent']]);
    if (i === 1) Files.share(file, text, 'application/json');
  }
  function restore(file) {
    const r = new FileReader();
    r.onload = async () => {
      let j; try { j = JSON.parse(r.result); } catch (_) { j = null; }
      if (!j || j.app !== 'painel-obd' || !j.data) { dialog('Arquivo inválido', 'Esse arquivo não é um backup do Painel OBD.'); return; }
      const trips = (JSON.parse(j.data.trips || '[]') || []).length, fl = (JSON.parse(j.data.fuelLogs || '[]') || []).length;
      if ((await dialog('Restaurar backup?', `Backup de ${dmy(new Date(j.created).getTime())}: ${trips} viagem(ns), ${fl} abastecimento(s).\n\nOs dados atuais deste celular serão substituídos.`, [['Cancelar', ''], ['Restaurar', 'danger']])) !== 1) return;
      KEYS.forEach(k => { if (j.data[k] == null) localStorage.removeItem(k); else localStorage.setItem(k, j.data[k]); });
      location.reload();
    };
    r.readAsText(file);
  }

  window.Features = { syncNative, Trips, Garage, Gastos, Alerts, Perf, Hud, Report, Odo, backup, exportAll };
})();
