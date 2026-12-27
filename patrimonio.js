'use strict';
// =====================================================================
// PATRIMÔNIO e DESEMPENHO DA FROTA
// Parte 1: cálculos puros (sem DOM/Firebase, testáveis no Node).
// Parte 2: telas e gravações (usa os helpers do index.html).
//
// Fonte única de cada informação:
//  - veículo: o próprio documento em "vehicles" (nunca é copiado);
//  - demais bens: coleção "assets";
//  - financiamento: campo "financiamento" do bem; parcelas pagas = lançamentos
//    da categoria de financiamento ligados ao bem (excluir o lançamento desfaz).
// =====================================================================

const CATS_BEM = {
  imoveis:       { label: 'Imóveis e terrenos',   color: '#E3B341' },
  veiculos:      { label: 'Veículos',             color: '#8FB0D9' },
  motos:         { label: 'Motos',                color: '#5CC49A' },
  barcos:        { label: 'Barcos e jets',        color: '#56B6C2' },
  equipamentos:  { label: 'Equipamentos',         color: '#D9A8D9' },
  maquinas:      { label: 'Máquinas',             color: '#C98F5A' },
  dinheiro:      { label: 'Dinheiro e reservas',  color: '#A3C76D' },
  investimentos: { label: 'Investimentos',        color: '#B39DDB' },
  outros:        { label: 'Outros bens',          color: '#B8BEC7' },
};
const CAT_SEGURO = 'Seguro';
const CAT_IPVA = 'IPVA e documentação';
const CAT_FINANC = 'Financiamento de veículo';
const CAT_FINANC_BEM = 'Financiamento de bem';
const CAT_OUTRA_VEIC = 'Outros';
const ALERTA = { despesaPct: 40, manutQtd: 3, manutDias: 90, rentMinMes: 1, parcelasFim: 6, pagoPct: 85 };

