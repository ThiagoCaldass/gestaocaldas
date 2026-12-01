/**
 * Gestor Caldas — ferramentas de COBRANÇA (MCP): próximas cobranças e atrasados, histórico do aluno,
 * plano do aluno, pausa da cobrança e mensagem de cobrança pronta.
 * As regras vêm de lib/cobranca.js (as mesmas do site). aluno_definir_plano e pausar/retomar_cobranca gravam (com desfazer).
 * Baixa de pagamento: fin_aluno_pago. A pausa do treino (treino_pausar) é separada.
 */

import { fetchData, saveUndo, hojeBR, monthKey, uid } from './_tools.js';
import { salvarMes, ErroEscrita } from './_escrita.js';
import { acharAlunoFin } from './_financeiro.js';
import '../lib/cobranca.js';

const Cob = globalThis.Cob;
const U = () => process.env.SUPABASE_URL, K = () => process.env.SUPABASE_KEY;
const RE_MES = /^\d{4}-\d{2}$/;
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;

const TIPOS = ['calistenia', 'online', 'presencial'];
const linhasDe = md => TIPOS.flatMap(t => Cob.TIPOS[t](md).filter(a => a?.nome).map(a => ({ a, tipo: t })));
const valorDe = (a, tipo) => (tipo === 'calistenia' ? Number(a.valorFinal ?? a.valorBase ?? 0) : Number(a.valor || 0));
const mesAnterior = k => { const [y, m] = k.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; };

export async function todosMeses({ fetchFn = fetch } = {}) {
  const r = await fetchFn(`${U()}/rest/v1/gestor_data?month_key=gte.2000-01&month_key=lte.2999-12&select=month_key,data`,
    { headers: { apikey: K(), Authorization: `Bearer ${K()}` } });
  if (!r.ok) throw new Error(`Supabase ${r.status}`);
  const out = {};
  for (const x of await r.json()) if (RE_MES.test(x.month_key) && x.data) out[x.month_key] = x.data;
  return out;
}

function item(a, tipo, st) {
  return {
    aluno: a.nome, modalidade: tipo, plano: Cob.planoDe(a),
    valor: r2(st?.valor || valorDe(a, tipo) || Cob.valorDoPlano(a, tipo)),
    vencimento: st?.prox || null,
    ...(st?.k === 'atrasado' ? { dias_atraso: st.dias } : st?.dias != null ? { dias_para_vencer: st.dias } : {}),
    situacao: st?.txt || null,
    ...(st?.est ? { pacote: { aulas_restantes: st.est.restantes, de: st.est.total, acerto_estimado: st.est.fim } } : {}),
    telefone: a.telefone || null,
  };
}

/** Situação de cobrança do mês (em memória). Exportada para teste e para o resumo diário */
export function situacaoCobranca(md, { hoje, mes, dias = 7, mdAnterior = null }) {
  const ctx = { hoje, mes };
  const atrasados = [], vencem = [], incompletos = [], pausasVencidas = [];
  let previsto = 0, recebido = 0;
  for (const { a, tipo } of linhasDe(md)) {
    const st = Cob.status(a, tipo, ctx);
    const v = valorDe(a, tipo);
    if (!a.pausado && !Cob.semCobranca(a)) { previsto += v; if (a.pago) recebido += v; }
    if (a.pausado && Cob.ok(a.pausadoAte) && a.pausadoAte <= hoje) pausasVencidas.push({ aluno: a.nome, modalidade: tipo, pausado_desde: a.pausadoDesde || null, volta_prevista: a.pausadoAte });
    if (!st) continue;
    if (st.k === 'atrasado') atrasados.push(item(a, tipo, st));
    else if ((st.k === 'vence' || st.k === 'em_dia') && st.dias <= dias) vencem.push(item(a, tipo, st));
    else if (st.k === 'incompleto' && (v > 0 || !a.pago)) incompletos.push({ aluno: a.nome, modalidade: tipo, falta: st.txt });
  }
  atrasados.sort((x, y) => y.dias_atraso - x.dias_atraso);
  vencem.sort((x, y) => x.dias_para_vencer - y.dias_para_vencer);
  const abertoAnterior = mdAnterior ? linhasDe(mdAnterior)
    .filter(({ a, tipo }) => !a.pago && !a.pausado && !Cob.semCobranca(a) && valorDe(a, tipo) > 0)
    .map(({ a, tipo }) => ({ aluno: a.nome, modalidade: tipo, valor: r2(valorDe(a, tipo)) })) : [];
  return {
    hoje, mes,
    atrasados, vencem_em_ate_dias: dias, vencem,
    em_aberto_mes_anterior: abertoAnterior,
    pausas_para_retomar: pausasVencidas,
    dados_incompletos: incompletos,
    totais: { previsto_mes: r2(previsto), recebido_mes: r2(recebido), atrasado: r2(atrasados.reduce((s, x) => s + x.valor, 0)), vence_no_periodo: r2(vencem.reduce((s, x) => s + x.valor, 0)) },
    planos_conferidos: !!md._planosConfigurados,
  };
}

