/**
 * Gestor Caldas — telas de cobrança (usa as regras de /lib/cobranca.js e as funções do index.html).
 * Aba Cobranças, baixa com data e conta, pausa da cobrança, campos de plano, ficha e conferência dos planos.
 */

// ── Básico ──────────────────────────────────────────────────────────────────
const _cobT = t => (t === 'cali' || t === 'calistenia') ? 'calistenia' : (t === 'pres' || t === 'presencial') ? 'presencial' : 'online';
const _cobCurto = t => ({ calistenia: 'cali', presencial: 'pres', online: 'online' })[_cobT(t)];
const _cobHoje = () => _isoLocal(new Date());
const _cobCtx = () => ({ hoje: _cobHoje(), mes: monthKey() });
function cobStatus(a, tipo) { return a ? Cob.status(a, _cobT(tipo), _cobCtx()) : null; }

/** Todas as linhas do mês com o tipo, já com o valor final da calistenia */
function _cobLinhas(md) {
  const cali = calcValoresCali(md.calistenia || []);
  return [
    ...(md.calistenia || []).map((a, i) => ({ a, tipo: 'calistenia', valorCalc: cali[i]?.valorFinal ?? a.valorFinal })),
    ...(md.personal?.online || []).map(a => ({ a, tipo: 'online' })),
    ...(md.personal?.presencial || []).map(a => ({ a, tipo: 'presencial' })),
  ].filter(x => x.a?.nome);
}
function _cobAchar(id, md = getMonthData()) {
  const x = _cobLinhas(md).find(l => l.a.id === id);
  return x ? { ...x, md } : null;
}
function _cobRefazer() {
  const md = getMonthData();
  try { syncGanhosFromTables(md); } catch (e) {}
  saveData();
  if (typeof updateAlunosBadge === 'function') updateAlunosBadge();
  if (currentPage === 'central') renderCentral(md);
  else if (currentPage === 'alunos' || document.getElementById('alunosTabContent')) setAlunosTab(alunosTab);
}
function _cobFoto(md) {
  return JSON.stringify({ c: md.calistenia || [], o: md.personal?.online || [], p: md.personal?.presencial || [] });
}
function _cobVoltar(md, foto) {
  const f = JSON.parse(foto);
  md.calistenia = f.c; md.personal.online = f.o; md.personal.presencial = f.p;
  _cobRefazer();
}

const _COB_COR = {
  atrasado: 'background:rgba(232,32,10,0.15);color:var(--red);font-weight:600',
  vence: 'background:rgba(241,193,53,0.15);color:#f1c135;font-weight:600',
  pago: 'color:var(--green)',
  em_plano: 'color:var(--text2)',
  em_dia: 'color:var(--text2)',
  incompleto: 'background:rgba(255,140,0,0.12);color:#ff9f43',
  pausado: 'color:var(--text3)', parceria: 'color:var(--text3)', cortesia: 'color:var(--text3)',
};
/** Célula da coluna de cobrança nas tabelas */
function cobCelula(a, tipo) {
  const st = cobStatus(a, tipo);
  if (!st) return '—';
  const icone = st.k === 'atrasado' ? '⚠ ' : st.k === 'incompleto' ? '⚠ ' : '';
  return `<span title="${_ctEsc(st.txt)}" style="display:inline-block;padding:1px 6px;border-radius:4px;font-size:12px;white-space:nowrap;${_COB_COR[st.k] || ''}">${icone}${_ctEsc(st.curto)}</span>`;
}
/** Coberto: dentro do plano já pago, parceria ou cortesia — não deve nada neste mês */
function cobCoberto(a, tipo) { return ['em_plano', 'parceria', 'cortesia'].includes(cobStatus(a, tipo)?.k); }
function cobCobertoId(id) { const x = _cobAchar(id); return x ? cobCoberto(x.a, x.tipo) : false; }
/** Selo verde da coluna Status para quem está coberto */
function cobSeloCoberto(a, tipo) {
  const st = cobStatus(a, tipo);
  const txt = st?.k === 'em_plano' ? 'Plano' : st?.k === 'parceria' ? 'Parceria' : 'Cortesia';
  return `<span class="badge badge-green" title="${_ctEsc(st?.txt || '')}">${txt}</span>`;
}
/** "6 de 10 aulas · ~2,3 por semana · acerto ~19/12" */
function _cobTxtEstimativa(a) {
  const e = Cob.estimativaPacote(a, 'presencial', _cobHoje());
  if (!e) return '';
  const ritmo = e.diasPorAula ? `~${String(Math.round(70 / e.diasPorAula) / 10).replace('.', ',')} por semana${e.fonte === 'cadastro' ? ' (do cadastro)' : ''}` : 'sem ritmo (informe aulas por semana)';
  const fim = e.fim ? (e.restantes === 0 ? `acabou ${Cob.ddmm(e.fim)}` : `acerto ~${Cob.ddmm(e.fim)}`) : '';
  return [`falta${e.restantes === 1 ? '' : 'm'} ${e.restantes} de ${e.total} aulas`, ritmo, fim].filter(Boolean).join(' · ');
}
/**
 * Dia previsto do pagamento dentro do mês (para o fluxo): usa a próxima cobrança do plano e,
 * no presencial em pacote, o acerto estimado pelo fim das aulas.
 * { dia } no mês · { depois: true } se cai depois do mês (fica fora do fluxo deste mês) · null sem data
 */
