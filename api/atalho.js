/**
 * Gestor Caldas — Atalhos do iPhone / Siri (sem IA, sem custo de API).
 * O Atalho faz as perguntas (menus e ditado) e manda o comando pronto.
 *
 * DESATIVADO por enquanto (ATALHO_ATIVO = false): responde 503 sem ler nem gravar nada.
 * Presença e gasto ficam pelo conector MCP (fin_presenca, fin_registrar_gasto).
 *
 * Chave: Authorization: Bearer <ATALHO_CHAVE>  (ou ?chave=)
 *
 * GET  /api/atalho?lista=presenciais|pendentes|gastos   → uma opção por linha (texto), para "Escolher da lista"
 * POST /api/atalho  { acao: "presenca", aluno, data? }
 *                   { acao: "gasto", nome, valor, pago? }
 *                   { acao: "pago", aluno, conta?, data? }
 *                   { acao: "desfazer" }
 *      → texto curto para a Siri falar. Cada gravação guarda o desfazer e avisa no Telegram.
 */

import { timingSafeEqual } from 'node:crypto';
import { fetchData, saveUndo, loadUndo, hojeBR, monthKey } from './_tools.js';
import { salvarMes, ErroEscrita } from './_escrita.js';
import { aplicarFin } from './_financeiro.js';
import '../lib/cobranca.js';

const Cob = globalThis.Cob;
/** Liga/desliga o endpoint inteiro. Para reativar, troque para true e publique. */
export const ATALHO_ATIVO = false;
const U = () => process.env.SUPABASE_URL, K = () => process.env.SUPABASE_KEY;
const brl = n => `${Number(n).toFixed(2).replace('.', ',').replace(/,00$/, '')} reais`;
const sem = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const MESES = ['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'];
/** Datas para a Siri falar: 2026-03-05 → "5 de março" (hoje → "hoje") */
const falarDatas = (t, hoje) => String(t).replace(/(\d{4})-(\d{2})-(\d{2})/g, (d, y, m, dd) => d === hoje ? 'hoje' : `${Number(dd)} de ${MESES[Number(m) - 1]}`).replace(/\bem hoje\b/g, 'hoje');

export function chaveValida(req) {
  const certa = process.env.ATALHO_CHAVE || '';
  if (!certa) return false;
  const auth = String(req.headers?.authorization || '');
  const dada = String(req.query?.chave || (auth.startsWith('Bearer ') ? auth.slice(7) : '')).trim();
  const a = Buffer.from(dada), b = Buffer.from(certa);
  return a.length === b.length && timingSafeEqual(a, b);
}

const linhas = md => [
  ...(md.calistenia || []).map(a => ({ a, tipo: 'calistenia' })),
  ...(md.personal?.online || []).map(a => ({ a, tipo: 'online' })),
  ...(md.personal?.presencial || []).map(a => ({ a, tipo: 'presencial' })),
].filter(x => x.a?.nome);

/** "Janaina (presencial)" → { nome: "Janaina", tipo: "presencial" } */
function lerRotulo(txt) {
  const m = String(txt || '').trim().match(/^(.*?)\s*\((calistenia|online|presencial)\)$/i);
  return m ? { nome: m[1].trim(), tipo: m[2].toLowerCase() } : { nome: String(txt || '').trim(), tipo: null };
}

/** Listas para o Atalho (uma opção por linha) */
export function listar(md, qual, hoje) {
  const ctx = { hoje, mes: hoje.slice(0, 7) };
  if (qual === 'presenciais') {
    return (md.personal?.presencial || []).filter(a => a?.nome && !a.pausado).map(a => a.nome).sort((x, y) => x.localeCompare(y));
  }
  if (qual === 'pendentes') {
    const pend = linhas(md).filter(({ a, tipo }) => Cob.pendente(a, tipo, ctx));
    const nomes = pend.map(({ a }) => sem(a.nome));
    // se a pessoa tem mais de uma modalidade pendente, o rótulo leva a modalidade
    return pend.map(({ a, tipo }) => nomes.filter(n => n === sem(a.nome)).length > 1 ? `${a.nome} (${tipo})` : a.nome)
      .sort((x, y) => x.localeCompare(y));
  }
  if (qual === 'gastos') {
    const vistos = new Set();
    return (md.balanco?.gastos || []).map(g => g.nome).filter(n => n && !vistos.has(sem(n)) && vistos.add(sem(n)))
      .sort((x, y) => x.localeCompare(y));
  }
  throw new ErroEscrita('lista deve ser presenciais, pendentes ou gastos');
}