function achar(md, nome, modalidade) {
  const { a, tipo } = acharAlunoFin(md, nome, modalidade);
  return { a, tipo };
}

/** Executa as ferramentas (leitura e o definir plano). Retorna o objeto de resposta */
export async function executarCobranca(nome, args = {}, { hoje = hojeBR(), fetchFn = fetch, gravar = salvarMes } = {}) {
  const key = args.mes || monthKey();
  if (!RE_MES.test(key)) throw new ErroEscrita('"mes" deve estar no formato YYYY-MM');
  if (nome === 'historico_aluno' || nome === 'proximas_cobrancas') {
    const meses = await todosMeses({ fetchFn });
    const md = meses[key];
    if (!md) throw new ErroEscrita(`Mês ${key} sem dados no app`);
    if (nome === 'proximas_cobrancas') {
      const dias = Math.min(31, Math.max(0, Number(args.dias ?? 7)));
      return situacaoCobranca(md, { hoje, mes: key, dias, mdAnterior: meses[mesAnterior(key)] || null });
    }
    const { a, tipo } = achar(md, args.nome, args.modalidade);
    const st = Cob.status(a, tipo, { hoje, mes: key });
    const servicos = Cob.servicosDaPessoa(md, a).map(s => ({ modalidade: s.tipo, plano: Cob.planoDe(s.a), situacao: Cob.status(s.a, s.tipo, { hoje, mes: key })?.txt }));
    return {
      aluno: a.nome, modalidade: tipo, telefone: a.telefone || null,
      plano: Cob.planoDe(a), valor_plano: r2(Cob.valorDoPlano(a, tipo)),
      proxima_cobranca: st?.est ? st.est.fim : Cob.ok(a.proxCobranca) ? a.proxCobranca : Cob.proxDe(a, key), situacao: st?.txt || null,
      ...(st?.est ? { pacote: { aulas_total: st.est.total, aulas_usadas: st.est.usadas, aulas_restantes: st.est.restantes, dias_por_aula: st.est.diasPorAula, ritmo_de: st.est.fonte === 'ritmo' ? 'aulas registradas' : st.est.fonte === 'cadastro' ? 'aulas por semana do cadastro' : null, ultima_aula: st.est.ultimaAula, acerto_estimado: st.est.fim, aulas_por_semana_cadastro: a.aulasPorSemana || null } } : {}),
      ultimo_pagamento: a.ultimoPagamento || null, conta_padrao: a.contaPadrao || null,
      pausa: a.pausado || a.pausaProxMes ? { desde: a.pausadoDesde || null, volta_prevista: a.pausadoAte || null, so_no_proximo_mes: !!a.pausaProxMes } : null,
      treino: tipo === 'calistenia' ? null : { ultima_atualizacao: a.attTreino || null, proxima_atualizacao: a.proxAtt || null, pausado: !!a.treinoPausado },
      servicos,
      historico: Cob.historico(meses, a).map(h => ({ mes: h.mes, modalidade: h.tipo, valor: r2(h.valor), pago: h.pago, pago_em: h.pagoEm, conta: h.conta, pausado: h.pausado, plano: h.plano })),
    };
  }
  const md = await fetchData(key, U(), K());
  if (!md) throw new ErroEscrita(`Mês ${key} sem dados no app`);
  if (nome === 'mensagem_cobranca') {
    const { a, tipo } = achar(md, args.nome, args.modalidade);
    const st = Cob.status(a, tipo, { hoje, mes: key });
    return { aluno: a.nome, telefone: a.telefone || null, situacao: st?.txt || null, texto: Cob.mensagemCobranca(a, tipo, { hoje, mes: key }), aviso: 'Mostre o texto ao Thiago. Só envie (whatsapp_enviar) com o OK dele.' };
  }
  if (nome === 'pausar_cobranca' || nome === 'retomar_cobranca') {
    const { a, tipo } = achar(md, args.nome, args.modalidade);
    const undo = JSON.parse(JSON.stringify(md));
    let resumo;
    try {
      if (nome === 'pausar_cobranca') {
        const desde = args.desde || hoje;
        if (!Cob.ok(desde)) throw new ErroEscrita('"desde" deve ser YYYY-MM-DD');
        if (args.ate && !Cob.ok(args.ate)) throw new ErroEscrita('"ate" deve ser YYYY-MM-DD');
        Cob.pausar(a, { desde, ate: args.ate });
        resumo = `Cobrança de ${a.nome} (${tipo}) pausada desde ${desde}${args.ate ? `, volta prevista ${args.ate}` : ''}${a.pausaProxMes ? ' (este mês já foi pago: pausa a partir do mês que vem)' : ''}`;
      } else {
        const { dias } = Cob.retomar(a, { hoje });
        resumo = `${a.nome} (${tipo}) retomado após ${dias} dia(s)${Cob.ok(a.proxCobranca) ? `; próxima cobrança ${a.proxCobranca}` : ''}`;
      }
    } catch (e) { throw e instanceof ErroEscrita ? e : new ErroEscrita(e.message); }
    await saveUndo(key, undo, U(), K()).catch(() => {});
    await gravar(key, md);
    return { ok: true, mes: key, resumo };
  }
  if (nome === 'aluno_definir_plano') {
    const { a, tipo } = achar(md, args.nome, args.modalidade);
    const antes = { plano: Cob.planoDe(a), valor_plano: Cob.valorDoPlano(a, tipo), proxima_cobranca: a.proxCobranca || null, conta_padrao: a.contaPadrao || null };
    if (args.plano && !(args.plano in Cob.CICLOS)) throw new ErroEscrita(`"plano" deve ser: ${Object.keys(Cob.CICLOS).join(', ')}`);
    if (args.proxima_cobranca && !Cob.ok(args.proxima_cobranca)) throw new ErroEscrita('"proxima_cobranca" deve ser YYYY-MM-DD');
    if (args.ultimo_pagamento && !Cob.ok(args.ultimo_pagamento)) throw new ErroEscrita('"ultimo_pagamento" deve ser YYYY-MM-DD');
    const semCob = args.plano && Cob.semCobranca({ plano: args.plano });
    if (!semCob && !args.proxima_cobranca && !Cob.ok(a.proxCobranca) && tipo !== 'calistenia') throw new ErroEscrita('Informe "proxima_cobranca" (YYYY-MM-DD): o aluno ainda não tem data de cobrança');
    const undo = JSON.parse(JSON.stringify(md));
    Cob.definirPlano(a, tipo, {
      plano: args.plano, valorPlano: args.valor_plano, contaPadrao: args.conta_padrao, ultimoPagamento: args.ultimo_pagamento,
      proxCobranca: semCob ? null : (args.proxima_cobranca || undefined),
    }, key);
    if (tipo !== 'calistenia' && Cob.ok(a.proxCobranca)) a.diaAcerto = Cob.ddmm(a.proxCobranca);
    if (!a.pessoaId) a.pessoaId = uid();
    await saveUndo(key, undo, U(), K()).catch(() => {});
    await gravar(key, md);
    const st = Cob.status(a, tipo, { hoje, mes: key });
    return {
      ok: true, mes: key, aluno: a.nome, modalidade: tipo, antes,
      depois: { plano: Cob.planoDe(a), valor_plano: Cob.valorDoPlano(a, tipo), proxima_cobranca: a.proxCobranca || null, conta_padrao: a.contaPadrao || null, valor_deste_mes: valorDe(a, tipo) },
      situacao: st?.txt || null,
    };
  }
  throw new ErroEscrita(`Ferramenta desconhecida: ${nome}`);
}