function cobDiaPrevisto(a, tipo, ano, mes0) {
  const mk = `${ano}-${String(mes0 + 1).padStart(2, '0')}`;
  const st = Cob.status(a, _cobT(tipo), { hoje: _cobHoje(), mes: mk });
  const prox = st?.prox;
  if (!prox || st.k === 'em_plano') return null;
  if (prox < `${mk}-01`) return { dia: 1 };
  if (prox > Cob.fimMes(mk)) return { depois: true };
  return { dia: Number(prox.slice(8, 10)) };
}
const cobPlanoLabel = a => (Cob.PLANOS.find(p => p.id === Cob.planoDe(a)) || {}).label || '—';

// ── Baixa de pagamento ──────────────────────────────────────────────────────
function cobTogglePago(id) {
  if (guardReadOnly()) return;
  const x = _cobAchar(id); if (!x) return;
  if (!x.a.pago && cobCoberto(x.a, x.tipo)) return abrirFichaAluno(id, x.tipo); // dentro do plano: mostra a ficha
  if (!x.a.pago) return abrirBaixa(id);
  const foto = _cobFoto(x.md);
  Cob.despagar(x.a);
  _cobRefazer();
  showToast(`${_ctEsc(x.a.nome)} voltou para pendente`, '', 6000, 'Desfazer', () => _cobVoltar(x.md, foto));
}

function abrirBaixa(id) {
  if (guardReadOnly()) return;
  const x = _cobAchar(id); if (!x) return;
  const { a, tipo } = x;
  const st = cobStatus(a, tipo) || {};
  const valor = tipo === 'calistenia' ? (x.valorCalc ?? a.valorFinal) : (st.valor || a.valor || Cob.valorDoPlano(a, tipo));
  const conta = 'emp'; // a caixa de baixa abre sempre na conta empresarial
  const ciclo = Cob.cicloDe(a);
  openModal(`<div class="modal-handle"></div>
    <div class="modal-title">DAR BAIXA</div>
    <div style="font-size:13px;color:var(--text2);margin-bottom:12px">${_ctTipoBadge(_cobCurto(tipo))} ${_ctEsc(a.nome)} · ${_ctEsc(st.txt || '')}</div>
    <div class="form-row">
      <div class="form-group"><label class="form-label">Data do pagamento</label><input id="bxData" type="date" value="${_cobHoje()}"></div>
      <div class="form-group"><label class="form-label">Valor (R$)</label><input id="bxValor" type="number" inputmode="decimal" value="${valor || ''}" ${tipo === 'calistenia' ? 'disabled title="Calculado pelo valor base e desconto família"' : ''}></div>
    </div>
    <div class="form-group"><label class="form-label">Conta</label>
      <select id="bxConta"><option value="pessoal" ${conta === 'pessoal' ? 'selected' : ''}>💰 Pessoal</option><option value="emp" ${conta === 'emp' ? 'selected' : ''}>🏢 Empresarial</option></select>
    </div>
    ${ciclo > 0 && tipo !== 'calistenia' ? `<div style="font-size:12px;color:var(--text3);margin-bottom:6px">Plano ${_ctEsc(cobPlanoLabel(a).toLowerCase())}: a próxima cobrança passa para ${Cob.ddmm(Cob.maisMeses(Cob.proxDe(a, monthKey()) || _cobHoje(), ciclo))}.</div>` : ''}
    <div class="form-actions">
      <button class="btn btn-ghost" onclick="closeModal()">Cancelar</button>
      <button class="btn btn-primary" onclick="confirmarBaixa('${id}')">✓ Marcar pago</button>
    </div>`);
}

function confirmarBaixa(id) {
  const x = _cobAchar(id); if (!x) return;
  const data = document.getElementById('bxData')?.value;
  if (!Cob.ok(data)) { showFieldError?.('bxData', 'Escolha a data'); return; }
  const conta = document.getElementById('bxConta')?.value || 'emp';
  const valor = parseFloat(document.getElementById('bxValor')?.value) || null;
  const foto = _cobFoto(x.md);
  Cob.pagar(x.a, x.tipo, { data, conta, valor, mes: monthKey() });
  if (!x.a.contaPadrao) x.a.contaPadrao = conta;
  closeModal();
  _cobRefazer();
  const prox = Cob.ok(x.a.proxCobranca) && x.tipo !== 'calistenia' ? ` · próxima ${Cob.ddmm(x.a.proxCobranca)}` : '';
  showToast(`✓ ${_ctEsc(x.a.nome.split(' ')[0])} pago em ${Cob.ddmm(data)}${prox}`, 'success', 6000, 'Desfazer', () => _cobVoltar(x.md, foto));
}