/** Aplica o comando no mês (em memória). Retorna { fala, aviso } */
export function aplicarAtalho(md, body, hoje) {
  const acao = String(body.acao || '').toLowerCase();
  if (acao === 'presenca') {
    const { nome } = lerRotulo(body.aluno);
    aplicarFin('fin_presenca', md, { nome, data: body.data || undefined }, hoje);
    const a = (md.personal?.presencial || []).find(x => sem(x.nome) === sem(nome)) || (md.personal?.presencial || []).find(x => sem(x.nome).includes(sem(nome)));
    const est = a && Cob.estimativaPacote(a, 'presencial', hoje);
    const resto = est ? (est.restantes === 0 ? ' Foi a última aula do pacote, hora do acerto.' : ` Falta${est.restantes === 1 ? '' : 'm'} ${est.restantes} aula${est.restantes === 1 ? '' : 's'}.`) : '';
    return { fala: `Presença de ${a?.nome.split(' ')[0] || nome} registrada.${resto}`, aviso: `📲 Presença: ${a?.nome || nome} (${body.data || hoje})${resto}` };
  }
  if (acao === 'gasto') {
    const nome = String(body.nome || '').trim();
    if (!nome) throw new ErroEscrita('Faltou dizer o que foi o gasto');
    const valor = Number(String(body.valor ?? '').replace(/[^\d,.-]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
    if (!(valor > 0)) throw new ErroEscrita('Não entendi o valor');
    const existente = (md.balanco?.gastos || []).find(g => sem(g.nome) === sem(nome));
    const r = aplicarFin('fin_registrar_gasto', md, {
      nome: existente?.nome || nome, valor, pago: body.pago !== false,
      categoria: existente?.categoria || nome.toLowerCase(), criar_novo: !existente,
    }, hoje);
    return { fala: existente ? `Somei ${brl(valor)} em ${existente.nome}.` : `Gasto de ${brl(valor)} em ${nome} registrado.`, aviso: `📲 Gasto: ${r}` };
  }
  if (acao === 'pago') {
    const { nome, tipo } = lerRotulo(body.aluno);
    const conta = body.conta === 'emp' || /empres/i.test(body.conta || '') ? 'emp' : (body.conta ? 'pessoal' : undefined);
    const r = aplicarFin('fin_aluno_pago', md, { nome, modalidade: tipo || undefined, conta, data: body.data || undefined, mes: hoje.slice(0, 7) }, hoje);
    const prox = r.match(/próxima cobrança (\d{4})-(\d{2})-(\d{2})/);
    return { fala: `${nome.split(' ')[0]} pago.${prox ? ` Próxima cobrança ${prox[0].slice(-10)}.` : ''}`, aviso: `📲 Pagamento: ${r}` };
  }
  throw new ErroEscrita('acao deve ser presenca, gasto, pago ou desfazer');
}

async function avisarTelegram(texto) {
  const t = process.env.TG_TOKEN, c = process.env.TG_CHAT_ID;
  if (!t || !c) return;
  await fetch(`https://api.telegram.org/bot${t}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: c, text: texto }),
  }).catch(() => {});
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  if (!ATALHO_ATIVO) return res.status(503).send('Atalho do Gestor está desativado.');
  if (!chaveValida(req)) return res.status(401).send('Chave do atalho inválida');
  const hoje = hojeBR(), key = monthKey();
  try {
    if (req.method === 'GET') {
      const md = await fetchData(key, U(), K());
      if (!md) return res.status(200).send('');
      return res.status(200).send(listar(md, String(req.query?.lista || ''), hoje).join('\n'));
    }
    if (req.method !== 'POST') return res.status(405).send('Use GET ou POST');
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    if (String(body.acao || '').toLowerCase() === 'desfazer') {
      const anterior = await loadUndo(key, U(), K());
      if (!anterior) return res.status(200).send('Não tem nada para desfazer.');
      const atual = await fetchData(key, U(), K());
      await saveUndo(key, atual, U(), K());
      await salvarMes(key, anterior);
      await avisarTelegram('📲 Atalho: última alteração desfeita');
      return res.status(200).send('Pronto, desfiz a última alteração.');
    }
    const md = await fetchData(key, U(), K());
    if (!md) return res.status(200).send('O mês atual ainda não existe no Gestor. Abra o Gestor uma vez.');
    const antes = JSON.parse(JSON.stringify(md));
    const { fala, aviso } = aplicarAtalho(md, body, hoje);
    await saveUndo(key, antes, U(), K()).catch(() => {});
    await salvarMes(key, md);
    await avisarTelegram(aviso);
    return res.status(200).send(falarDatas(fala, hoje));
  } catch (e) {
    if (e instanceof ErroEscrita) return res.status(200).send(falarDatas(e.message, hoje));
    console.error('atalho:', e);
    return res.status(200).send('Deu erro no Gestor, tente de novo.');
  }
}