const S = d => ({ type: 'string', description: d });
const P = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const modalidade = { type: 'string', enum: TIPOS, description: 'Só se a pessoa tiver mais de uma modalidade' };
const mes = S('Mês YYYY-MM (padrão: mês atual)');
const leitura = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export const COB_TOOLS = [
  { name: 'proximas_cobrancas', title: 'Próximas cobranças e atrasados',
    description: 'Quem cobrar: "atrasados" (passou da data sem baixa, com dias de atraso), "vencem" (vencem até "dias" dias, padrão 7), "em_aberto_mes_anterior" (ficou sem pagar no mês passado), "pausas_para_retomar" (a volta prevista chegou) e "dados_incompletos" (sem plano, valor ou data). Cada aluno vem com valor, vencimento e telefone. Quem está dentro do plano (trimestral etc.), parceria, cortesia ou pausado não aparece como pendente. Use no resumo diário.',
    inputSchema: P({ dias: { type: 'integer', minimum: 0, maximum: 31, description: 'Janela de vencimento em dias (padrão 7)' }, mes }), annotations: leitura },
  { name: 'historico_aluno', title: 'Histórico do aluno',
    description: 'Ficha de cobrança de um aluno: plano, valor do plano, próxima cobrança, último pagamento, conta padrão, pausa, treino, outras modalidades da mesma pessoa e o histórico mês a mês (valor, pago em, conta).',
    inputSchema: P({ nome: S('Nome do aluno'), modalidade, mes }, ['nome']), annotations: leitura },
  { name: 'aluno_definir_plano', title: 'Definir plano do aluno',
    description: 'Cadastra ou corrige o plano de um aluno: plano (mensal, trimestral, semestral, anual, parceria, cortesia), valor do plano (valor de CADA ciclo, ex.: 375 no trimestral), próxima cobrança (YYYY-MM-DD) e conta padrão. Quem está dentro do plano fica com valor 0 no mês e sai dos pendentes; parceria e cortesia ficam fora do previsto. Grava no mês atual (dá para voltar com desfazer_ultima_alteracao). Confirme com o Thiago antes.',
    inputSchema: P({ nome: S('Nome do aluno'), plano: { type: 'string', enum: Object.keys(Cob.CICLOS) }, valor_plano: { type: 'number', description: 'Valor cobrado a cada ciclo' }, proxima_cobranca: S('YYYY-MM-DD'), ultimo_pagamento: S('YYYY-MM-DD (opcional)'), conta_padrao: { type: 'string', enum: ['pessoal', 'emp'] }, modalidade, mes }, ['nome']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
  { name: 'pausar_cobranca', title: 'Pausar aluno (cobrança)',
    description: 'Pausa o aluno no Gestor: sai do previsto e das cobranças. Não mexe no treino (a pausa do treino é treino_pausar). Se o mês já foi pago, pausa a partir do mês seguinte. "ate" é a volta prevista (opcional; o resumo diário avisa quando chegar). Confirme com o Thiago antes. Dá para voltar com desfazer_ultima_alteracao.',
    inputSchema: P({ nome: S('Nome do aluno'), desde: S('YYYY-MM-DD (padrão hoje)'), ate: S('Volta prevista YYYY-MM-DD (opcional)'), modalidade, mes }, ['nome']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } },
  { name: 'retomar_cobranca', title: 'Retomar aluno (cobrança)',
    description: 'Retoma o aluno pausado: os dias parados empurram a próxima cobrança (se ela ainda não tinha vencido quando pausou). Não mexe no treino. Confirme com o Thiago antes.',
    inputSchema: P({ nome: S('Nome do aluno'), modalidade, mes }, ['nome']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } },
  { name: 'mensagem_cobranca', title: 'Mensagem de cobrança pronta',
    description: 'Texto de cobrança na voz do Thiago (valor, vencimento, chave Pix) para um aluno. Não envia: mostre ao Thiago e só envie com whatsapp_enviar depois do OK dele.',
    inputSchema: P({ nome: S('Nome do aluno'), modalidade, mes }, ['nome']), annotations: leitura },
];
export const COB_NOMES = new Set(COB_TOOLS.map(t => t.name));