// ── Pausa do aluno (cobrança; o treino tem pausa própria) ────────────────────
function cobTogglePausa(id) {
  if (guardReadOnly()) return;
  const x = _cobAchar(id); if (!x) return;
  if (x.a.pausado || x.a.pausaProxMes) return cobRetomar(id);
  abrirPausa(id);
}

function abrirPausa(id) {
  if (guardReadOnly()) return;
  const x = _cobAchar(id); if (!x) return;
  const outros = Cob.servicosDaPessoa(x.md, x.a).filter(s => s.a.id !== id && !s.a.pausado && !s.a.pausaProxMes);
  openModal(`<div class="modal-handle"></div>
    <div class="modal-title">PAUSAR ${_ctEsc(x.a.nome.toUpperCase())}</div>
    <div style="font-size:12px;color:var(--text2);margin-bottom:12px;line-height:1.5">Pausa a cobrança do aluno. Ao retomar, os dias parados empurram a próxima cobrança. O treino tem pausa própria.${x.a.pago ? '<br><b>Este mês já foi pago</b>: a cobrança pausa a partir do mês que vem.' : ''}</div>
    <div class="form-row">
      <div class="form-group"><label class="form-label">Pausado desde</label><input id="pzDesde" type="date" value="${_cobHoje()}"></div>
      <div class="form-group"><label class="form-label">Volta prevista (opcional)</label><input id="pzAte" type="date"></div>
    </div>
    ${outros.length ? `<div class="form-group"><label class="form-label">Pausar também</label>${outros.map(s => `<label style="display:flex;gap:8px;align-items:center;font-size:13px;margin:4px 0"><input type="checkbox" class="pz-outro" value="${s.a.id}"> ${_ctTipoBadge(_cobCurto(s.tipo))} ${_ctEsc(s.a.nome)}</label>`).join('')}</div>` : ''}
    <div class="form-actions">
      <button class="btn btn-ghost" onclick="closeModal()">Cancelar</button>
      <button class="btn btn-primary" onclick="confirmarPausa('${id}')">⏸ Pausar</button>
    </div>`);
}

function confirmarPausa(id) {
  const md = getMonthData();
  const desde = document.getElementById('pzDesde')?.value;
  const ate = document.getElementById('pzAte')?.value || null;
  if (!Cob.ok(desde)) { showFieldError?.('pzDesde', 'Escolha a data'); return; }
  const ids = [id, ...[...document.querySelectorAll('.pz-outro:checked')].map(c => c.value)];
  const foto = _cobFoto(md);
  const nomes = [];
  for (const i of ids) {
    const x = _cobAchar(i, md); if (!x) continue;
    try { Cob.pausar(x.a, { desde, ate }); nomes.push(x.a.nome.split(' ')[0]); } catch (e) {}
  }
  closeModal();
  _cobRefazer();
  showToast(`⏸ ${_ctEsc(nomes.join(', '))} pausado${ate ? ` até ${Cob.ddmm(ate)}` : ''}`, 'success', 6000, 'Desfazer', () => _cobVoltar(md, foto));
}

function cobRetomar(id) {
  if (guardReadOnly()) return;
  const x = _cobAchar(id); if (!x) return;
  const foto = _cobFoto(x.md);
  try { Cob.retomar(x.a, { hoje: _cobHoje() }); } catch (e) { showToast(e.message, 'warning'); return; }
  _cobRefazer();
  const partes = [];
  if (Cob.ok(x.a.proxCobranca) && x.tipo !== 'calistenia') partes.push(`próxima cobrança ${Cob.ddmm(x.a.proxCobranca)}`);
  showToast(`▶ ${_ctEsc(x.a.nome.split(' ')[0])} retomado${partes.length ? ' · ' + partes.join(' · ') : ''}`, 'success', 6000, 'Desfazer', () => _cobVoltar(x.md, foto));
}

