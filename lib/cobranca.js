/**
 * Gestor Caldas — regras de cobrança (plano, próxima cobrança, status, pagar, pausar).
 * Arquivo único usado pelo site (<script src="/lib/cobranca.js">) e pelo servidor
 * (import '../lib/cobranca.js' → globalThis.Cob). Funções puras: recebem a linha do aluno
 * do mês e mexem só nela.
 *
 * Campos novos na linha do aluno (todas as modalidades):
 *   pessoaId        mesma pessoa em todos os meses e modalidades
 *   plano           mensal | trimestral | semestral | anual | parceria | cortesia
 *   valorPlano      valor cobrado a cada ciclo (o "valor" do mês vira 0 quando está dentro do plano)
 *   proxCobranca    YYYY-MM-DD da próxima cobrança. Avança um ciclo a cada pagamento
 *   ultimoPagamento YYYY-MM-DD
 *   pagoEm          YYYY-MM-DD do pagamento deste mês (tsPago e contaPgto continuam como antes)
 *   contaPadrao     'pessoal' | 'emp'
 *   pausadoDesde, pausadoAte (opcional), pausaProxMes (pausa pedida com o mês já pago)
 *   A pausa do aluno é da cobrança; a pausa do treino (treinoPausado) continua separada.
 */
(function (root) {
  const DIA = 86400000;
  const CICLOS = { mensal: 1, trimestral: 3, semestral: 6, anual: 12, parceria: 0, cortesia: 0 };
  const SEM_COBRANCA = ['parceria', 'cortesia'];
  const PLANOS = [
    { id: 'mensal', label: 'Mensal' },
    { id: 'trimestral', label: 'Trimestral' },
    { id: 'semestral', label: 'Semestral' },
    { id: 'anual', label: 'Anual' },
    { id: 'parceria', label: 'Parceria' },
    { id: 'cortesia', label: 'Cortesia' },
  ];
  const JANELA = 7; // "vence em N dias" a partir de 7 dias antes

  const RE_ISO = /^\d{4}-\d{2}-\d{2}$/;
  const ok = iso => RE_ISO.test(iso || '') && !Number.isNaN(Date.parse(iso));
  const p2 = n => String(n).padStart(2, '0');
  const iso = (y, m, d) => `${y}-${p2(m)}-${p2(d)}`; // m 1-12
  const diasNoMes = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  const diasEntre = (de, ate) => Math.round((Date.parse(ate) - Date.parse(de)) / DIA);
  const maisDias = (d, n) => new Date(Date.parse(d) + n * DIA).toISOString().slice(0, 10);
  const fimMes = mes => { const [y, m] = mes.split('-').map(Number); return iso(y, m, diasNoMes(y, m)); };
  const ddmm = d => (ok(d) ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : '');
  const sem = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

  /** Soma meses mantendo o dia (31/01 + 1 mês = 28/02) */
  function maisMeses(d, n) {
    const [y, m, dd] = d.split('-').map(Number);
    const t = (m - 1) + n, ny = y + Math.floor(t / 12), nm = ((t % 12) + 12) % 12 + 1;
    return iso(ny, nm, Math.min(dd, diasNoMes(ny, nm)));
  }

  /** Dia fixo de "Dia 10" / "10" */
  function diaFixo(txt) {
    const m = String(txt || '').trim().match(/^(?:dia\s*)?(\d{1,2})$/i);
    const n = m ? Number(m[1]) : NaN;
    return n >= 1 && n <= 31 ? n : null;
  }

  /** Data de "06/12", "06/12/26" ou "06/12/2026", no ano mais próximo do mês de referência */
  function dataTexto(txt, mes) {
    const m = String(txt || '').trim().match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
    if (!m) return null;
    const d = Number(m[1]), mm = Number(m[2]);
    if (mm < 1 || mm > 12 || d < 1 || d > 31) return null;
    let y;
    if (m[3]) y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    else {
      const [ry, rm] = mes.split('-').map(Number);
      y = ry;
      if (mm - rm > 6) y--; else if (rm - mm > 6) y++;
    }
    return iso(y, mm, Math.min(d, diasNoMes(y, mm)));
  }

  /** Data do texto antigo "Dia 10" ou "06/12" dentro do mês */
  function dataDoAcerto(txt, mes) {
    const d = diaFixo(txt);
    if (d) { const [y, m] = mes.split('-').map(Number); return iso(y, m, Math.min(d, diasNoMes(y, m))); }
    return dataTexto(txt, mes);
  }

  function planoDe(a) {
    const p = String(a?.plano || '').toLowerCase();
    return p in CICLOS ? p : 'mensal';
  }
  const cicloDe = a => CICLOS[planoDe(a)];
  const semCobranca = a => SEM_COBRANCA.includes(planoDe(a));
  const valorDe = (a, tipo) => {
    if (tipo !== 'calistenia') return Number(a.valor || 0);
    const vf = Number(a.valorFinal);
    // família: o site calcula o valor na hora e grava valorFinal 0; estima pelo valor base com o desconto
    if (a.familiaId && !(vf > 0)) return Math.round(Number(a.valorBase || 0) * (1 - (Number(a.familiaDesconto) || 0) / 100));
    return Number(a.valorFinal ?? a.valorBase ?? a.valor ?? 0);
  };
  const valorDoPlano = (a, tipo) => {
    const v = Number(a.valorPlano);
    if (v > 0) return v;
    if (tipo === 'calistenia') return Number(a.valorBase ?? a.valor ?? 0);
    return Number(a.valor || 0);
  };

  /** Próxima cobrança: o campo novo; sem ele, o texto antigo dentro do mês */
  function proxDe(a, mes) {
    if (ok(a?.proxCobranca)) return a.proxCobranca;
    return dataDoAcerto(a?.diaAcerto, mes);
  }

  // ── Presencial em pacote: o aluno paga quando as aulas acabam ──────────────
  const ehPacote = (a, tipo) => tipo === 'presencial' && a?.tipoPres === 'pacote' && Number(a.pacoteAulas) > 0;

  /**
   * Estimativa de quando o pacote acaba (= dia do acerto).
   * Ritmo: média de dias entre as últimas aulas registradas (3+ aulas); sem isso, "aulasPorSemana" do cadastro.
   * Retorna { total, usadas, restantes, diasPorAula, fonte, ultimaAula, fim } ou null.
   */
  function estimativaPacote(a, tipo, hoje) {
    if (!ehPacote(a, tipo)) return null;
    const total = Number(a.pacoteAulas);
    const datas = [...new Set((a.aulasDatas || []).filter(ok))].sort();
    const usadas = datas.length;
    const restantes = Math.max(0, total - usadas);
    const ultimaAula = datas[datas.length - 1] || null;
    let diasPorAula = null, fonte = null;
    if (datas.length >= 3) {
      const ult = datas.slice(-9);
      diasPorAula = diasEntre(ult[0], ult[ult.length - 1]) / (ult.length - 1);
      fonte = 'ritmo';
    }
    if ((!diasPorAula || diasPorAula <= 0) && Number(a.aulasPorSemana) > 0) { diasPorAula = 7 / Number(a.aulasPorSemana); fonte = 'cadastro'; }
    if (diasPorAula) diasPorAula = Math.min(14, Math.max(1, diasPorAula));
    let fim = null;
    if (restantes === 0) fim = ultimaAula || hoje;
    else if (diasPorAula) {
      fim = ultimaAula ? maisDias(ultimaAula, Math.round(restantes * diasPorAula)) : null;
      if (!fim || fim < hoje) fim = maisDias(hoje, Math.round((restantes - 1) * diasPorAula));
    }
    // data de acerto informada à mão no cadastro manda sobre a estimativa
    if (ok(a.acertoManual)) return { total, usadas, restantes, diasPorAula: diasPorAula ? Math.round(diasPorAula * 10) / 10 : null, fonte: 'manual', ultimaAula, fim: a.acertoManual, manual: true };
    return { total, usadas, restantes, diasPorAula: diasPorAula ? Math.round(diasPorAula * 10) / 10 : null, fonte, ultimaAula, fim };
  }

  /**
   * Situação de cobrança da linha no mês.
   * k: pausado | parceria | cortesia | pago | em_plano | atrasado | vence | em_dia | incompleto
   * cobrar: entra na lista de quem cobrar
   */
  function status(a, tipo, { hoje, mes }) {
    if (!a) return null;
    const plano = planoDe(a);
    if (a.pausado) {
      const ate = ok(a.pausadoAte) ? a.pausadoAte : null;
      return { k: 'pausado', txt: `Pausado${ok(a.pausadoDesde) ? ' desde ' + ddmm(a.pausadoDesde) : ''}${ate ? ' até ' + ddmm(ate) : ''}`, curto: 'Pausado', ate, cobrar: false };
    }
    if (SEM_COBRANCA.includes(plano)) return { k: plano, txt: plano === 'parceria' ? 'Parceria (sem cobrança)' : 'Cortesia (sem cobrança)', curto: plano === 'parceria' ? 'Parceria' : 'Cortesia', cobrar: false };
    const est = estimativaPacote(a, tipo, hoje);
    const prox = est ? est.fim : proxDe(a, mes);
    const valor = valorDe(a, tipo);
    // pago vale sempre, menos o marcador antigo "pago R$0" de quem está dentro do plano
    if (a.pago && (valor > 0 || !(prox && prox > fimMes(mes)))) {
      if (est) return { k: 'pago', txt: `Pago${ok(a.pagoEm) ? ' em ' + ddmm(a.pagoEm) : ''} · pacote novo: ${est.restantes} de ${est.total} aulas${est.fim ? `, acaba ~${ddmm(est.fim)}` : ''}`, curto: 'Pago', prox: est.fim, est, cobrar: false };
      return { k: 'pago', txt: `Pago${ok(a.pagoEm) ? ' em ' + ddmm(a.pagoEm) : ''}${ok(a.proxCobranca) ? ' · próxima ' + ddmm(a.proxCobranca) : ''}`, curto: 'Pago', prox: ok(a.proxCobranca) ? a.proxCobranca : null, cobrar: false };
    }
    if (est) {
      if (!est.fim) return { k: 'incompleto', txt: `Pacote: ${est.restantes} de ${est.total} aulas; sem ritmo para estimar (informe aulas por semana)`, curto: `${est.restantes} aulas`, est, cobrar: false };
      const dias = diasEntre(hoje, est.fim);
      const valorCobrar = valor > 0 ? valor : valorDoPlano(a, tipo);
      if (est.manual) {
        const txtM = `Acerto ${ddmm(est.fim)} (data manual) · ${est.restantes} de ${est.total} aulas`;
        if (dias < 0) return { k: 'atrasado', dias: -dias, prox: est.fim, valor: valorCobrar, est, txt: `Acerto era ${ddmm(est.fim)} (${-dias} dia${dias === -1 ? '' : 's'}) · data manual`, curto: `Atrasado ${-dias}d`, cobrar: true };
        if (dias <= JANELA) return { k: 'vence', dias, prox: est.fim, valor: valorCobrar, est, txt: txtM, curto: dias === 0 ? 'Acerto hoje' : `Acerto ${ddmm(est.fim)}`, cobrar: true };
        return { k: 'em_dia', dias, prox: est.fim, valor: valorCobrar, est, txt: txtM, curto: ddmm(est.fim), cobrar: false };
      }
      if (est.restantes === 0) {
        if (dias < 0) return { k: 'atrasado', dias: -dias, prox: est.fim, valor: valorCobrar, est, txt: `Aulas acabaram em ${ddmm(est.fim)} (${-dias} dia${dias === -1 ? '' : 's'})`, curto: `Acabou ${ddmm(est.fim)}`, cobrar: true };
        return { k: 'vence', dias: 0, prox: est.fim, valor: valorCobrar, est, txt: 'Última aula hoje: acertar o pacote', curto: 'Acerto hoje', cobrar: true };
      }
      const resto = `${est.restantes} aula${est.restantes === 1 ? '' : 's'}`;
      if (dias <= JANELA) return { k: 'vence', dias, prox: est.fim, valor: valorCobrar, est, txt: `Falta${est.restantes === 1 ? '' : 'm'} ${resto}, acerto ~${ddmm(est.fim)}`, curto: `Acerto ~${ddmm(est.fim)}`, cobrar: true };
      return { k: 'em_dia', dias, prox: est.fim, valor: valorCobrar, est, txt: `Falta${est.restantes === 1 ? '' : 'm'} ${resto}, acerto ~${ddmm(est.fim)}`, curto: `~${ddmm(est.fim)} (${est.restantes})`, cobrar: false };
    }
    if (tipo !== 'calistenia' && valor === 0 && prox && prox > fimMes(mes)) {
      return { k: 'em_plano', txt: `Em plano até ${ddmm(prox)}`, curto: `Plano até ${ddmm(prox)}`, prox, cobrar: false };
    }
    if (!prox) return { k: 'incompleto', txt: 'Sem data de cobrança', curto: 'Sem data', cobrar: false };
    if (valorDoPlano(a, tipo) <= 0) return { k: 'incompleto', txt: 'Sem valor de plano', curto: 'Sem valor', prox, cobrar: false };
    const dias = diasEntre(hoje, prox);
    const valorCobrar = valor > 0 ? valor : valorDoPlano(a, tipo);
    if (dias < 0) return { k: 'atrasado', dias: -dias, prox, valor: valorCobrar, txt: `Atrasado ${-dias} dia${dias === -1 ? '' : 's'} (${ddmm(prox)})`, curto: `Atrasado ${-dias}d`, cobrar: true };
    if (dias <= JANELA) return { k: 'vence', dias, prox, valor: valorCobrar, txt: dias === 0 ? 'Vence hoje' : `Vence em ${dias} dia${dias === 1 ? '' : 's'} (${ddmm(prox)})`, curto: dias === 0 ? 'Vence hoje' : `Vence ${ddmm(prox)}`, cobrar: true };
    return { k: 'em_dia', dias, prox, valor: valorCobrar, txt: `Vence em ${ddmm(prox)}`, curto: ddmm(prox), cobrar: false };
  }

  /** Conta como pendente no mês (o que falta receber) */
  const pendente = (a, tipo, ctx) => ['atrasado', 'vence', 'em_dia', 'incompleto'].includes(status(a, tipo, ctx)?.k) && valorDe(a, tipo) > 0;

  /** Dá baixa: marca pago com data e conta e avança a próxima cobrança um ciclo. Guarda o antes para desfazer */
  function pagar(a, tipo, { data, conta, valor, mes }) {
    if (!ok(data)) throw new Error('data deve ser YYYY-MM-DD');
    a._antesPgto = {
      valor: a.valor ?? null, proxCobranca: a.proxCobranca ?? null, ultimoPagamento: a.ultimoPagamento ?? null, diaAcerto: a.diaAcerto ?? null,
      ...(ehPacote(a, tipo) ? { aulasDatas: [...(a.aulasDatas || [])], pacoteAnterior: a.pacoteAnterior ?? null, acertoManual: a.acertoManual ?? null } : {}),
    };
    if (valor != null && Number(valor) > 0 && tipo !== 'calistenia') a.valor = Number(valor);
    if (tipo !== 'calistenia' && !(Number(a.valor) > 0) && valorDoPlano(a, tipo) > 0) a.valor = valorDoPlano(a, tipo);
    a.pago = true;
    a.tsPago = Date.parse(data + 'T12:00:00-03:00');
    a.pagoEm = data;
    a.contaPgto = conta === 'emp' ? 'emp' : 'pessoal';
    a.ultimoPagamento = data;
    if (ehPacote(a, tipo)) {
      // pacote novo: as aulas até o dia do pagamento são do pacote que acabou
      const datas = (a.aulasDatas || []).filter(ok);
      a.pacoteAnterior = { pagoEm: data, aulas: datas.filter(d => d <= data).sort() };
      a.aulasDatas = datas.filter(d => d > data);
      delete a.acertoManual; // pacote novo volta para a estimativa
      return a;
    }
    const ciclo = cicloDe(a);
    const base = proxDe(a, mes || data.slice(0, 7)) || data;
    if (ciclo > 0 && tipo !== 'calistenia') { a.proxCobranca = maisMeses(base, ciclo); a.diaAcerto = ddmm(a.proxCobranca); }
    return a;
  }

  /** Desfaz a baixa deste mês */
  function despagar(a) {
    const antes = a._antesPgto;
    a.pago = false;
    delete a.tsPago; delete a.pagoEm; delete a.contaPgto;
    if (antes) {
      if (antes.valor !== null) a.valor = antes.valor;
      if (antes.proxCobranca) a.proxCobranca = antes.proxCobranca; else delete a.proxCobranca;
      if (antes.ultimoPagamento) a.ultimoPagamento = antes.ultimoPagamento; else delete a.ultimoPagamento;
      if (antes.diaAcerto !== undefined && antes.diaAcerto !== null) a.diaAcerto = antes.diaAcerto;
      if (antes.aulasDatas) {
        // volta as aulas do pacote anterior e mantém as registradas depois da baixa
        const depois = (a.aulasDatas || []).filter(d => !antes.aulasDatas.includes(d));
        a.aulasDatas = [...antes.aulasDatas, ...depois];
        if (antes.pacoteAnterior) a.pacoteAnterior = antes.pacoteAnterior; else delete a.pacoteAnterior;
        if (antes.acertoManual) a.acertoManual = antes.acertoManual;
      }
      delete a._antesPgto;
    }
    return a;
  }

  /**
   * Pausa o aluno (cobrança). Não mexe no treino: a pausa do treino é separada (treinoPausado).
   * Se o mês já foi pago, a cobrança pausa a partir do mês seguinte.
   */
  function pausar(a, { desde, ate } = {}) {
    if (!ok(desde)) throw new Error('desde deve ser YYYY-MM-DD');
    if (a.pausado || a.pausaProxMes) throw new Error(`${a.nome} já está pausado`);
    if (a.pago) a.pausaProxMes = true; else a.pausado = true;
    a.pausadoDesde = desde;
    if (ok(ate)) a.pausadoAte = ate; else delete a.pausadoAte;
    return a;
  }

  /** Retoma: os dias pausados empurram a próxima cobrança (se ela ainda não tinha vencido quando pausou) */
  function retomar(a, { hoje }) {
    if (!a.pausado && !a.pausaProxMes) throw new Error(`${a.nome} não está pausado`);
    const desde = ok(a.pausadoDesde) ? a.pausadoDesde : hoje;
    const dias = Math.max(0, diasEntre(desde, hoje));
    if (ok(a.proxCobranca) && a.proxCobranca >= desde && dias > 0) { a.proxCobranca = maisDias(a.proxCobranca, dias); a.diaAcerto = ddmm(a.proxCobranca); }
    a.pausado = false;
    delete a.pausaProxMes; delete a.pausadoDesde; delete a.pausadoAte;
    return { dias };
  }

  /**
   * Linha do mês novo a partir da linha do mês anterior.
   * Online e presencial com plano: valor = valor do plano se a cobrança cai neste mês (ou já venceu),
   * 0 se está dentro do plano. Parceria/cortesia: 0.
   */
  function linhaMesNovo(prev, tipo, mes) {
    const a = { ...prev, pago: false };
    delete a.tsPago; delete a.pagoEm; delete a.contaPgto; delete a._antesPgto;
    if (a.pausaProxMes) { a.pausado = true; delete a.pausaProxMes; }
    if (tipo === 'calistenia') return a;
    if (semCobranca(a)) { a.valor = 0; return a; }
    if (tipo !== 'online') return a; // presencial: valor do mês continua manual (aulas)
    if (!ok(a.proxCobranca)) return a; // sem plano cadastrado: igual a antes
    const vp = valorDoPlano(prev, tipo);
    if (vp > 0) a.valorPlano = vp;
    if (a.pausado) return a;
    a.valor = a.proxCobranca > fimMes(mes) ? 0 : (vp || a.valor || 0);
    return a;
  }

  /** Define o plano (cadastro/migração). Recalcula o valor do mês */
  function definirPlano(a, tipo, { plano, valorPlano, proxCobranca, contaPadrao, ultimoPagamento }, mes) {
    if (plano != null) {
      if (!(plano in CICLOS)) throw new Error(`plano deve ser: ${Object.keys(CICLOS).join(', ')}`);
      a.plano = plano;
    }
    if (valorPlano != null) a.valorPlano = Number(valorPlano) || 0;
    if (proxCobranca !== undefined) {
      if (proxCobranca && !ok(proxCobranca)) throw new Error('proxCobranca deve ser YYYY-MM-DD');
      if (proxCobranca) a.proxCobranca = proxCobranca; else delete a.proxCobranca;
    }
    if (contaPadrao) a.contaPadrao = contaPadrao === 'emp' ? 'emp' : 'pessoal';
    if (ultimoPagamento && ok(ultimoPagamento)) a.ultimoPagamento = ultimoPagamento;
    if (tipo === 'calistenia') { if (a.valorPlano > 0) { a.valorBase = a.valorPlano; } return a; }
    // "pago com R$ 0" era o jeito antigo de marcar quem estava dentro do plano: não é pagamento
    if (a.pago && !(Number(a.valor) > 0)) { a.pago = false; delete a.tsPago; delete a.contaPgto; delete a.pagoEm; }
    if (semCobranca(a)) { if (!a.pago) a.valor = 0; return a; }
    if (tipo !== 'online') return a; // presencial: valor do mês continua manual (aulas)
    if (!a.pago && ok(a.proxCobranca) && mes) a.valor = a.proxCobranca > fimMes(mes) ? 0 : (a.valorPlano || a.valor || 0);
    return a;
  }

  // ── Migração: deduz plano e próxima cobrança do histórico ──────────────────
  const TIPOS = { calistenia: md => md?.calistenia || [], online: md => md?.personal?.online || [], presencial: md => md?.personal?.presencial || [] };

  /**
   * Sugestão de plano para cada aluno do mês, olhando os meses anteriores.
   * meses: { 'YYYY-MM': md } (inclui o mês atual). Retorna lista com o que deduziu e o grau de certeza.
   */
  function sugerirPlanos(meses, mes) {
    const chaves = Object.keys(meses).filter(k => /^\d{4}-\d{2}$/.test(k) && k <= mes).sort();
    const md = meses[mes];
    const out = [];
    for (const tipo of Object.keys(TIPOS)) {
      for (const a of TIPOS[tipo](md)) {
        if (!a?.nome) continue;
        const nome = sem(a.nome);
        // histórico da mesma pessoa na mesma modalidade, do mais antigo ao mês atual
        const hist = chaves.map(k => ({ k, a: TIPOS[tipo](meses[k]).find(x => x.pessoaId && x.pessoaId === a.pessoaId || sem(x.nome) === nome) })).filter(x => x.a);
        const cobrados = hist.filter(x => valorDe(x.a, tipo) > 0 && !x.a.pausado);
        const notas = [];
        let chuteCiclo = false;
        let plano = String(a.plano || '').toLowerCase();
        if (!(plano in CICLOS)) plano = '';
        // ciclo pelo intervalo entre meses cobrados (online)
        if (!plano) {
          if (tipo === 'online' && cobrados.length >= 2) {
            const ms = cobrados.map(x => { const [y, m] = x.k.split('-').map(Number); return y * 12 + m; });
            const gaps = ms.slice(1).map((v, i) => v - ms[i]).filter(g => g > 0);
            const g = gaps.length ? gaps[gaps.length - 1] : 1;
            plano = g >= 12 ? 'anual' : g >= 6 ? 'semestral' : g >= 3 ? 'trimestral' : 'mensal';
            notas.push(`ciclo deduzido (${g} ${g === 1 ? 'mês' : 'meses'} entre cobranças)`);
          } else if (tipo === 'online' && cobrados.length === 1) {
            plano = valorDe(cobrados[0].a, tipo) >= 300 ? 'trimestral' : 'mensal';
            chuteCiclo = true;
            notas.push(`só uma cobrança no histórico: ${plano} pelo valor, conferir`);
          } else plano = 'mensal';
        }
        const ultCobrado = cobrados[cobrados.length - 1];
        let valorPlano = Number(a.valorPlano) > 0 ? Number(a.valorPlano) : (ultCobrado ? valorDe(ultCobrado.a, tipo) : 0);
        if (tipo === 'calistenia') valorPlano = Number(a.valorBase ?? a.valor ?? 0);
        let prox = ok(a.proxCobranca) ? a.proxCobranca : null;
        let certeza = prox ? 'cadastrado' : 'deduzido';
        if (!prox && !SEM_COBRANCA.includes(plano)) {
          const v = valorDe(a, tipo);
          const dataEscrita = dataTexto(a.diaAcerto, mes);   // "27/01": no online é a data da próxima renovação
          const diaFx = diaFixo(a.diaAcerto);
          const ciclo = CICLOS[plano] || 1;
          if (dataEscrita) {
            let d = dataEscrita;
            // renovação é para frente: data muito no passado é do ano que vem
            if (d < maisDias(`${mes}-01`, -60)) d = maisMeses(d, 12);
            if (a.pago && v > 0 && d <= fimMes(mes)) { prox = maisMeses(d, ciclo); notas.push(`renovação ${a.diaAcerto} já paga; próxima = + ciclo`); }
            else { prox = d; notas.push(`data de renovação do Gestor (${a.diaAcerto})`); }
          } else if (diaFx && (v > 0 || tipo !== 'online')) {
            const d = dataDoAcerto(a.diaAcerto, mes);
            prox = a.pago && v > 0 ? maisMeses(d, ciclo) : d;
            notas.push(a.pago && v > 0 ? `pago neste mês (${a.diaAcerto}); próxima = + ciclo` : `cobrança deste mês (${a.diaAcerto})`);
          } else if (ultCobrado) {
            const base = dataTexto(ultCobrado.a.diaAcerto, ultCobrado.k) || dataDoAcerto(ultCobrado.a.diaAcerto, ultCobrado.k) || `${ultCobrado.k}-${p2(diaFx || 10)}`;
            prox = base;
            while (prox < `${mes}-01` && ciclo > 0) prox = maisMeses(prox, ciclo);
            notas.push(`última cobrança em ${ultCobrado.k.slice(5)}/${ultCobrado.k.slice(0, 4)} (${ultCobrado.a.diaAcerto || 'sem dia'})`);
            certeza = 'chute';
          } else { certeza = 'falta'; notas.push('sem histórico de cobrança'); }
        }
        if (chuteCiclo && certeza === 'deduzido') certeza = 'chute';
        if (SEM_COBRANCA.includes(plano)) { prox = null; certeza = 'cadastrado'; }
        if (v0(a, tipo) && a.pago && !SEM_COBRANCA.includes(plano)) notas.push('marcado como pago com R$ 0 (em plano)');
        const pagos = hist.filter(x => x.a.pago && valorDe(x.a, tipo) > 0);
        const ult = pagos[pagos.length - 1];
        const ultimoPagamento = ok(a.ultimoPagamento) ? a.ultimoPagamento
          : ult ? (ok(ult.a.pagoEm) ? ult.a.pagoEm : ult.a.tsPago ? new Date(ult.a.tsPago - 3 * 3600000).toISOString().slice(0, 10) : null) : null;
        out.push({ id: a.id, tipo, nome: a.nome, plano, valorPlano, proxCobranca: prox, ultimoPagamento, certeza, notas, pausado: !!a.pausado });
      }
    }
    return out;
  }
  const v0 = (a, tipo) => valorDe(a, tipo) === 0;

  /** Pessoas iguais em modalidades diferentes (mesmo nome sem acento) → mesmo pessoaId */
  function unificarPessoas(md, novoId) {
    const porNome = {};
    for (const tipo of Object.keys(TIPOS)) for (const a of TIPOS[tipo](md)) {
      if (!a?.nome) continue;
      const n = sem(a.nome);
      if (a.pessoaId) porNome[n] = porNome[n] || a.pessoaId;
    }
    let mudou = 0;
    for (const tipo of Object.keys(TIPOS)) for (const a of TIPOS[tipo](md)) {
      if (!a?.nome || a.pessoaId) continue;
      const n = sem(a.nome);
      a.pessoaId = porNome[n] = porNome[n] || novoId();
      mudou++;
    }
    return mudou;
  }

  /** Todas as linhas da mesma pessoa no mês (outras modalidades) */
  function servicosDaPessoa(md, a) {
    const r = [];
    for (const tipo of Object.keys(TIPOS)) for (const x of TIPOS[tipo](md)) {
      if (x && (a.pessoaId ? x.pessoaId === a.pessoaId : sem(x.nome) === sem(a.nome))) r.push({ tipo, a: x });
    }
    return r;
  }

  /** Histórico da pessoa nos meses (mais recente primeiro) */
  function historico(meses, a) {
    const out = [];
    for (const k of Object.keys(meses).filter(k => /^\d{4}-\d{2}$/.test(k)).sort().reverse()) {
      for (const s of servicosDaPessoa(meses[k], a)) {
        const x = s.a;
        out.push({
          mes: k, tipo: s.tipo, valor: valorDe(x, s.tipo), pago: !!x.pago,
          pagoEm: ok(x.pagoEm) ? x.pagoEm : x.pago && x.tsPago ? new Date(x.tsPago - 3 * 3600000).toISOString().slice(0, 10) : null,
          conta: x.pago ? (x.contaPgto === 'emp' ? 'empresarial' : 'pessoal') : null,
          pausado: !!x.pausado, plano: planoDe(x),
        });
      }
    }
    return out;
  }

  /** Mensagem de cobrança na voz do Thiago (mesma do botão de WhatsApp) */
  function mensagemCobranca(a, tipo, ctx) {
    const st = status(a, tipo, ctx) || {};
    const nome = String(a.nome || '').trim().split(' ')[0];
    const valor = st.valor || valorDoPlano(a, tipo);
    const vTxt = valor ? `R$ ${Number(valor).toFixed(2).replace('.', ',').replace(/,00$/, '')}` : '';
    const quando = st.k === 'atrasado' ? `venceu dia ${ddmm(st.prox)}` : st.dias === 0 ? 'vence hoje' : st.prox ? `vence dia ${ddmm(st.prox)}` : 'vence em breve';
    const servico = tipo === 'online' ? 'da consultoria' : tipo === 'presencial' ? 'do personal' : 'da calistenia';
    return `Oiee ${nome}!!\nPassando pra lembrar que sua mensalidade ${servico}${vTxt ? ` (${vTxt})` : ''} ${quando}.`
      + (tipo === 'online' ? ' Por favor lembrar de refazer as fotos de avaliação e anexar no aplicativo.' : '')
      + '\nEm pagamento por pix, a chave é 14997115664, ou caso prefira cartão de crédito é só me falar que eu gero o link de pagamento (só sofre um pequeno aumento pela taxa do cartão)';
  }

  const Cob = {
    PLANOS, CICLOS, JANELA, TIPOS,
    ok, ddmm, sem, maisMeses, maisDias, diasEntre, fimMes, diaFixo, dataTexto, dataDoAcerto,
    planoDe, cicloDe, semCobranca, valorDe, valorDoPlano, proxDe, status, pendente, ehPacote, estimativaPacote,
    pagar, despagar, pausar, retomar, linhaMesNovo, definirPlano,
    sugerirPlanos, unificarPessoas, servicosDaPessoa, historico, mensagemCobranca,
  };
  root.Cob = Cob;
})(typeof window !== 'undefined' ? window : globalThis);
