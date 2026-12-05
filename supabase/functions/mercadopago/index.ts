// Mercado Pago: cria o checkout de cada plano e registra as vendas aprovadas no painel.
// A chave da conta (MP_ACCESS_TOKEN) fica só nos secrets do Supabase.
import { createClient } from "npm:@supabase/supabase-js@2";

const SITE = "https://www.treinadorthailan.com.br";
const FN = "https://cxvwoniufsxqmyvgmviv.supabase.co/functions/v1/mercadopago";
const MP = "https://api.mercadopago.com";
const PLANOS: Record<string, { nome: string; valor: number }> = {
  mensal: { nome: "Mensal (4 semanas)", valor: 200 },
  trimestral: { nome: "Trimestral (12 semanas)", valor: 540 },
  semestral: { nome: "Semestral (24 semanas)", valor: 960 },
};
const FORMAS: Record<string, string> = { bank_transfer: "Pix", credit_card: "Cartão de crédito", debit_card: "Cartão de débito", account_money: "Saldo Mercado Pago" };

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

const token = () => Deno.env.get("MP_ACCESS_TOKEN") ?? Deno.env.get("MP_ACESS_TOKEN") ?? "";
const db = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

async function criarCheckout(plano: string) {
  const p = PLANOS[plano];
  if (!p) return json({ erro: "plano inválido" }, 400);
  const r = await fetch(`${MP}/checkout/preferences`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      items: [{ id: plano, title: `Consultoria Online Treinador Thailan · ${p.nome}`, quantity: 1, unit_price: p.valor, currency_id: "BRL" }],
      back_urls: { success: `${SITE}/anamnese`, pending: `${SITE}/anamnese`, failure: `${SITE}/#consultoria` },
      auto_return: "approved",
      notification_url: `${FN}?origem=mp`,
      external_reference: plano,
      metadata: { site: "treinadorthailan", plano },
      payment_methods: { excluded_payment_types: [{ id: "ticket" }], installments: 12 },
      statement_descriptor: "TREINADOR THAILAN",
    }),
  });
  const d = await r.json();
  if (!r.ok || !d.init_point) return json({ erro: "falha ao criar checkout" }, 502);
  return json({ url: d.init_point });
}

// Busca o pagamento direto no Mercado Pago (fonte confiável) e registra no painel.
async function sincronizar(id: string): Promise<{ status: string; pedido?: string }> {
  if (!/^\d+$/.test(id)) return { status: "invalido" };
  const r = await fetch(`${MP}/v1/payments/${id}`, { headers: { Authorization: `Bearer ${token()}` } });
  if (!r.ok) return { status: "nao_encontrado" };
  const pg = await r.json();
  const plano = pg.metadata?.plano ?? pg.external_reference;
  if (!PLANOS[plano]) return { status: "outro_produto" };
  if (pg.status !== "approved") return { status: pg.status ?? "pendente" };

  const pedido = `mp_${pg.id}`;
  const sb = db();
  const bruto = Number(pg.transaction_amount ?? PLANOS[plano].valor);
  const taxa = (pg.fee_details ?? []).filter((f: any) => f.fee_payer !== "payer").reduce((t: number, f: any) => t + Number(f.amount || 0), 0);
  const net = Number(pg.transaction_details?.net_received_amount ?? 0);
  const liquido = net > 0 ? net : +(bruto - taxa).toFixed(2);
  const { data: ja } = await sb.from("alunos").select("id").eq("pedido_externo", pedido).maybeSingle();
  if (ja) {
    await sb.from("alunos").update({ valor_taxa: +(bruto - liquido).toFixed(2), valor_liquido: liquido }).eq("id", ja.id);
    return { status: "approved", pedido };
  }

  const email = String(pg.payer?.email ?? "").trim().toLowerCase() || null;
  const nome = [pg.payer?.first_name, pg.payer?.last_name].filter(Boolean).join(" ").trim() || "Aluno (Mercado Pago)";
  const venda = {
    plano,
    valor: bruto,
    valor_taxa: +(bruto - liquido).toFixed(2),
    valor_liquido: liquido,
    forma_pagamento: FORMAS[pg.payment_type_id] ?? pg.payment_type_id,
    comprado_em: (pg.date_approved ?? new Date().toISOString()).slice(0, 10),
    pedido_externo: pedido,
    vence_em: null,
  };

  // A anamnese chegou antes do pagamento? Completa o cadastro que já existe.
  if (email) {
    const { data: semPlano } = await sb.from("alunos").select("id").eq("email", email).is("plano", null)
      .neq("status", "encerrado").order("criado_em", { ascending: false }).limit(1).maybeSingle();
    if (semPlano) {
      await sb.from("alunos").update({ ...venda, origem: "mercadopago" }).eq("id", semPlano.id);
      return { status: "approved", pedido };
    }
  }
  const { error } = await sb.from("alunos").insert({ ...venda, nome, email, status: "aguardando_anamnese", origem: "mercadopago" });
  if (error && !String(error.message).includes("duplicate")) throw error;
  return { status: "approved", pedido };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (!token()) return json({ erro: "Mercado Pago ainda não conectado" }, 503);
  const url = new URL(req.url);
  const body = await req.json().catch(() => ({}));

  try {
    // Aviso automático do Mercado Pago
    if (url.searchParams.get("origem") === "mp") {
      const tipo = body.type ?? url.searchParams.get("type") ?? url.searchParams.get("topic");
      const id = String(body.data?.id ?? url.searchParams.get("data.id") ?? url.searchParams.get("id") ?? "");
      if (tipo === "payment" && id) await sincronizar(id);
      return json({ ok: true });
    }
    // Site: botão "Contratar"
    if (body.acao === "checkout") return await criarCheckout(String(body.plano ?? ""));
    // Anamnese: aluno voltou do pagamento
    if (body.acao === "confirmar") return json(await sincronizar(String(body.payment_id ?? "")));
    return json({ erro: "ação desconhecida" }, 400);
  } catch (e) {
    console.error(e);
    return json({ erro: "falha interna" }, 500);
  }
});