// ── Campos de plano nos modais de edição ────────────────────────────────────
function cobCamposPlano(a, tipo) {
  tipo = _cobT(tipo);
  const planos = tipo === 'calistenia' ? Cob.PLANOS.filter(p => ['mensal', 'parceria', 'cortesia'].includes(p.id)) : Cob.PLANOS;
  const plano = Cob.planoDe(a);
  const prox = Cob.ok(a.proxCobranca) ? a.proxCobranca : (Cob.dataDoAcerto(a.diaAcerto, monthKey()) || '');
  return `<hr style="border-color:var(--border);margin:14px 0">
    <div style="font-size:12px;color:var(--accent3);font-weight:500;margin-bottom:10px;text-transform:uppercase;letter-spacing:1px">Plano e cobrança</div>
    <div class="form-row">
      <div class="form-group"><label class="form-label">Plano</label><select id="cpPlano">${planos.map(p => `<option value="${p.id}" ${p.id === plano ? 'selected' : ''}>${p.label}</option>`).join('')}</select></div>
      ${tipo === 'calistenia' ? '' : `<div class="form-group"><label class="form-label">Valor do plano (R$)</label><input id="cpValor" type="number" inputmode="decimal" value="${Cob.valorDoPlano(a, tipo) || ''}" placeholder="por ciclo"></div>`}
    </div>
    ${tipo === 'presencial' ? `<div class="form-row">
      <div class="form-group"><label class="form-label">Aulas por semana</label><input id="cpAulasSem" type="number" inputmode="decimal" min="0" step="0.5" value="${a.aulasPorSemana || ''}" placeholder="ex.: 2"></div>
      <div class="form-group"><label class="form-label">Acerto estimado</label><div style="padding:9px 0;font-size:13px;color:var(--text2)">${_cobTxtEstimativa(a) || '—'}</div></div>
    </div>` : ''}
    <div class="form-row">
      ${tipo === 'calistenia' || Cob.ehPacote(a, tipo) ? '' : `<div class="form-group"><label class="form-label">Próxima cobrança</label><input id="cpProx" type="date" value="${prox}"></div>`}
      <div class="form-group"><label class="form-label">Conta padrão</label><select id="cpConta"><option value="pessoal" ${a.contaPadrao !== 'emp' ? 'selected' : ''}>Pessoal</option><option value="emp" ${a.contaPadrao === 'emp' ? 'selected' : ''}>Empresarial</option></select></div>
    </div>
    ${tipo === 'calistenia' ? '' : '<div style="font-size:11px;color:var(--text3);margin-top:-4px">A próxima cobrança avança sozinha a cada baixa. Parceria e cortesia ficam fora do previsto.</div>'}`;
}
/** Lê os campos do modal e grava no aluno. Retorna false se algo está errado */
function cobSalvarCamposPlano(a, tipo) {
  tipo = _cobT(tipo);
  const plano = document.getElementById('cpPlano')?.value;
  if (!plano) return true;
  const valorPlano = document.getElementById('cpValor') ? (parseFloat(document.getElementById('cpValor').value) || 0) : undefined;
  const prox = document.getElementById('cpProx') ? (document.getElementById('cpProx').value || null) : undefined;
  const contaPadrao = document.getElementById('cpConta')?.value;
  const aulasSem = document.getElementById('cpAulasSem');
  if (aulasSem) { const v = parseFloat(aulasSem.value); if (v > 0) a.aulasPorSemana = v; else delete a.aulasPorSemana; }
  Cob.definirPlano(a, tipo, { plano, valorPlano, proxCobranca: Cob.semCobranca({ plano }) ? null : prox, contaPadrao }, monthKey());
  if (tipo !== 'calistenia' && Cob.ok(a.proxCobranca)) a.diaAcerto = Cob.ddmm(a.proxCobranca);
  if (!a.pessoaId) a.pessoaId = uid();
  return true;
}

