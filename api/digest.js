/**
 * Gestor Caldas — Daily Digest
 * Chamado pelo Vercel Cron às 08:00 BRT (11:00 UTC) todo dia.
 * Envia via Telegram um resumo dos afazeres do dia.
 *
 * GET /api/digest             → envia Telegram + retorna { ok: true }
 * GET /api/digest?format=json → retorna JSON estruturado (para iOS Shortcuts)
 */

import { fetchData, monthKey, hojeBR } from './_tools.js';
import { situacaoCobranca } from './_cobranca.js';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;
const TG_TOKEN     = process.env.TG_TOKEN;
const TG_CHAT_ID   = process.env.TG_CHAT_ID;

// ── Helpers ──────────────────────────────────────────────────────────────────

function money(v) {
  return 'R$ ' + Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 });
}

function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}`;
}

async function sendTelegram(text) {
  await fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: TG_CHAT_ID, text, parse_mode: 'Markdown' }),
  });
}

// ── Lógica principal ──────────────────────────────────────────────────────────

// Pedidos de mudança no treino abertos há mais de 2 dias (vêm do webhook do WhatsApp)
const semMd = t => String(t || '').replace(/[*_`\[\]]/g, '');
export function pedidosAtrasados(pedidos, hojeISO) {
  return (Array.isArray(pedidos) ? pedidos : [])
    .filter(p => p.status === 'aberto')
    .map(p => ({ p, dias: Math.floor((Date.parse(hojeISO) - Date.parse(String(p.criado_em).slice(0, 10))) / 86400000) }))
    .filter(x => x.dias > 2)
    .sort((a, b) => b.dias - a.dias);
}

export function buildDigest(md, lembretes = [], pedidos = [], opts = {}) {
  const today    = new Date();
  const todayS   = today.toISOString().split('T')[0];
  const in3S     = new Date(today.getTime() + 3 * 86400000).toISOString().split('T')[0];
  const todayNum = today.getDate();

  const DAYS   = ['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'];
  const MONTHS = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];
  const dayLabel = `${DAYS[today.getDay()]}, ${today.getDate()} ${MONTHS[today.getMonth()]}`;

  const lines = [`📋 *Afazeres do dia — ${dayLabel}*\n`];
  const tasks = [];

  // ── 1. Cobranças: atrasados, vencendo em até 3 dias, em aberto no mês passado e pausas que terminaram
  //    (regras do plano de cada aluno: quem está dentro do plano, parceria ou pausado não aparece)
  const hoje = opts.hoje || hojeBR();
  const cob = situacaoCobranca(md, { hoje, mes: opts.mes || hoje.slice(0, 7), dias: 3, mdAnterior: opts.mdAnterior || null });
  const nomeMod = { calistenia: 'Cali', online: 'Online', presencial: 'Pres' };
  if (cob.atrasados.length || cob.vencem.length) {
    lines.push(`💰 *Cobrar alunos (${cob.atrasados.length + cob.vencem.length})*`);
    for (const x of cob.atrasados) {
      lines.push(`  • ${semMd(x.aluno)} — ${money(x.valor)} _(atrasado ${x.dias_atraso}d, venceu ${fmtDate(x.vencimento)})_`);
      tasks.push({ title: `Cobrar ${x.aluno}`, notes: `${nomeMod[x.modalidade]} • ${money(x.valor)} • atrasado ${x.dias_atraso}d`, category: 'cobranca' });
    }
    for (const x of cob.vencem) {
      const when = x.dias_para_vencer === 0 ? 'vence hoje' : x.dias_para_vencer === 1 ? 'vence amanhã' : `vence ${fmtDate(x.vencimento)}`;
      lines.push(`  • ${semMd(x.aluno)} — ${money(x.valor)} _(${when})_`);
      tasks.push({ title: `Cobrar ${x.aluno}`, notes: `${nomeMod[x.modalidade]} • ${money(x.valor)} • ${when}`, category: 'cobranca' });
    }
    lines.push('');
  }
  if (cob.em_aberto_mes_anterior.length) {
    lines.push(`📌 *Em aberto no mês passado (${cob.em_aberto_mes_anterior.length})*`);
    for (const x of cob.em_aberto_mes_anterior) {
      lines.push(`  • ${semMd(x.aluno)} — ${money(x.valor)}`);
      tasks.push({ title: `Conferir pagamento de ${x.aluno} (mês passado)`, notes: `${nomeMod[x.modalidade]} • ${money(x.valor)}`, category: 'cobranca' });
    }
    lines.push('');
  }
  if (cob.pausas_para_retomar.length) {
    lines.push(`▶️ *Pausa terminou (${cob.pausas_para_retomar.length})*`);
    for (const x of cob.pausas_para_retomar) {
      lines.push(`  • ${semMd(x.aluno)} — volta prevista ${fmtDate(x.volta_prevista)}`);
      tasks.push({ title: `Retomar ${x.aluno}?`, notes: `Pausa até ${fmtDate(x.volta_prevista)}`, category: 'cobranca' });
    }
    lines.push('');
  }

  // ── 2. Treino vencendo (proxAtt ≤ hoje+3 dias, ou já vencido)
  const allPersonal = [
    ...(md.personal?.online || []).map(a => ({ ...a, _tipo: 'Online' })),
    ...(md.personal?.presencial || []).map(a => ({ ...a, _tipo: 'Pres' })),
  ].filter(a => !a.pausado && a.proxAtt && a.proxAtt <= in3S);

  if (allPersonal.length > 0) {
    lines.push(`🏋️ *Atualizar treino (${allPersonal.length})*`);
    allPersonal.forEach(a => {
      const venceu = a.proxAtt < todayS;
      const label  = venceu ? `⚠️ venceu ${fmtDate(a.proxAtt)}` : `vence ${fmtDate(a.proxAtt)}`;
      lines.push(`  • ${a.nome} (${a._tipo}) — ${label}`);
      tasks.push({
        title: `Atualizar treino – ${a.nome}`,
        notes: `${a._tipo} • ${venceu ? 'Venceu em' : 'Vence em'} ${fmtDate(a.proxAtt)}`,
        category: 'treino',
      });
    });
    lines.push('');
  }

  // ── 3. Pedidos de treino esperando há mais de 2 dias
  const atrasados = pedidosAtrasados(pedidos, todayS);
  if (atrasados.length > 0) {
    lines.push(`✏️ *Pedidos de treino esperando (${atrasados.length})*`);
    atrasados.forEach(({ p, dias }) => {
      const quem = semMd(p.aluno || p.nome_contato || p.telefone);
      lines.push(`  • ${quem} — ${semMd(p.resumo)} _(há ${dias} dias${p.urgencia === 'alta' ? ', urgente' : ''})_`);
      tasks.push({ title: `Pedido de treino – ${p.aluno || p.nome_contato || p.telefone}`, notes: `${p.resumo} • há ${dias} dias`, category: 'treino' });
    });
    lines.push('');
  }

  // ── 4. Lembretes customizados (apenas não concluídos)
  const pendLembretes = lembretes.filter(l => !l.concluido);
  if (pendLembretes.length > 0) {
    lines.push(`🔔 *Lembretes (${pendLembretes.length})*`);
    pendLembretes.forEach(l => {
      lines.push(`  • ${l.texto}`);
      tasks.push({ title: l.texto, notes: '', category: 'lembrete' });
    });
    lines.push('');
  }

  if (tasks.length === 0) {
    lines.push('✅ Tudo em dia! Nenhum afazer pendente.');
  }

  return { tasks, hasItems: tasks.length > 0, message: lines.join('\n').trim(), dayLabel };
}