const cents = n => Math.round((n || 0) * 100) / 100;
const isoD = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const dIso = s => new Date(s + 'T00:00:00');
const normPlaca = p => (p || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function mesDepois(iso, n){
  const d = dIso(iso);
  const alvo = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const ultimo = new Date(alvo.getFullYear(), alvo.getMonth() + 1, 0).getDate();
  alvo.setDate(Math.min(d.getDate(), ultimo));
  return isoD(alvo);
}
const diaAntes = iso => { const d = dIso(iso); d.setDate(d.getDate() - 1); return isoD(d); };

// ---------- financiamento (tabela Price) ----------
function pmt(p, i, n){ return i > 0 ? p * i / (1 - Math.pow(1 + i, -n)) : p / n; }
function taxaImplicita(p, parcela, n){
  if(parcela * n <= p + 0.005) return 0;
  let lo = 0, hi = 1;
  for(let k = 0; k < 80; k++){
    const m = (lo + hi) / 2;
    if(pmt(p, m, n) > parcela) hi = m; else lo = m;
  }
  return (lo + hi) / 2;
}
// completa o que faltar entre valor financiado, parcela e taxa; null se não der para montar o plano
function planoFinanc(f){
  if(!f) return null;
  const n = Math.floor(f.numParcelas || 0);
  let p = f.valorFinanciado || 0, parcela = f.parcela || 0;
  let i = (f.jurosMensal || 0) / 100;
  if(n <= 0 || (!p && !parcela)) return null;
  let semJurosInformado = false;
  if(p && !parcela) parcela = pmt(p, i, n);
  else if(!p && parcela){ p = i > 0 ? parcela * (1 - Math.pow(1 + i, -n)) / i : parcela * n; semJurosInformado = i <= 0; }
  else if(p && parcela && i <= 0) i = taxaImplicita(p, parcela, n);
  const linhas = [];
  let saldo = p;
  for(let k = 1; k <= n; k++){
    const juros = cents(saldo * i);
    let amort = cents(parcela - juros);
    if(k === n || amort > saldo) amort = cents(saldo);
    saldo = cents(saldo - amort);
    linhas.push({ n: k, data: f.primeiraData ? mesDepois(f.primeiraData, k - 1) : null,
      parcela: cents(amort + juros), juros, amort, saldo });
  }
  return { p: cents(p), n, parcela: cents(parcela), taxaMes: i * 100, linhas, semJurosInformado };
}
const chaveBem = b => (b.origem === 'frota' ? 'frota:' : 'bem:') + b.id;
function pagamentosDoBem(b, txs){
  return txs.filter(t => t.type === 'expense' && (t.category === CAT_FINANC || t.category === CAT_FINANC_BEM)
    && (b.origem === 'frota' ? t.veiculoId === b.id : t.bemKey === chaveBem(b)));
}
// quantas parcelas estavam pagas em uma data
function parcelasPagas(b, txs, ate){
  const f = b.financiamento, plano = planoFinanc(f);
  if(!plano) return 0;
  const ini = Math.min(plano.n, Math.floor(f.pagasAntes || 0));
  let qtdIni = ini;
  const hoje = isoD(new Date());
  if(f.primeiraData && ate < hoje && f.primeiraData <= hoje) qtdIni = plano.linhas.slice(0, ini).filter(l => l.data <= ate).length;
  const novas = pagamentosDoBem(b, txs).filter(t => t.date <= ate).length;
  return Math.min(plano.n, qtdIni + novas);
}
function ultimoHist(b, campo, ate){
  let achado = null;
  (b.historico || []).forEach(h => {
    if(h[campo] == null || h.data > ate) return;
    if(!achado || h.data >= achado.data) achado = h;
  });
  return achado;
}
const inicioPosse = b => b.dataAquisicao || (b.historico || []).map(h => h.data).sort()[0] || null;
function dividaEm(b, txs, ate){
  const ini = inicioPosse(b);
  if(ini && ate < ini) return 0;
  if(b.arquivado && ate >= b.arquivado.data && b.arquivado.dividaQuitada) return 0;
  if(b.situacao !== 'financiado') return 0;
  const plano = planoFinanc(b.financiamento);
  if(plano){
    const k = parcelasPagas(b, txs, ate);
    return k > 0 ? plano.linhas[k - 1].saldo : plano.p;
  }
  const h = ultimoHist(b, 'divida', ate);
  return h ? h.divida : (b.dividaRestante || 0);
}
function valorEm(b, ate){
  const ini = inicioPosse(b);
  if(ini && ate < ini) return 0;
  if(b.arquivado && ate >= b.arquivado.data) return 0;
  const h = ultimoHist(b, 'valor', ate);
  if(h) return h.valor;
  if(b.dataAquisicao && b.valorAquisicao) return b.valorAquisicao;
  return b.valorAtual || b.valorAquisicao || 0;
}
// 'financiado' marcado pelo usuário nunca vira "quitado" só por faltar dado
function situacaoBem(b, txs, hoje){
  if(b.situacao !== 'financiado') return 'quitado';
  const plano = planoFinanc(b.financiamento);
  if(plano) return parcelasPagas(b, txs, hoje) >= plano.n ? 'quitado' : 'financiado';
  return dividaEm(b, txs, hoje) > 0 ? 'financiado' : 'incompleto';
}
const nomeAluguel = r => r.descricao || 'Frota de carros';
// recebimentos já lançados que vieram de um aluguel programado (confirmado na Previsão ou pelo "Dar baixa")
function recebimentosDoAluguel(rec, txs){
  const datas = new Set(rec.receivedDates || []), nome = nomeAluguel(rec), usadas = new Set();
  return txs.filter(t => {
    if(t.type !== 'income' || t.category !== 'Rendimentos') return false;
    if(t.description === nome && t.amount === rec.valor && datas.has(t.date) && !usadas.has(t.date)){ usadas.add(t.date); return true; }
    return !!rec.veiculoId && t.veiculoId === rec.veiculoId && (t.description || '').startsWith(nome + ' (') && t.amount >= rec.valor;
  });
}
// junta frota + outros bens, sem cópias
function listarBens(vehicles, assets){
  return vehicles.map(v => Object.assign({}, v, { origem: 'frota', nome: v.modelo, categoria: v.categoria || 'veiculos' }))
    .concat(assets.map(a => Object.assign({}, a, { origem: 'manual' })));
}
function resumoPatrimonio(bens, txs, hoje){
  let bruto = 0, dividas = 0; const porCategoria = {};
  bens.forEach(b => {
    const v = valorEm(b, hoje), d = dividaEm(b, txs, hoje);
    bruto += v; dividas += d;
    if(v > 0) porCategoria[b.categoria] = (porCategoria[b.categoria] || 0) + v;
  });
  return { bruto: cents(bruto), dividas: cents(dividas), liquido: cents(bruto - dividas), porCategoria };
}
function evolucaoMensal(bens, txs, hoje, meses){
  const h = dIso(hoje), out = [];
  for(let k = meses - 1; k >= 0; k--){
    const fim = new Date(h.getFullYear(), h.getMonth() - k + 1, 0);
    const ref = k === 0 ? hoje : isoD(fim);
    out.push(Object.assign({ mes: fim }, resumoPatrimonio(bens, txs, ref)));
  }
  return out;
}
function variacoes(bens){
  const out = [];
  bens.forEach(b => {
    const hs = (b.historico || []).filter(h => h.valor != null).slice().sort((x, y) => x.data < y.data ? -1 : 1);
    let ant = b.valorAquisicao || null;
    hs.forEach(h => {
      if(ant != null && Math.abs(h.valor - ant) >= 0.01) out.push({ data: h.data, nome: b.nome, de: ant, para: h.valor, delta: cents(h.valor - ant) });
      ant = h.valor;
    });
  });
  return out.sort((x, y) => x.data < y.data ? 1 : -1);
}

// ---------- períodos ----------
function periodoRange(tipo, ref, de, ate){
  const y = ref.getFullYear(), m = ref.getMonth();
  if(tipo === 'semana'){
    const ini = new Date(y, m, ref.getDate() - ((ref.getDay() + 6) % 7));
    return [isoD(ini), isoD(new Date(ini.getFullYear(), ini.getMonth(), ini.getDate() + 6))];
  }
  if(tipo === 'trimestre'){ const q = Math.floor(m / 3) * 3; return [isoD(new Date(y, q, 1)), isoD(new Date(y, q + 3, 0))]; }
  if(tipo === 'ano') return [`${y}-01-01`, `${y}-12-31`];
  if(tipo === 'custom' && de && ate) return de <= ate ? [de, ate] : [ate, de];
  return [isoD(new Date(y, m, 1)), isoD(new Date(y, m + 1, 0))];
}

// ---------- desempenho por veículo ----------
// Recebimentos antigos marcados pela Previsão não guardaram o veículo. Aqui eles são
// reconhecidos (sem gravar nada) quando descrição, valor e data batem com o aluguel.
function ligarReceitasAntigas(txs, recurrences){
  const recs = recurrences.filter(r => r.tipo === 'frota' && r.veiculoId && r.direcao !== 'saida');
  const nome = r => r.descricao || 'Frota de carros';
  const usadas = new Set();
  // recebimentos que já têm carro ocupam a sua vez primeiro
  txs.forEach(t => {
    if(!t.veiculoId || t.type !== 'income') return;
    const r = recs.find(x => x.veiculoId === t.veiculoId && nome(x) === t.description && (x.receivedDates || []).includes(t.date) && !usadas.has(x.id + t.date));
    if(r) usadas.add(r.id + t.date);
  });
  return txs.map(t => {
    if(t.veiculoId || t.type !== 'income' || t.category !== 'Rendimentos') return t;
    const livres = recs.filter(r => nome(r) === t.description && (r.receivedDates || []).includes(t.date) && !usadas.has(r.id + t.date));
    // mesmo valor primeiro (dois carros com aluguel igual recebem um cada); valor diferente só se não houver dúvida
    let achadas = livres.filter(r => r.valor === t.amount);
    if(!achadas.length && new Set(livres.map(r => r.veiculoId)).size === 1) achadas = livres;
    if(!achadas.length) return t;
    usadas.add(achadas[0].id + t.date);
    return Object.assign({}, t, { veiculoId: achadas[0].veiculoId });
  });
}
function kmNoPeriodo(b, ini, fim){
  const hs = (b.kmHistorico || []).slice().sort((x, y) => x.data < y.data ? -1 : (x.data > y.data ? 1 : x.km - y.km));
  const ateFim = hs.filter(h => h.data <= fim);
  if(!ateFim.length) return { atual: null, rodado: null };
  const antes = hs.filter(h => h.data < ini);
  const base = antes.length ? antes[antes.length - 1] : ateFim[0];
  const ult = ateFim[ateFim.length - 1];
  return { atual: ult.km, rodado: base === ult ? null : ult.km - base.km };
}
function desempenho(b, txs, ini, fim){
  const r = { id: b.id, nome: b.nome, placa: b.placa || '', receita: 0, manutencao: 0, financiamento: 0, juros: 0,
    amortizacao: 0, semDetalhe: 0, seguro: 0, ipva: 0, outras: 0, qtdManut: 0 };
  txs.forEach(t => {
    if(t.veiculoId !== b.id || t.date < ini || t.date > fim) return;
    if(t.type === 'income'){ if(t.category !== 'Empréstimo recebido') r.receita += t.amount; return; }
    if(t.category === CAT_FINANC){
      r.financiamento += t.amount;
      if(t.juros == null) r.semDetalhe += t.amount;
      else { r.juros += t.juros; r.amortizacao += t.amortizacao != null ? t.amortizacao : t.amount - t.juros; }
    }
    else if(t.category === 'Manutenção de veículo'){ r.manutencao += t.amount; r.qtdManut++; }
    else if(t.category === CAT_SEGURO) r.seguro += t.amount;
    else if(t.category === CAT_IPVA) r.ipva += t.amount;
    else r.outras += t.amount;
  });
  r.despesasOp = cents(r.manutencao + r.seguro + r.ipva + r.outras);
  r.lucroOperacional = cents(r.receita - r.despesasOp);
  r.lucroEconomico = cents(r.lucroOperacional - r.juros);
  r.fluxoCaixa = cents(r.receita - r.despesasOp - r.financiamento);
  const hoje = isoD(new Date()), corte = fim < hoje ? fim : hoje;
  const investido = b.valorAquisicao || 0;
  r.valorAtual = b.arquivado ? null : (b.valorAtual != null ? b.valorAtual : null);
  r.divida = dividaEm(b, txs, hoje);
  // variação de valor dentro do período (só com dados informados)
  r.variacao = null;
  const temValor = investido || (b.historico || []).some(h => h.valor != null);
  if(temValor && !(b.arquivado && b.arquivado.data <= corte) && ini <= corte){
    const antes = diaAntes(ini), posse = inicioPosse(b);
    const v0 = posse && posse > antes ? (investido || valorEm(b, posse)) : valorEm(b, antes);
    const v1 = valorEm(b, corte);
    if(v0 > 0 && v1 > 0) r.variacao = cents(v1 - v0);
  }
  r.rentabilidade = investido > 0 ? r.lucroEconomico / investido * 100 : null;
  r.km = kmNoPeriodo(b, ini, fim);
  return r;
}
// ROI desde a aquisição: (lucro econômico acumulado + valorização) / valor de aquisição
function roiTotal(b, txs){
  const inv = b.valorAquisicao || 0;
  const final = b.arquivado ? b.arquivado.valorVenda : b.valorAtual;
  if(!(inv > 0) || final == null) return null;
  const total = desempenho(b, txs, '0000-01-01', '9999-12-31');
  return (total.lucroEconomico + final - inv) / inv * 100;
}
function alertasVeiculo(b, d, txs, ini, fim, hoje){
  const out = [];
  if(d.lucroEconomico < 0) out.push(['neg', 'Prejuízo no período']);
  if(d.despesasOp > 0 && d.despesasOp > d.receita * ALERTA.despesaPct / 100) out.push(['neg', `Despesas elevadas (acima de ${ALERTA.despesaPct}% da receita)`]);
  const corte = new Date(dIso(hoje).getTime() - ALERTA.manutDias * 86400000);
  const n = txs.filter(t => t.veiculoId === b.id && t.category === 'Manutenção de veículo' && t.date >= isoD(corte) && t.date <= hoje).length;
  if(n >= ALERTA.manutQtd) out.push(['warn', `Manutenção recorrente: ${n} em ${ALERTA.manutDias} dias`]);
  const fimReal = fim < hoje ? fim : hoje;
  const dias = Math.max(0, Math.round((dIso(fimReal) - dIso(ini)) / 86400000) + 1);
  if(d.rentabilidade != null && dias >= 25 && d.lucroEconomico >= 0 && d.rentabilidade / (dias / 30.4) < ALERTA.rentMinMes)
    out.push(['warn', `Baixa rentabilidade (menos de ${ALERTA.rentMinMes}% ao mês)`]);
  const plano = b.situacao === 'financiado' ? planoFinanc(b.financiamento) : null;
  if(plano){
    const k = parcelasPagas(b, txs, hoje), falta = plano.n - k;
    if(falta > 0 && (falta <= ALERTA.parcelasFim || k / plano.n * 100 >= ALERTA.pagoPct))
      out.push(['ok', `Financiamento perto de quitar: faltam ${falta} parcela${falta > 1 ? 's' : ''}`]);
  }
  return out;
}

if(typeof module !== 'undefined') module.exports = { CATS_BEM, CAT_FINANC, CAT_FINANC_BEM, CAT_SEGURO, CAT_IPVA, planoFinanc,
  parcelasPagas, dividaEm, valorEm, listarBens, resumoPatrimonio, evolucaoMensal, variacoes, periodoRange,
  ligarReceitasAntigas, recebimentosDoAluguel, situacaoBem, desempenho, roiTotal, alertasVeiculo, kmNoPeriodo, chaveBem };

// =====================================================================
// TELAS
// =====================================================================
const frotaAtiva = () => state.data.vehicles.filter(v => !v.arquivado);
const bensTodos = () => listarBens(state.data.vehicles, state.data.assets || []);
const txLigadas = () => ligarReceitasAntigas(state.data.transactions, state.data.recurrences);
const dataBR = iso => iso ? dIso(iso).toLocaleDateString('pt-BR') : '—';
const ouTraco = (v, f) => v == null ? '—' : f(v);
const linha = (label, valor, cls) => `<div class="loan-summary-row"><span class="balance-col-label">${label}</span><span class="pv ${cls || ''}">${valor}</span></div>`;
const sinal = v => v > 0 ? 'pos' : v < 0 ? 'neg' : '';
const stat = (label, valor, cls) => `<div class="stat-card"><div class="stat-label">${label}</div><div class="stat-value ${cls || ''}">${valor}</div></div>`;
const painel = (titulo, nota, corpo) => `<section class="panel"><div class="panel-head"><h2 class="panel-title">${titulo}</h2>${nota ? `<span class="panel-note">${nota}</span>` : ''}</div>${corpo}</section>`;
const incluiEmprestimos = () => { try{ return localStorage.getItem('patIncluiEmp') === '1'; }catch(e){ return !!state.patIncluiEmp; } };
function aReceberEmprestimos(){
  return state.data.loans.filter(l => l.status !== 'paid').map(normalizeLoan).reduce((s, l) =>
    s + (l.calcMode === 'parcelado' && l.numParcelas ? l.principal * (1 - (l.parcelasPagasCount || 0) / l.numParcelas) : l.principal), 0);
}

// ---------- tela Patrimônio ----------
function renderPatrimonio(){
  const hoje = todayISO(), txs = state.data.transactions, bens = bensTodos();
  const r = resumoPatrimonio(bens, txs, hoje);
  const podeEmp = state.currentUser && state.currentUser.canLoans && state.data.loans.some(l => l.status !== 'paid');
  const emp = podeEmp && incluiEmprestimos() ? aReceberEmprestimos() : 0;
  const ativos = bens.filter(b => !b.arquivado), arquivados = bens.filter(b => b.arquivado);
  const semValor = ativos.filter(b => !valorEm(b, hoje)).length;
  const vars = variacoes(bens);
  const semDivida = ativos.filter(b => situacaoBem(b, txs, hoje) === 'incompleto').length;
  const filtro = state.patCat || '';
  const lista = ativos.filter(b => !filtro || b.categoria === filtro);
  return `<div class="stack">
    ${state.patErro ? `<div class="alert">⚠ O banco de dados recusou o acesso aos bens. É preciso liberar as coleções "assets" e "assetFiles" nas regras do Firestore (mesma regra usada para "vehicles").</div>` : ''}
    <div class="stat-grid pat-kpis">
      ${stat('Patrimônio bruto', fmt(r.bruto + emp))}
      ${stat('Total de dívidas', fmt(r.dividas), r.dividas > 0 ? 'neg' : '')}
      ${stat('Patrimônio líquido', fmt(r.liquido + emp), 'gold')}
    </div>
    ${podeEmp ? `<label class="check-row"><input type="checkbox" id="patEmp" ${emp ? 'checked' : ''}> Somar empréstimos a receber (${fmt(aReceberEmprestimos())} de capital)</label>` : ''}
    ${semValor ? `<div class="empty-note">${semValor} ${semValor > 1 ? 'bens ainda estão' : 'bem ainda está'} sem valor informado e não ${semValor > 1 ? 'entram' : 'entra'} no total. Toque em "Editar" para completar.</div>` : ''}
    ${semDivida ? `<div class="empty-note">${semDivida} ${semDivida > 1 ? 'bens financiados estão' : 'bem financiado está'} sem os dados da dívida, que por isso não entra no total.</div>` : ''}
    ${bens.length ? `<div class="grid g-side">
      ${painel('Distribuição por categoria', '', '<div class="chart-wrap"><canvas id="chartPatCat"></canvas></div>')}
      ${painel('Evolução patrimonial', 'últimos 12 meses', '<div class="chart-wrap"><canvas id="chartPatEvo"></canvas></div>')}
    </div>` : ''}
    ${vars.length ? painel('Valorização e desvalorização', '', vars.slice(0, 12).map(v => `<div class="tx-row"><div class="tx-info"><div class="tx-desc">${escapeHtml(v.nome)}</div><div class="tx-meta">${dataBR(v.data)} · ${fmt(v.de)} → ${fmt(v.para)}</div></div><div class="tx-amount ${sinal(v.delta)}">${v.delta > 0 ? '+ ' : '- '}${fmt(Math.abs(v.delta))}</div></div>`).join('')) : ''}
    <h2 class="section-title">Bens cadastrados</h2>
    ${ativos.length > 1 ? `<select id="patCat" aria-label="Filtrar por categoria"><option value="">Todas as categorias</option>${Object.entries(CATS_BEM).map(([k, c]) => `<option value="${k}" ${filtro === k ? 'selected' : ''}>${c.label}</option>`).join('')}</select>` : ''}
    ${lista.length ? `<div class="card-grid">${lista.map(b => bemCardHtml(b, hoje)).join('')}</div>` : '<div class="empty-note">Nenhum bem aqui ainda.</div>'}
    <button class="save-btn secondary" data-novo-bem>+ Novo bem</button>
    ${arquivados.length ? `<details class="arquivados"><summary>Vendidos e arquivados (${arquivados.length})</summary><div class="card-grid">${arquivados.map(b => bemCardHtml(b, hoje)).join('')}</div></details>` : ''}
  </div>`;
}
function bemCardHtml(b, hoje){
  const txs = state.data.transactions, k = chaveBem(b);
  const divida = dividaEm(b, txs, hoje), plano = b.situacao === 'financiado' ? planoFinanc(b.financiamento) : null;
  const pagas = plano ? parcelasPagas(b, txs, hoje) : 0;
  const a = b.arquivado, sit = situacaoBem(b, txs, hoje);
  return `<div class="vehicle-card">
    <div class="vehicle-card-top"><div><div class="vehicle-model">${escapeHtml(b.nome)}</div>
      <div class="vehicle-plate">${CATS_BEM[b.categoria] ? CATS_BEM[b.categoria].label : 'Outros bens'}${b.placa ? ' · ' + escapeHtml(b.placa) : ''}${b.origem === 'frota' ? ' · da Frota' : ''}</div></div>
      <span class="status-pill ${a ? 'manutencao' : sit !== 'quitado' ? 'disponivel' : 'alugado'}">${a ? (a.motivo === 'vendido' ? 'Vendido' : 'Arquivado') : sit !== 'quitado' ? 'Financiado' : 'Quitado'}</span></div>
    ${b.descricao ? `<div class="rec-meta">${escapeHtml(b.descricao)}</div>` : ''}
    <div class="vehicle-late">
      ${linha('Aquisição', b.valorAquisicao ? `${fmt(b.valorAquisicao)}${b.dataAquisicao ? ' · ' + dataBR(b.dataAquisicao) : ''}` : '—')}
      ${a ? linha(`Saída em ${dataBR(a.data)}`, a.valorVenda ? fmt(a.valorVenda) : '—')
          : linha('Valor atual estimado', b.valorAtual != null ? fmt(b.valorAtual) : '—')}
      ${divida > 0 ? linha(plano && plano.semJurosInformado ? 'Dívida restante (sem juros informados)' : 'Dívida restante', fmt(divida), 'neg') : ''}
      ${sit === 'incompleto' && !a ? '<div class="pat-alerta"><span>Falta a dívida: toque em "Editar" e informe o nº de parcelas e o valor da parcela, ou a dívida restante.</span></div>' : ''}
      ${plano && !a ? linha('Parcelas', `${pagas}/${plano.n} · ${fmt(plano.parcela)}`) : ''}
      ${b.credor ? linha('Credor', escapeHtml(b.credor)) : ''}
      ${b.localizacao ? linha('Localização', escapeHtml(b.localizacao)) : ''}
      ${b.observacoes ? `<div class="rec-meta">${escapeHtml(b.observacoes)}</div>` : ''}
    </div>
    <div class="btn-row">
      <button class="small-btn" data-editar-bem="${k}">Editar</button>
      <button class="small-btn" data-anexos="${k}">Fotos e documentos</button>
      ${plano && !a && pagas < plano.n ? `<button class="small-btn" data-parcela="${k}">Pagar parcela ${pagas + 1}</button>` : ''}
      ${a ? `<button class="small-btn" data-reativar="${k}">Reativar</button>` : `<button class="small-btn" data-arquivar="${k}">Vender / arquivar</button>`}
      ${b.origem === 'manual' ? `<button class="small-btn" data-excluir-bem="${b.id}">Excluir</button>` : ''}
    </div>
  </div>`;
}

// ---------- tela Desempenho da frota ----------
function filtroDesemp(){
  if(!state.desemp) state.desemp = { tipo: 'mes', ref: new Date(), de: '', ate: '', veiculo: '', ordem: 'lucro', comparar: [] };
  return state.desemp;
}
const ORDENS = {
  lucro:     ['Maior lucro líquido',     (a, b) => b.d.lucroEconomico - a.d.lucroEconomico],
  receita:   ['Maior receita',           (a, b) => b.d.receita - a.d.receita],
  rent:      ['Maior rentabilidade %',   (a, b) => (b.d.rentabilidade ?? -1e9) - (a.d.rentabilidade ?? -1e9)],
  despesas:  ['Menores despesas',        (a, b) => a.d.despesasOp - b.d.despesasOp],
  roi:       ['Maior retorno (ROI)',     (a, b) => (b.roi ?? -1e9) - (a.roi ?? -1e9)],
};
function dadosDesempenho(){
  const f = filtroDesemp(), txs = txLigadas();
  const [ini, fim] = periodoRange(f.tipo, f.ref, f.de, f.ate);
  // arquivados continuam aparecendo nos períodos em que ainda eram seus
  const bens = listarBens(state.data.vehicles, []).filter(b => !b.arquivado || b.arquivado.data >= ini);
  const itens = bens.map(b => ({ b, d: desempenho(b, txs, ini, fim), roi: roiTotal(b, txs) })).sort(ORDENS[f.ordem][1]);
  return { f, txs, ini, fim, itens };
}
function renderDesempenho(){
  if(!state.data.vehicles.length) return '<div class="empty-note">Cadastre um carro na Frota para ver o desempenho.</div>';
  const { f, txs, ini, fim, itens } = dadosDesempenho();
  const vis = f.veiculo ? itens.filter(i => i.b.id === f.veiculo) : itens;
  const soma = c => vis.reduce((s, i) => s + i.d[c], 0);
  const hoje = todayISO();
  const alertas = [];
  vis.forEach(i => { if(!i.b.arquivado) alertasVeiculo(i.b, i.d, txs, ini, fim, hoje).forEach(a => alertas.push([a[0], i.b.placa || i.b.nome, a[1]])); });
  const comp = itens.filter(i => f.comparar.includes(i.b.id));
  const TIPOS = [['semana', 'Semana'], ['mes', 'Mês'], ['trimestre', 'Trimestre'], ['ano', 'Ano'], ['custom', 'Personalizado']];
  return `
    <div class="filtros">
      <div class="segmented">${TIPOS.map(([k, l]) => `<button type="button" class="seg-btn ${f.tipo === k ? 'active-gold' : ''}" data-periodo="${k}">${l}</button>`).join('')}</div>
      ${f.tipo === 'custom'
        ? `<div class="btn-row"><input type="date" id="desDe" value="${f.de || ini}" aria-label="De"><input type="date" id="desAte" value="${f.ate || fim}" aria-label="Até"></div>`
        : `<div class="month-nav periodo-nav"><button class="icon-btn" data-mover="-1" aria-label="Anterior">‹</button><span>${dataBR(ini)} a ${dataBR(fim)}</span><button class="icon-btn" data-mover="1" aria-label="Próximo">›</button></div>`}
      <select id="desVeiculo" aria-label="Veículo"><option value="">Todos os veículos</option>${itens.map(i => `<option value="${i.b.id}" ${f.veiculo === i.b.id ? 'selected' : ''}>${escapeHtml(i.b.nome)} ${escapeHtml(i.b.placa || '')}${i.b.arquivado ? ' (arquivado)' : ''}</option>`).join('')}</select>
    </div>
    <div class="stat-grid">
      ${stat('Receita bruta', fmt(soma('receita')), 'pos')}
      ${stat('Lucro operacional', fmt(soma('lucroOperacional')), sinal(soma('lucroOperacional')))}
      ${stat('Lucro econômico', fmt(soma('lucroEconomico')), sinal(soma('lucroEconomico')))}
      ${stat('Fluxo de caixa líquido', fmt(soma('fluxoCaixa')), sinal(soma('fluxoCaixa')))}
    </div>
    <div class="hint">Lucro operacional = receita − manutenção, seguro, IPVA e outras. Lucro econômico = operacional − juros (amortização não é despesa). Fluxo de caixa = receita − despesas − parcela inteira.</div>
    ${alertas.length ? painel('Alertas', '', alertas.map(a => `<div class="pat-alerta ${a[0]}"><b>${escapeHtml(a[1])}</b><span>${a[2]}</span></div>`).join('')) : ''}
    <div class="panel-head"><h2 class="section-title">Ranking</h2><select id="desOrdem" aria-label="Ordenar por">${Object.entries(ORDENS).map(([k, o]) => `<option value="${k}" ${f.ordem === k ? 'selected' : ''}>${o[0]}</option>`).join('')}</select></div>
    <div class="card-grid">${vis.map(i => {
      const d = i.d, pos = itens.indexOf(i) + 1;
      return `<div class="vehicle-card">
        <div class="vehicle-card-top"><div><div class="vehicle-model"><span class="rank">${pos}º</span> ${escapeHtml(d.nome)}</div><div class="vehicle-plate">${escapeHtml(d.placa) || 'sem placa'}${i.b.arquivado ? ' · arquivado' : ''}</div></div>
          <label class="check-row"><input type="checkbox" data-comparar="${i.b.id}" ${f.comparar.includes(i.b.id) ? 'checked' : ''}> comparar</label></div>
        <div class="vehicle-late">
          <div class="rec-meta grupo">Resultado econômico</div>
          ${linha('Receita bruta', fmt(d.receita), 'pos')}
          ${linha('Manutenção', fmt(d.manutencao))}
          ${linha('Seguro', fmt(d.seguro))}
          ${linha('IPVA e documentação', fmt(d.ipva))}
          ${linha('Outras despesas', fmt(d.outras))}
          ${linha('Lucro operacional', fmt(d.lucroOperacional), sinal(d.lucroOperacional))}
          ${linha('Juros do financiamento', fmt(d.juros))}
          ${linha('Lucro econômico', fmt(d.lucroEconomico), sinal(d.lucroEconomico))}
        </div>
        <div class="vehicle-late">
          <div class="rec-meta grupo">Fluxo de caixa</div>
          ${linha('Financiamento pago', fmt(d.financiamento))}
          ${linha('— sendo amortização', fmt(d.amortizacao))}
          ${d.semDetalhe ? linha('— sem juros informados', fmt(d.semDetalhe)) : ''}
          ${linha('Fluxo de caixa líquido', fmt(d.fluxoCaixa), sinal(d.fluxoCaixa))}
        </div>
        <div class="vehicle-late">
          <div class="rec-meta grupo">Patrimônio</div>
          ${linha('Quilometragem', d.km.atual == null ? '—' : `${d.km.atual.toLocaleString('pt-BR')} km${d.km.rodado != null ? ` (+${d.km.rodado.toLocaleString('pt-BR')})` : ''}`)}
          ${linha('Valor atual estimado', ouTraco(d.valorAtual, fmt))}
          ${linha('Variação de valor no período', ouTraco(d.variacao, fmt), d.variacao == null ? '' : sinal(d.variacao))}
          ${linha('Dívida restante', situacaoBem(i.b, txs, hoje) === 'incompleto' ? 'não informada' : fmt(d.divida))}
          ${linha('Rentabilidade no período', ouTraco(d.rentabilidade, fmtPct))}
          ${linha('Retorno sobre investimento', ouTraco(i.roi, fmtPct), i.roi == null ? '' : sinal(i.roi))}
        </div>
        ${i.b.arquivado ? '' : `<div class="btn-row"><button class="small-btn" data-add-maintenance="${i.b.id}">+ Despesa</button><button class="small-btn" data-km="${i.b.id}">Atualizar km</button><button class="small-btn" data-vincular="${i.b.id}">Vincular recebimentos</button><button class="small-btn" data-editar-bem="frota:${i.b.id}">Valores e financiamento</button></div>`}
      </div>`;
    }).join('')}</div>
    <div class="hint">Rentabilidade = lucro econômico do período ÷ valor de aquisição. ROI = (lucro econômico desde sempre + valorização) ÷ valor de aquisição. Sem valor de aquisição, aparece "—".</div>
    <h2 class="section-title">Comparação</h2>
    ${comp.length < 2 ? '<div class="empty-note">Marque "comparar" em dois ou mais veículos.</div>' : `
      <section class="panel"><div class="chart-wrap"><canvas id="chartComparar"></canvas></div></section>
      <section class="panel flush"><div class="tabela-rolagem"><table class="tabela"><thead><tr><th></th>${comp.map(i => `<th>${escapeHtml(i.b.placa || i.b.nome)}</th>`).join('')}</tr></thead><tbody>
      ${[['Receita', i => fmt(i.d.receita)], ['Despesas operacionais', i => fmt(i.d.despesasOp)], ['Lucro econômico', i => fmt(i.d.lucroEconomico)],
         ['Fluxo de caixa', i => fmt(i.d.fluxoCaixa)], ['Rentabilidade', i => ouTraco(i.d.rentabilidade, fmtPct)], ['Desvalorização', i => ouTraco(i.d.variacao, v => v < 0 ? fmt(-v) : (v > 0 ? 'valorizou ' + fmt(v) : fmt(0)))],
         ['Quilometragem', i => i.d.km.rodado != null ? i.d.km.rodado.toLocaleString('pt-BR') + ' km' : '—'], ['Dívida restante', i => fmt(i.d.divida)]]
        .map(([n, fn]) => `<tr><th>${n}</th>${comp.map(i => `<td>${fn(i)}</td>`).join('')}</tr>`).join('')}
      </tbody></table></div></section>`}`;
}

// ---------- gráficos ----------
function renderPatrimonioCharts(){
  const bens = bensTodos(), txs = state.data.transactions, hoje = todayISO();
  const cats = Object.entries(resumoPatrimonio(bens, txs, hoje).porCategoria);
  const vazio = (id, msg) => { const c = document.getElementById(id); if(c) c.parentElement.innerHTML = `<div class="empty-note">${msg}</div>`; };
  if(!cats.length) vazio('chartPatCat', 'Informe o valor dos bens para ver a distribuição.');
  else makeDoughnut('chartPatCat', cats.map(([k]) => (CATS_BEM[k] || CATS_BEM.outros).label), cats.map(([, v]) => v), cats.map(([k]) => (CATS_BEM[k] || CATS_BEM.outros).color));
  const ev = evolucaoMensal(bens, txs, hoje, 12);
  destroyChart('chartPatEvo');
  const el = document.getElementById('chartPatEvo');
  if(!el) return;
  if(!ev.some(e => e.bruto || e.dividas)){ vazio('chartPatEvo', 'A evolução aparece quando houver valores informados.'); return; }
  const serie = (label, campo, cor) => ({ label, data: ev.map(e => e[campo]), borderColor: cor, backgroundColor: cor, borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, cubicInterpolationMode: 'monotone' });
  const datasets = [serie('Líquido', 'liquido', '#E3B341'), serie('Bruto', 'bruto', '#8FB0D9'), serie('Dívidas', 'dividas', '#E5736F')];
  chartInstances.chartPatEvo = new Chart(el, { type: 'line', data: { labels: ev.map(e => e.mes.toLocaleDateString('pt-BR', { month: 'short' })), datasets }, options: cartesianOptions(datasets) });
}
function renderDesempenhoCharts(){
  destroyChart('chartComparar');
  if(!document.getElementById('chartComparar')) return;
  const { f, itens } = dadosDesempenho();
  const comp = itens.filter(i => f.comparar.includes(i.b.id));
  const s = (label, campo, cor) => ({ label, data: comp.map(i => i.d[campo]), backgroundColor: cor });
  makeBar('chartComparar', comp.map(i => i.b.placa || i.b.nome), [s('Receita', 'receita', '#5CC49A'), s('Despesas', 'despesasOp', '#E5736F'), s('Lucro econômico', 'lucroEconomico', '#E3B341'), s('Fluxo de caixa', 'fluxoCaixa', '#8FB0D9')]);
}

// ---------- gravações ----------
const bemPorChave = k => bensTodos().find(b => chaveBem(b) === k);
function salvarBem(bem, patch){
  const col = bem.origem === 'frota' ? 'vehicles' : 'assets';
  return dataCol(col).doc(bem.id).update(patch).then(() => true).catch(e => { showError('Erro ao salvar: ' + e.message); return false; });
}
function folha(titulo, html){ return openSheet(escapeHtml(titulo), html); }
const campo = (label, id, valor, extra) => `<label class="field-label" for="${id}">${label}</label><input id="${id}" value="${escapeHtml(valor == null ? '' : String(valor))}" ${extra || ''}>`;
const numTexto = n => n == null || n === 0 ? '' : Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
// "55.000" (só ponto de milhar) vale cinquenta e cinco mil, não 55
const lerValor = t => { const x = String(t).replace(/R\$|\s/g, ''); return parseBR(/^\d{1,3}(\.\d{3})+$/.test(x) ? x.replace(/\./g, '') : x); };

function openBemForm(chave){
  const b = chave ? bemPorChave(chave) : null;
  if(chave && !b) return;
  const frota = b && b.origem === 'frota';
  const v = b || {}, f = v.financiamento || {};
  const cats = Object.entries(CATS_BEM).filter(([k]) => !frota || k === 'veiculos' || k === 'motos');
  const money = 'inputmode="decimal" placeholder="0,00"';
  const o = folha(b ? 'Editar bem' : 'Novo bem', `
    ${campo(frota ? 'Modelo' : 'Nome do bem', 'bNome', v.nome)}
    <label class="field-label">Categoria</label><select id="bCat">${cats.map(([k, c]) => `<option value="${k}" ${(v.categoria || 'imoveis') === k ? 'selected' : ''}>${c.label}</option>`).join('')}</select>
    <div id="bPlacaBox">${campo('Placa', 'bPlaca', v.placa)}</div>
    ${campo('Descrição', 'bDesc', v.descricao)}
    ${campo('Data de aquisição', 'bData', v.dataAquisicao, 'type="date"')}
    ${campo('Valor de aquisição', 'bAquis', numTexto(v.valorAquisicao), money)}
    ${campo('Valor atual estimado', 'bAtual', numTexto(v.valorAtual), money)}
    ${campo('Localização', 'bLocal', v.localizacao)}
    <label class="field-label">Situação</label><select id="bSit"><option value="quitado">Quitado</option><option value="financiado" ${v.situacao === 'financiado' ? 'selected' : ''}>Financiado</option></select>
    <div id="bFin">
      ${campo('Instituição financeira ou credor', 'bCredor', v.credor)}
      <p class="hint">Com o nº de parcelas e o valor financiado (ou a parcela), o sistema calcula dívida, juros e amortização. Sem isso, informe só a dívida restante.</p>
      ${campo('Valor financiado', 'bVF', numTexto(f.valorFinanciado), money)}
      ${campo('Valor da parcela', 'bParc', numTexto(f.parcela), money)}
      ${campo('Nº total de parcelas', 'bN', f.numParcelas, 'inputmode="numeric"')}
      ${campo('Juros ao mês em % (se souber)', 'bJuros', numTexto(f.jurosMensal), 'inputmode="decimal"')}
      ${campo('Vencimento da 1ª parcela', 'bPrim', f.primeiraData, 'type="date"')}
      ${campo('Parcelas já pagas antes de cadastrar aqui', 'bPagas', f.pagasAntes, 'inputmode="numeric" placeholder="0"')}
      ${campo('Dívida restante (se não informar as parcelas)', 'bDiv', numTexto(v.dividaRestante), money)}
    </div>
    ${frota ? campo('Quilometragem atual', 'bKm', '', 'inputmode="numeric" placeholder="deixe vazio para não mudar"') : ''}
    ${campo('Observações', 'bObs', v.observacoes)}
    <button class="save-btn" id="bSalvar">Salvar</button>`);
  const q = id => o.querySelector('#' + id);
  const atualizar = () => {
    q('bFin').style.display = q('bSit').value === 'financiado' ? '' : 'none';
    q('bPlacaBox').style.display = ['veiculos', 'motos'].includes(q('bCat').value) ? '' : 'none';
  };
  q('bSit').onchange = q('bCat').onchange = atualizar; atualizar();
  q('bSalvar').onclick = async () => {
    const nome = q('bNome').value.trim();
    if(!nome){ showError('Informe o nome do bem.'); return; }
    const num = id => q(id).value.trim() === '' ? null : lerValor(q(id).value);
    const categoria = q('bCat').value;
    const placa = ['veiculos', 'motos'].includes(categoria) ? q('bPlaca').value.trim() : '';
    if(normPlaca(placa)){
      const igual = bensTodos().find(x => normPlaca(x.placa) === normPlaca(placa) && (!b || chaveBem(x) !== chaveBem(b)));
      if(igual){ showError(`A placa ${placa} já está cadastrada em "${igual.nome}"${igual.origem === 'frota' ? ' (Frota)' : ''}. Edite o cadastro existente.`); return; }
    }
    const situacao = q('bSit').value;
    if(q('bData').value && q('bData').value > todayISO()){ showError('A data de aquisição não pode ser no futuro.'); return; }
    const financiamento = situacao === 'financiado' ? {
      valorFinanciado: num('bVF'), parcela: num('bParc'), numParcelas: parseInt(q('bN').value, 10) || null,
      jurosMensal: num('bJuros'), primeiraData: q('bPrim').value || null, pagasAntes: parseInt(q('bPagas').value, 10) || 0,
    } : (v.financiamento || null);
    const valorAtual = num('bAtual'), dividaRestante = situacao === 'financiado' ? num('bDiv') : 0;
    const dados = { categoria, descricao: q('bDesc').value.trim(), dataAquisicao: q('bData').value || null, valorAquisicao: num('bAquis'),
      valorAtual, localizacao: q('bLocal').value.trim(), situacao, credor: situacao === 'financiado' ? q('bCredor').value.trim() : '',
      financiamento, dividaRestante, observacoes: q('bObs').value.trim() };
    dados[frota ? 'modelo' : 'nome'] = nome;
    if(frota || placa) dados.placa = placa;
    // histórico: um registro por dia sempre que o valor ou a dívida mudarem
    const hoje = todayISO(), hist = (v.historico || []).slice();
    if(valorAtual !== (v.valorAtual ?? null) || dividaRestante !== (v.dividaRestante ?? null)){
      const novo = { data: hoje };
      if(valorAtual != null) novo.valor = valorAtual;
      if(dividaRestante != null) novo.divida = dividaRestante;
      const i = hist.findIndex(h => h.data === hoje);
      if(i >= 0) hist[i] = novo; else hist.push(novo);
      // guarda o ponto de partida para o histórico não "reescrever o passado"
      if(!b || !(v.historico || []).length){
        const base = dados.valorAquisicao;
        if(dados.dataAquisicao && dados.dataAquisicao < hoje && base) hist.unshift({ data: dados.dataAquisicao, valor: base });
      }
    }
    // corrigiu a compra? o ponto de partida do histórico acompanha
    if(b && v.dataAquisicao && dados.dataAquisicao && dados.valorAquisicao){
      const p0 = hist.findIndex(h => h.data === v.dataAquisicao && h.valor === v.valorAquisicao);
      if(p0 >= 0) hist[p0] = Object.assign({}, hist[p0], { data: dados.dataAquisicao, valor: dados.valorAquisicao });
    }
    dados.historico = hist;
    const km = frota && q('bKm').value.trim() ? parseInt(q('bKm').value.replace(/\D/g, ''), 10) : null;
    if(km != null) dados.kmHistorico = (v.kmHistorico || []).concat({ data: hoje, km });
    q('bSalvar').disabled = true;
    let ok;
    if(b) ok = await salvarBem(b, dados);
    else ok = await dataCol('assets').add(dados).then(() => true).catch(e => { showError('Erro ao salvar: ' + e.message); return false; });
    if(ok){
      o.remove();
      const falta = situacao === 'financiado' && !planoFinanc(financiamento) && !(dividaRestante > 0);
      if(falta) showError('Salvo como financiado, mas falta a dívida: informe parcelas e valor, ou a dívida restante.');
      else showToast('✓ Bem salvo');
    } else q('bSalvar').disabled = false;
  };
}

function openParcelaForm(chave){
  const b = bemPorChave(chave); if(!b) return;
  const plano = planoFinanc(b.financiamento); if(!plano) return;
  const k = parcelasPagas(b, state.data.transactions, '9999-12-31');
  const l = plano.linhas[k]; if(!l) return;
  const o = folha(`Parcela ${k + 1}/${plano.n} · ${b.nome}`, `
    ${campo('Valor pago', 'pValor', numTexto(l.parcela), 'inputmode="decimal"')}
    ${campo('Data do pagamento', 'pData', todayISO(), 'type="date"')}
    <p class="hint">Juros desta parcela: ${fmt(l.juros)} · amortização: ${fmt(l.amort)}. O valor inteiro sai do caixa; só os juros contam como despesa no lucro econômico. Se pagar multa, o excedente entra como juros.${plano.semJurosInformado ? ' Sem a taxa ou o valor financiado, os juros ficam zerados.' : ''}</p>
    <button class="save-btn" id="pSalvar">Lançar pagamento</button>`);
  o.querySelector('#pSalvar').onclick = () => {
    const valor = lerValor(o.querySelector('#pValor').value);
    if(!(valor > 0)) return;
    const frota = b.origem === 'frota';
    const juros = cents(Math.max(0, l.juros + (valor - l.parcela)));
    const tx = { type: 'expense', description: `Parcela ${k + 1}/${plano.n} - ${b.nome}`, amount: valor,
      category: frota ? CAT_FINANC : CAT_FINANC_BEM, date: o.querySelector('#pData').value || todayISO(),
      juros: Math.min(juros, valor), amortizacao: cents(valor - Math.min(juros, valor)) };
    if(frota) tx.veiculoId = b.id; else tx.bemKey = chave;
    o.remove();
    addTransaction(tx);
    showToast(`✓ ${fmt(valor)} lançado`);
  };
}

function openArquivarForm(chave){
  const b = bemPorChave(chave); if(!b) return;
  const frota = b.origem === 'frota';
  const divida = dividaEm(b, state.data.transactions, todayISO());
  const pend = frota ? frotaPendingByVehicle()[b.id] : null;
  const o = folha(`Vender ou arquivar · ${b.nome}`, `
    <p class="hint">O cadastro sai das listas ativas, mas todo o histórico financeiro e patrimonial é mantido.${frota ? ' Os aluguéis previstos deste carro são pausados.' : ''}</p>
    ${pend ? `<div class="alert">⚠ Há ${pend.count} semana(s) de aluguel pendente. Dê baixa antes, se já recebeu: ao arquivar, elas deixam de aparecer como pendentes.</div>` : ''}
    <label class="field-label">Motivo</label><select id="aMotivo"><option value="vendido">Vendido</option><option value="excluido">Excluído / baixado</option></select>
    ${campo('Data', 'aData', todayISO(), 'type="date"')}
    ${campo('Valor da venda (se houver)', 'aValor', '', 'inputmode="decimal" placeholder="0,00"')}
    ${divida > 0 ? `<label class="check-row"><input type="checkbox" id="aQuit"> A dívida de ${fmt(divida)} foi quitada ou transferida</label>` : ''}
    <p class="hint">O valor da venda não entra sozinho no caixa. Se o dinheiro entrou, registre em Lançamentos.</p>
    <button class="save-btn" id="aSalvar">Confirmar</button>`);
  o.querySelector('#aSalvar').onclick = async () => {
    const txt = o.querySelector('#aValor').value.trim();
    const quit = o.querySelector('#aQuit');
    const arquivado = { data: o.querySelector('#aData').value || todayISO(), motivo: o.querySelector('#aMotivo').value,
      valorVenda: txt ? lerValor(txt) : null, dividaQuitada: divida > 0 ? !!(quit && quit.checked) : true };
    o.remove();
    const pausar = frota ? state.data.recurrences.filter(r => r.veiculoId === b.id && r.ativo !== false) : [];
    arquivado.recorrenciasPausadas = pausar.map(r => r.id);
    if(!await salvarBem(b, { arquivado })) return;
    pausar.forEach(r => updateRecurrence(r.id, { ativo: false }));
    showToast('✓ Arquivado com o histórico preservado');
  };
}
async function reativarBem(chave){
  const b = bemPorChave(chave); if(!b || !b.arquivado) return;
  const ids = b.arquivado.recorrenciasPausadas || [];
  if(!await salvarBem(b, { arquivado: null })) return;
  ids.filter(id => state.data.recurrences.some(r => r.id === id)).forEach(id => updateRecurrence(id, { ativo: true }));
  showToast('✓ Reativado');
}
function openKmForm(id){
  const v = state.data.vehicles.find(x => x.id === id); if(!v) return;
  const ult = (v.kmHistorico || []).slice(-1)[0];
  const o = folha('Quilometragem · ' + v.modelo, `${ult ? `<p class="hint">Última leitura: ${ult.km.toLocaleString('pt-BR')} km em ${dataBR(ult.data)}</p>` : ''}
    ${campo('Km no painel', 'kKm', '', 'inputmode="numeric"')}${campo('Data da leitura', 'kData', todayISO(), 'type="date"')}
    <button class="save-btn" id="kSalvar">Salvar</button>`);
  o.querySelector('#kSalvar').onclick = () => {
    const km = parseInt(o.querySelector('#kKm').value.replace(/\D/g, ''), 10);
    if(!(km >= 0)) return;
    const data = o.querySelector('#kData').value || todayISO();
    const anterior = (v.kmHistorico || []).filter(h => h.data <= data).reduce((m, h) => Math.max(m, h.km), 0);
    if(km < anterior){ showError(`A quilometragem não pode ser menor que ${anterior.toLocaleString('pt-BR')} km.`); return; }
    o.remove();
    updateVehicle(id, { kmHistorico: (v.kmHistorico || []).concat({ data, km }) });
    showToast('✓ Quilometragem salva');
  };
}

// ---------- ligar recebimentos sem veículo a um carro ----------
function openVincularForm(id){
  const v = state.data.vehicles.find(x => x.id === id); if(!v) return;
  const corte = isoD(addDays(new Date(), -92));
  const existe = vid => state.data.vehicles.some(x => x.id === vid); // carro apagado conta como "sem carro"
  const alugueis = state.data.recurrences.filter(r => r.direcao !== 'saida' && r.ativo !== false && !['pix', 'salario'].includes(r.tipo));
  const donoDe = r => r.tipo === 'frota' ? state.data.vehicles.find(x => x.id === r.veiculoId) : null;
  const FREQ = { semanal: ' por semana', mensal: ' por mês' };
  const soltos = txLigadas().filter(t => t.type === 'income' && !existe(t.veiculoId) && t.date >= corte && t.category !== 'Empréstimo recebido'
      && !/^(Parcela \d+\/\d+ recebida|Juros )/.test(t.description || ''))
    .sort((a, z) => a.date < z.date ? 1 : -1);
  const secao = alugueis.length ? `
    <div class="rec-meta grupo">Aluguéis programados</div>
    <p class="hint">Toque em "É deste carro" no aluguel do ${escapeHtml(v.modelo)}. Os recebimentos dele já confirmados vêm junto.</p>
    ${alugueis.map(r => { const d = donoDe(r); return `<div class="loan-summary-row"><span class="balance-col-label">${escapeHtml(nomeAluguel(r))} · <b>${fmt(r.valor)}</b>${FREQ[r.frequencia] || ''}<br>${d ? 'hoje em: ' + escapeHtml(d.modelo) : 'sem carro'}</span>${d && d.id === id ? '<span class="pv pos">✓ deste carro</span>' : `<button type="button" class="small-btn" data-meu="${r.id}">É deste carro</button>`}</div>`; }).join('')}
    <div class="rec-meta grupo">Recebimentos sem carro</div>` : '';
  const o = folha('Vincular recebimentos · ' + v.modelo, secao + (soltos.length ? `
    <p class="hint">Recebimentos dos últimos 3 meses que não estão em nenhum carro. Marque só os que são do ${escapeHtml(v.modelo)}.</p>
    ${soltos.map(t => `<label class="check-row"><input type="checkbox" data-solto="${t.id}"><span>${dataBR(t.date)} · ${escapeHtml(t.description || t.category)} · <b>${fmt(t.amount)}</b></span></label>`).join('')}
    <label class="check-row"><input type="checkbox" id="vFut" checked><span>Os próximos aluguéis com a mesma descrição também vão para este carro</span></label>
    <button class="save-btn" id="vSalvar">Vincular</button>`
    : '<div class="empty-note">Não há recebimento solto nos últimos 3 meses.</div>'));
  o.querySelectorAll('[data-meu]').forEach(el => el.onclick = async () => {
    const r = alugueis.find(x => x.id === el.dataset.meu); if(!r) return;
    const achados = recebimentosDoAluguel(r, state.data.transactions);
    el.disabled = true;
    try{
      await Promise.all(achados.map(t => dataCol('transactions').doc(t.id).update({ veiculoId: id })));
      await dataCol('recurrences').doc(r.id).update({ tipo: 'frota', veiculoId: id });
      o.remove();
      showToast(`✓ Aluguel ligado ao ${v.modelo}: ${achados.length} recebimento${achados.length === 1 ? '' : 's'}`);
    }catch(e){ el.disabled = false; showError('Erro ao vincular: ' + e.message); }
  });
  const btn = o.querySelector('#vSalvar');
  if(btn) btn.onclick = async () => {
    const ids = Array.from(o.querySelectorAll('[data-solto]')).filter(c => c.checked).map(c => c.dataset.solto);
    if(!ids.length){ showError('Marque pelo menos um recebimento.'); return; }
    const marcados = soltos.filter(t => ids.includes(t.id));
    const futuros = o.querySelector('#vFut').checked;
    btn.disabled = true;
    try{
      await Promise.all(marcados.map(t => dataCol('transactions').doc(t.id).update({ veiculoId: id })));
      // só completa aluguéis de frota que ainda não tinham carro
      if(futuros) await Promise.all(state.data.recurrences.filter(r => r.tipo === 'frota' && !r.veiculoId
          && marcados.some(t => t.description === (r.descricao || 'Frota de carros')))
        .map(r => dataCol('recurrences').doc(r.id).update({ veiculoId: id })));
      o.remove();
      showToast(`✓ ${marcados.length} recebimento${marcados.length > 1 ? 's' : ''} no ${v.modelo}`);
    }catch(e){ btn.disabled = false; showError('Erro ao vincular: ' + e.message); }
  };
}

// ---------- fotos e documentos (guardados no Firestore, um documento por arquivo) ----------
const LIMITE_ARQ = 700 * 1024;
const lerDataURL = arq => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(arq); });
async function prepararArquivo(arq){
  if(/^image\/(jpeg|png|webp)$/.test(arq.type)){
    const url = await lerDataURL(arq);
    const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = url; });
    for(const [lado, q] of [[1600, .78], [1280, .7], [960, .65], [720, .6]]){
      const esc = Math.min(1, lado / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * esc); c.height = Math.round(img.height * esc);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
      const out = c.toDataURL('image/jpeg', q);
      if(out.length < LIMITE_ARQ * 1.34) return { nome: arq.name, tipo: 'image/jpeg', dados: out };
    }
    throw new Error('imagem grande demais');
  }
  if(arq.size > LIMITE_ARQ) throw new Error(`"${arq.name}" passa de 700 KB. Comprima o PDF e tente de novo.`);
  return { nome: arq.name, tipo: arq.type || 'application/octet-stream', dados: await lerDataURL(arq) };
}
function openAnexos(chave){
  const b = bemPorChave(chave); if(!b) return;
  const o = folha('Fotos e documentos · ' + b.nome, `<div id="anLista"><div class="skeleton"></div></div>
    <label class="field-label">Adicionar (fotos são compactadas; documentos até 700 KB)</label>
    <input type="file" id="anArq" multiple accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.txt">`);
  const lista = o.querySelector('#anLista');
  const carregar = async () => {
    try{
      const qs = await dataCol('assetFiles').where('bemKey', '==', chave).get();
      const arqs = qs.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, z) => (a.criadoEm || '') < (z.criadoEm || '') ? -1 : 1);
      lista.innerHTML = arqs.length ? `<div class="anexos">${arqs.map(a => `<div class="anexo">
        ${/^data:image\/jpeg;base64,/.test(a.dados) ? `<img src="${escapeHtml(a.dados)}" alt="">` : '<div class="anexo-doc">DOC</div>'}
        <span>${escapeHtml(a.nome)}</span><div class="btn-row"><button class="small-btn" data-baixar="${a.id}">Baixar</button><button class="small-btn" data-apagar="${a.id}">Excluir</button></div></div>`).join('')}</div>`
        : '<div class="empty-note">Nenhum arquivo ainda.</div>';
      lista.querySelectorAll('[data-baixar]').forEach(el => el.onclick = () => {
        const a = arqs.find(x => x.id === el.dataset.baixar), l = document.createElement('a');
        l.href = a.dados; l.download = a.nome; document.body.appendChild(l); l.click(); l.remove();
      });
      lista.querySelectorAll('[data-apagar]').forEach(el => el.onclick = () => confirmDelete('o arquivo', () =>
        dataCol('assetFiles').doc(el.dataset.apagar).delete().then(carregar).catch(e => showError('Erro ao excluir: ' + e.message))));
    }catch(e){ lista.innerHTML = `<div class="alert">Não foi possível abrir os arquivos: ${escapeHtml(e.message)}</div>`; }
  };
  carregar();
  o.querySelector('#anArq').onchange = async ev => {
    for(const arq of Array.from(ev.target.files)){
      try{
        const a = await prepararArquivo(arq);
        await dataCol('assetFiles').add(Object.assign(a, { bemKey: chave, criadoEm: new Date().toISOString() }));
      }catch(e){ showError('Não foi possível anexar: ' + e.message); }
    }
    ev.target.value = '';
    carregar();
  };
}