// ── Ficha do aluno: plano, outros serviços e histórico ──────────────────────
function cobFichaHtml(a, tipo) {
  tipo = _cobT(tipo);
  const st = cobStatus(a, tipo) || {};
  const md = getMonthData();
  const outros = Cob.servicosDaPessoa(md, a).filter(s => s.a.id !== a.id);
  const linha = (r, v) => `<div style="display:flex;justify-content:space-between;gap:8px;padding:3px 0"><span style="color:var(--text3)">${r}</span><span>${v}</span></div>`;
  return `<div style="background:var(--surface2);border:1px solid var(--border);border-radius:8px;padding:10px 12px;font-size:12px;margin-bottom:14px">
    ${linha('Plano', `${_ctEsc(cobPlanoLabel(a))}${Cob.valorDoPlano(a, tipo) > 0 && !Cob.semCobranca(a) ? ' · ' + fmt(Cob.valorDoPlano(a, tipo)) : ''}`)}
    ${linha('Cobrança', cobCelula(a, tipo))}
    ${Cob.ok(a.ultimoPagamento) ? linha('Último pagamento', Cob.ddmm(a.ultimoPagamento) + '/' + a.ultimoPagamento.slice(2, 4)) : ''}
    ${linha('Conta padrão', a.contaPadrao === 'emp' ? 'Empresarial' : a.contaPadrao === 'pessoal' ? 'Pessoal' : '—')}
    ${Cob.ehPacote(a, tipo) ? linha('Pacote', _cobTxtEstimativa(a)) : ''}
    ${tipo !== 'calistenia' && Cob.ok(a.proxAtt) ? linha('Atualização do treino', Cob.ddmm(a.proxAtt)) : ''}
    ${outros.length ? linha('Também faz', outros.map(s => `${_ctTipoBadge(_cobCurto(s.tipo))} ${cobCelula(s.a, s.tipo)}`).join(' ')) : ''}
    ${isReadOnly() ? '' : `<div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">
      <button class="btn btn-ghost btn-sm" onclick="closeModal();${tipo === 'calistenia' ? `editCali('${a.id}')` : `editValorPersonal('${a.id}')`}">✎ Plano</button>
      <button class="btn btn-ghost btn-sm" onclick="closeModal();cobTogglePausa('${a.id}')">${a.pausado || a.pausaProxMes ? '▶ Retomar' : '⏸ Pausar'}</button>
      ${!a.pago && st.k !== 'parceria' && st.k !== 'cortesia' ? `<button class="btn btn-ghost btn-sm" style="color:var(--green)" onclick="closeModal();abrirBaixa('${a.id}')">✓ Dar baixa</button>` : ''}
    </div>`}
    <div style="margin-top:10px;color:var(--text3);font-size:11px;text-transform:uppercase;letter-spacing:1px">Histórico</div>
    <div id="cob-hist" style="margin-top:4px;color:var(--text3)">Carregando…</div>
  </div>`;
}
async function cobFichaCarregar(a) {
  const meses = await cobTodosMeses();
  const el = document.getElementById('cob-hist'); if (!el) return;
  const h = Cob.historico(meses, a).slice(0, 12);
  if (!h.length) { el.textContent = 'Sem histórico.'; return; }
  const nomeMes = k => `${['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'][Number(k.slice(5)) - 1]}/${k.slice(2, 4)}`;
  el.innerHTML = h.map(r => `<div style="display:flex;justify-content:space-between;gap:8px;padding:2px 0;color:var(--text2)">
    <span>${nomeMes(r.mes)} ${_ctTipoBadge(_cobCurto(r.tipo))}</span>
    <span>${r.pausado ? 'pausado' : r.plano === 'parceria' || r.plano === 'cortesia' ? r.plano : r.valor > 0 ? `${fmt(r.valor)} · ${r.pago ? `pago${r.pagoEm ? ' ' + Cob.ddmm(r.pagoEm) : ''}${r.conta ? ' (' + r.conta + ')' : ''}` : '<span style="color:var(--red)">em aberto</span>'}` : r.pago ? 'em plano' : 'sem cobrança'}</span>
  </div>`).join('');
}

/** Todos os meses do Gestor (para histórico e conferência). Usa o cache e completa do Supabase */
let _cobMesesPromessa = null;
function cobTodosMeses(forcar) {
  if (_cobMesesPromessa && !forcar) return _cobMesesPromessa.then(() => ({ ...cachedData }));
  _cobMesesPromessa = (async () => {
    try {
      const res = await fetch(`${SUPABASE_URL}/rest/v1/gestor_data?month_key=gte.2000-01&month_key=lte.2999-12&select=month_key,data`, { headers: sbHeaders });
      if (res.ok) for (const r of await res.json()) if (/^\d{4}-\d{2}$/.test(r.month_key) && r.data && !cachedData[r.month_key]) cachedData[r.month_key] = r.data;
    } catch (e) {}
  })();
  return _cobMesesPromessa.then(() => ({ ...cachedData }));
}