// ── Handler ───────────────────────────────────────────────────────────────────

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).end();

  res.setHeader('Access-Control-Allow-Origin', '*');

  try {
    const key = monthKey();
    const [ky, km] = key.split('-').map(Number);
    const keyAnt = km === 1 ? `${ky - 1}-12` : `${ky}-${String(km - 1).padStart(2, '0')}`;
    const [md, lembretes, pedidos, mdAnterior] = await Promise.all([
      fetchData(key, SUPABASE_URL, SUPABASE_KEY),
      fetchData('__lembretes__', SUPABASE_URL, SUPABASE_KEY),
      fetchData('__pedidos_treino__', SUPABASE_URL, SUPABASE_KEY).catch(() => []),
      fetchData(keyAnt, SUPABASE_URL, SUPABASE_KEY).catch(() => null),
    ]);
    const opts = { mes: key, mdAnterior };

    const lembs = Array.isArray(lembretes) ? lembretes : [];

    // Modo JSON: retorna tarefas estruturadas para iOS Shortcuts
    if (req.query?.format === 'json') {
      if (!md) return res.status(200).json({ tasks: [], hasItems: false });
      const { tasks, hasItems, dayLabel } = buildDigest(md, lembs, pedidos, opts);
      return res.status(200).json({
        tasks,
        hasItems,
        dayLabel,
        date: new Date().toISOString().split('T')[0],
      });
    }

    // Modo padrão: envia Telegram
    if (!md) {
      await sendTelegram('📋 Sem dados para o mês atual.');
      return res.status(200).json({ ok: true });
    }

    const { message } = buildDigest(md, lembs, pedidos, opts);
    await sendTelegram(message);

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('Digest error:', err);
    return res.status(500).json({ error: err.message });
  }
}