// ---------- eventos ----------
function attachPatrimonioListeners(){
  const on = (sel, fn) => document.querySelectorAll('#main ' + sel).forEach(el => el.onclick = () => fn(el));
  on('[data-novo-bem]', () => openBemForm());
  on('[data-editar-bem]', el => openBemForm(el.dataset.editarBem));
  on('[data-anexos]', el => openAnexos(el.dataset.anexos));
  on('[data-parcela]', el => openParcelaForm(el.dataset.parcela));
  on('[data-arquivar]', el => openArquivarForm(el.dataset.arquivar));
  on('[data-reativar]', el => reativarBem(el.dataset.reativar));
  on('[data-excluir-bem]', el => confirmDelete('o bem (use "Vender / arquivar" para manter o histórico)', () => {
    const k = 'bem:' + el.dataset.excluirBem;
    dataCol('assets').doc(el.dataset.excluirBem).delete()
      .then(() => dataCol('assetFiles').where('bemKey', '==', k).get()).then(qs => Promise.all(qs.docs.map(d => d.ref.delete())))
      .catch(e => showError('Erro ao excluir: ' + e.message));
  }));
  on('[data-km]', el => openKmForm(el.dataset.km));
  on('[data-vincular]', el => openVincularForm(el.dataset.vincular));
  on('[data-frota-view]', el => { state.frotaView = el.dataset.frotaView; render(); });
  on('[data-periodo]', el => { const f = filtroDesemp(); f.tipo = el.dataset.periodo; f.ref = new Date(); render(); });
  on('[data-mover]', el => {
    const f = filtroDesemp(), n = +el.dataset.mover;
    f.ref = f.tipo === 'semana' ? addDays(f.ref, 7 * n) : addMonths(f.ref, n * ({ mes: 1, trimestre: 3, ano: 12 }[f.tipo] || 1));
    render();
  });
  const mudar = (id, fn) => { const el = document.getElementById(id); if(el) el.onchange = () => { fn(el); render(); }; };
  mudar('patCat', el => state.patCat = el.value);
  mudar('patEmp', el => { state.patIncluiEmp = el.checked; try{ localStorage.setItem('patIncluiEmp', el.checked ? '1' : ''); }catch(e){} });
  mudar('desVeiculo', el => filtroDesemp().veiculo = el.value);
  mudar('desOrdem', el => filtroDesemp().ordem = el.value);
  mudar('desDe', el => filtroDesemp().de = el.value);
  mudar('desAte', el => filtroDesemp().ate = el.value);
  document.querySelectorAll('#main [data-comparar]').forEach(el => el.onchange = () => {
    const f = filtroDesemp(), id = el.dataset.comparar;
    f.comparar = el.checked ? f.comparar.concat(id) : f.comparar.filter(x => x !== id);
    render();
  });
}