// ── Aba Cobranças ───────────────────────────────────────────────────────────
function renderCobrancasContent(md) {
  const ro = isReadOnly();
  const q = (typeof _alunosSearch === 'string' ? _alunosSearch : '').toLowerCase().trim();
  const linhas = _cobLinhas(md).filter(l => !q || l.a.nome.toLowerCase().includes(q))
    .map(l => ({ ...l, st: cobStatus(l.a, l.tipo), valor: l.tipo === 'calistenia' ? (l.valorCalc ?? 0) : Number(l.a.valor || 0) }));
  const por = k => linhas.filter(l => l.st?.k === k);
  const atrasados = por('atrasado').sort((x, y) => y.st.dias - x.st.dias);
  const semana = por('vence').sort((x, y) => x.st.dias - y.st.dias);
  const depois = por('em_dia').sort((x, y) => x.st.prox.localeCompare(y.st.prox));
  const incompletos = por('incompleto');
  const emPlano = por('em_plano').sort((x, y) => x.st.prox.localeCompare(y.st.prox));
  const pausados = por('pausado');
  const semCob = linhas.filter(l => ['parceria', 'cortesia'].includes(l.st?.k));
  const pagos = por('pago');
  const soma = arr => arr.reduce((s, l) => s + (l.st?.valor || l.valor || 0), 0);
  const recebido = pagos.reduce((s, l) => s + l.valor, 0);
  const aReceber = soma([...atrasados, ...semana, ...depois]);

  const linha = (l, extra = '') => {
    const id = l.a.id;
    const tel = (l.a.telefone || '').replace(/\D/g, '');
    const valorTxt = ['atrasado', 'vence', 'em_dia', 'pago'].includes(l.st.k) ? `<span class="mono" style="color:${l.st.k === 'pago' ? 'var(--green)' : l.st.k === 'atrasado' ? 'var(--red)' : 'var(--text)'}">${fmt(l.st.k === 'pago' ? l.valor : (l.st.valor || l.valor))}</span>` : '';
    const sub = l.st.k === 'pago' ? `${_ctEsc(l.st.txt)}${l.a.contaPgto === 'emp' ? ' · empresarial' : ''}` : l.st.k === 'em_plano' ? `${_ctEsc(cobPlanoLabel(l.a))} · ${_ctEsc(l.st.txt)}${Cob.ok(l.a.proxAtt) ? ` · treino ${Cob.ddmm(l.a.proxAtt)}` : ''}` : _ctEsc(l.st.txt);
    return `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 14px;border-bottom:1px solid var(--border);font-size:13px">
      <div style="min-width:0">
        <div style="display:flex;align-items:center;gap:6px">${_ctTipoBadge(_cobCurto(l.tipo))}<span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer" onclick="abrirFichaAluno('${id}','${l.tipo}')">${_ctEsc(l.a.nome)}</span></div>
        <div style="font-size:11px;color:var(--text3);margin-top:2px">${sub}${extra}</div>
      </div>
      <div style="display:flex;align-items:center;gap:4px;flex-shrink:0">
        ${valorTxt}
        ${ro ? '' : `${['atrasado', 'vence'].includes(l.st.k) && tel ? _ctBtn('📩', `onclick="abrirCobranca('${id}')"`, 'Mensagem de cobrança pronta') : ''}
        ${['atrasado', 'vence', 'em_dia', 'em_plano', 'incompleto'].includes(l.st.k) ? _ctBtn('✓', `onclick="abrirBaixa('${id}')" style="color:var(--green)"`, 'Dar baixa') : ''}
        ${l.st.k === 'pago' ? _ctBtn('↩', `onclick="cobTogglePago('${id}')"`, 'Desfazer baixa') : ''}
        ${l.st.k === 'incompleto' ? _ctBtn('✎', `onclick="${l.tipo === 'calistenia' ? `editCali('${id}')` : `editValorPersonal('${id}')`}"`, 'Completar plano') : ''}
        ${l.st.k === 'pausado' ? _ctBtn('▶', `onclick="cobRetomar('${id}')"`, 'Retomar') : ''}`}
      </div>
    </div>`;
  };
  const bloco = (titulo, arr, { vazio = '', aberto = true, total = null, extra } = {}) => !arr.length && !vazio ? '' : `
    <details class="table-card" style="margin-bottom:12px" ${aberto ? 'open' : ''}>
      <summary class="table-header" style="cursor:pointer;list-style:none"><div class="table-title">${titulo} <span style="color:var(--text3);font-weight:400">(${arr.length})</span></div>${total !== null ? `<span class="mono" style="font-size:13px">${fmt(total)}</span>` : ''}</summary>
      ${arr.length ? arr.map(l => linha(l, extra ? extra(l) : '')).join('') : `<div style="padding:14px;color:var(--text3);font-size:12px">${vazio}</div>`}
    </details>`;

  // Em aberto no mês passado (ficou para trás quando o mês virou)
  const [py, pm] = monthKey().split('-').map(Number);
  const prevKey = pm === 1 ? `${py - 1}-12` : `${py}-${String(pm - 1).padStart(2, '0')}`;
  const prevMd = cachedData[prevKey];
  const abertoAnterior = prevMd ? _cobLinhas(prevMd).filter(l => !l.a.pago && !l.a.pausado && !Cob.semCobranca(l.a) && (l.tipo === 'calistenia' ? (l.valorCalc || 0) : Number(l.a.valor || 0)) > 0)
    .filter(l => !q || l.a.nome.toLowerCase().includes(q)) : [];
  const nomeMesAnt = ['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'][(pm + 10) % 12];
  const configurado = !!md._planosConfigurados;
  return `<div>
    ${ro ? '' : `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
      <button class="btn ${configurado ? 'btn-ghost' : 'btn-primary'} btn-sm" onclick="abrirConfigPlanos()">⚙ ${configurado ? 'Conferir planos' : 'Configurar planos dos alunos'}</button>
    </div>`}
    ${!configurado && !ro ? `<div class="notice" style="margin-bottom:12px">Os planos ainda não foram conferidos. Em "Configurar planos" o Gestor sugere o plano e a próxima cobrança de cada aluno a partir dos meses anteriores, e você confirma.</div>` : ''}
    <div class="stat-grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));margin-bottom:14px">
      <div class="stat-card"><div class="stat-label">Atrasado</div><div class="stat-value" style="color:var(--red);font-size:22px">${fmt(soma(atrasados))}</div><div class="stat-sub">${atrasados.length} aluno(s)</div></div>
      <div class="stat-card"><div class="stat-label">Vence em 7 dias</div><div class="stat-value" style="color:#f1c135;font-size:22px">${fmt(soma(semana))}</div><div class="stat-sub">${semana.length} aluno(s)</div></div>
      <div class="stat-card"><div class="stat-label">Falta receber no mês</div><div class="stat-value" style="font-size:22px">${fmt(aReceber)}</div></div>
      <div class="stat-card"><div class="stat-label">Recebido no mês</div><div class="stat-value" style="color:var(--green);font-size:22px">${fmt(recebido)}</div><div class="stat-sub">${pagos.length} pagamento(s)</div></div>
    </div>
    ${bloco('⚠ Atrasados', atrasados, { total: soma(atrasados) })}
    ${abertoAnterior.length ? `<div class="table-card" style="margin-bottom:12px">
      <div class="table-header"><div class="table-title">📌 Em aberto em ${nomeMesAnt} <span style="color:var(--text3);font-weight:400">(${abertoAnterior.length})</span></div><span class="mono" style="font-size:13px">${fmt(abertoAnterior.reduce((s, l) => s + (l.tipo === 'calistenia' ? (l.valorCalc || 0) : Number(l.a.valor || 0)), 0))}</span></div>
      ${abertoAnterior.map(l => `<div style="display:flex;justify-content:space-between;gap:8px;padding:8px 14px;border-bottom:1px solid var(--border);font-size:13px"><span>${_ctTipoBadge(_cobCurto(l.tipo))} ${_ctEsc(l.a.nome)}</span><span class="mono" style="color:var(--red)">${fmt(l.tipo === 'calistenia' ? l.valorCalc : l.a.valor)}</span></div>`).join('')}
      <div style="padding:8px 14px;font-size:11px;color:var(--text3)">Se já foi pago, abra ${nomeMesAnt} no seletor de mês e dê baixa lá.</div>
    </div>` : ''}
    ${bloco('📅 Vencem nos próximos 7 dias', semana, { total: soma(semana), vazio: 'Ninguém vence nos próximos 7 dias.' })}
    ${bloco('🧩 Dados incompletos', incompletos)}
    ${bloco('🗓 Ainda este mês', depois, { total: soma(depois), aberto: false })}
    ${bloco('📦 Em plano', emPlano, { aberto: false })}
    ${bloco('⏸ Pausados', pausados, { aberto: false })}
    ${bloco('🤝 Parceria e cortesia', semCob, { aberto: false })}
    ${bloco('✓ Pagos este mês', pagos, { total: recebido, aberto: false })}
  </div>`;
}

// ── Conferência dos planos (migração) ───────────────────────────────────────
let _cobSug = [];
async function abrirConfigPlanos() {
  if (guardReadOnly()) return;
  openModal(`<div class="modal-handle"></div><div class="modal-title">PLANOS DOS ALUNOS</div><div style="padding:20px;color:var(--text3)">Lendo os meses anteriores…</div>`);
  const meses = await cobTodosMeses();
  const mk = monthKey();
  meses[mk] = getMonthData();
  _cobSug = Cob.sugerirPlanos(meses, mk);
  const ordem = { falta: 0, chute: 1, deduzido: 2, cadastrado: 3 };
  const ordTipo = { online: 0, presencial: 1, calistenia: 2 };
  _cobSug.sort((x, y) => (ordTipo[x.tipo] - ordTipo[y.tipo]) || (ordem[x.certeza] - ordem[y.certeza]) || x.nome.localeCompare(y.nome));
  const md = getMonthData();
  const corCerteza = { falta: 'var(--red)', chute: '#ff9f43', deduzido: '#f1c135', cadastrado: 'var(--green)' };
  const txtCerteza = { falta: 'falta dado', chute: 'conferir', deduzido: 'deduzido', cadastrado: 'ok' };
  const linhas = _cobSug.map((s, i) => {
    const a = _cobAchar(s.id, md)?.a || {};
    const pausaSug = a.pausado || a.pausaProxMes;
    const planos = s.tipo === 'calistenia' ? Cob.PLANOS.filter(p => ['mensal', 'parceria', 'cortesia'].includes(p.id)) : Cob.PLANOS;
    return `<tr data-i="${i}" style="border-bottom:1px solid var(--border)">
      <td style="padding:6px 4px;font-size:12px;min-width:120px">${_ctTipoBadge(_cobCurto(s.tipo))} ${_ctEsc(s.nome)}
        <div style="font-size:10px;color:${corCerteza[s.certeza]}">${txtCerteza[s.certeza]}${s.notas.length ? ' · ' + _ctEsc(s.notas.join('; ')) : ''}</div></td>
      <td style="padding:4px"><select class="cfg-plano" style="font-size:12px;padding:4px">${planos.map(p => `<option value="${p.id}" ${p.id === s.plano ? 'selected' : ''}>${p.label}</option>`).join('')}</select></td>
      <td style="padding:4px"><input class="cfg-valor" type="number" inputmode="decimal" value="${s.valorPlano || ''}" style="width:80px;font-size:12px;padding:4px" ${s.tipo === 'calistenia' ? 'disabled' : ''}></td>
      <td style="padding:4px">${s.tipo === 'calistenia' ? `<span style="font-size:11px;color:var(--text3)">${_ctEsc(a.diaAcerto || '—')}</span>` : Cob.ehPacote(a, s.tipo) ? `<span style="font-size:11px;color:var(--text2)" title="Pacote: a data sai das aulas">${_ctEsc(_cobTxtEstimativa(a))}</span>` : `<input class="cfg-prox" type="date" value="${s.proxCobranca || ''}" style="font-size:12px;padding:4px">`}</td>
      <td style="padding:4px;text-align:center"><input class="cfg-pausa" type="checkbox" ${pausaSug ? 'checked' : ''} ${a.pausado || a.pausaProxMes ? 'disabled' : ''}></td>
    </tr>`;
  }).join('');
  openModal(`<div class="modal-handle"></div>
    <div class="modal-title">PLANOS DOS ALUNOS</div>
    <div style="font-size:12px;color:var(--text2);margin-bottom:10px;line-height:1.5">Sugestão a partir dos meses anteriores. Confira principalmente os marcados em vermelho e laranja. "Próxima cobrança" é a data do próximo pagamento; quem está dentro do plano fica sem valor neste mês. Nada é enviado aos alunos.</div>
    <div style="max-height:55vh;overflow:auto;border:1px solid var(--border);border-radius:8px">
      <table style="width:100%;border-collapse:collapse">
        <thead><tr style="font-size:10px;color:var(--text3);text-transform:uppercase;text-align:left"><th style="padding:6px 4px">Aluno</th><th>Plano</th><th>Valor</th><th>Próx. cobrança</th><th>Pausado</th></tr></thead>
        <tbody id="cfg-corpo">${linhas}</tbody>
      </table>
    </div>
    <div class="form-actions">
      <button class="btn btn-ghost" onclick="closeModal()">Cancelar</button>
      <button class="btn btn-primary" onclick="salvarConfigPlanos()">Gravar planos</button>
    </div>`);
  const modal = document.getElementById('modalContent');
  if (modal) modal.style.maxWidth = '760px';
}

function salvarConfigPlanos() {
  const md = getMonthData();
  const mk = monthKey();
  const hoje = _cobHoje();
  const foto = _cobFoto(md);
  let n = 0;
  for (const tr of document.querySelectorAll('#cfg-corpo tr')) {
    const s = _cobSug[Number(tr.dataset.i)]; if (!s) continue;
    const x = _cobAchar(s.id, md); if (!x) continue;
    const plano = tr.querySelector('.cfg-plano').value;
    const valorPlano = s.tipo === 'calistenia' ? undefined : (parseFloat(tr.querySelector('.cfg-valor').value) || 0);
    const prox = tr.querySelector('.cfg-prox') ? (tr.querySelector('.cfg-prox').value || null) : undefined;
    Cob.definirPlano(x.a, x.tipo, { plano, valorPlano, proxCobranca: Cob.semCobranca({ plano }) ? null : prox, ultimoPagamento: s.ultimoPagamento }, mk);
    if (x.tipo !== 'calistenia' && Cob.ok(x.a.proxCobranca)) x.a.diaAcerto = Cob.ddmm(x.a.proxCobranca);
    const pausa = tr.querySelector('.cfg-pausa');
    if (pausa?.checked && !pausa.disabled) {
      const desde = hoje;
      try { Cob.pausar(x.a, { desde }); } catch (e) {}
    }
    n++;
  }
  Cob.unificarPessoas(md, uid);
  md._planosConfigurados = hoje;
  closeModal();
  _cobRefazer();
  showToast(`Planos de ${n} aluno(s) gravados`, 'success', 8000, 'Desfazer', () => { delete md._planosConfigurados; _cobVoltar(md, foto); });
}
