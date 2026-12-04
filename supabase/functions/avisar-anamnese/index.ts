// Avisa o Thailan por e-mail quando chega uma anamnese nova.
// Chamada pelo banco (gatilho em public.anamneses), nunca pelo navegador.
import { createClient } from "npm:@supabase/supabase-js@2";

const TOKEN = "av_EDGljMMH3vw2lt3VJfJpwouiS99K6aXd";
const PAINEL = "https://www.treinadorthailan.com.br/painel";

const esc = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

const PLANOS: Record<string, string> = { mensal: "Mensal", trimestral: "Trimestral", semestral: "Semestral" };

Deno.serve(async (req) => {
  if (req.headers.get("x-aviso-token") !== TOKEN) return new Response("nao autorizado", { status: 401 });

  const apiKey = Deno.env.get("RESEND_API_KEY");
  if (!apiKey) return new Response("sem RESEND_API_KEY", { status: 200 });

  const { id } = await req.json().catch(() => ({}));
  if (!id) return new Response("sem id", { status: 200 });

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: a } = await sb.from("anamneses").select("*").eq("id", id).single();
  if (!a) return new Response("anamnese nao encontrada", { status: 200 });
  const { data: al } = a.aluno_id
    ? await sb.from("alunos").select("plano, comprado_em").eq("id", a.aluno_id).single()
    : { data: null };

  const plano = al?.plano ? PLANOS[al.plano] ?? al.plano : "Ainda sem pagamento registrado";
  const linhas: [string, unknown][] = [
    ["Plano", plano],
    ["Objetivo", a.objetivo],
    ["Experiência", a.experiencia],
    ["Onde treina", a.local],
    ["Dias por semana", a.dias_semana],
    ["Tempo por treino", a.tempo_treino],
    ["Idade / peso / altura", [a.idade, a.peso && a.peso + " kg", a.altura && a.altura + " cm"].filter(Boolean).join(" · ")],
    ["Lesões", a.lesoes],
    ["Medicamentos", a.medicamentos],
    ["WhatsApp", a.whatsapp],
    ["E-mail", a.email],
  ];

  const alerta = a.alerta_saude
    ? `<p style="margin:0 0 20px;padding:14px 16px;background:#fff4e5;border-left:4px solid #f0a35e;color:#5a3a12;font-size:14px">
         <strong>Atenção à saúde:</strong> ${esc(a.saude_parq) || "marcou algum item do questionário de saúde"}. Confira antes de montar o treino.</p>`
    : "";

  const html = `<!doctype html><html><body style="margin:0;background:#f2f3f4;font-family:Arial,Helvetica,sans-serif;color:#111">
  <div style="max-width:560px;margin:0 auto;padding:24px">
    <div style="background:#0b0b0c;color:#fff;padding:22px 24px">
      <div style="font-size:11px;letter-spacing:3px;color:#9a9ea2;font-weight:bold">TREINADOR THAILAN</div>
      <div style="font-size:22px;font-weight:900;margin-top:6px">Nova anamnese recebida</div>
    </div>
    <div style="background:#fff;padding:24px">
      <p style="margin:0 0 20px;font-size:16px"><strong>${esc(a.nome)}</strong> acabou de responder a anamnese. O prazo de 3 dias úteis para entregar o treino começa agora.</p>
      ${alerta}
      <table style="width:100%;border-collapse:collapse;font-size:14px">
        ${linhas.filter(([, v]) => v).map(([k, v]) =>
          `<tr><td style="padding:8px 0;color:#666;width:42%;vertical-align:top;border-bottom:1px solid #eee">${k}</td><td style="padding:8px 0;border-bottom:1px solid #eee">${esc(v)}</td></tr>`).join("")}
      </table>
      <a href="${PAINEL}" style="display:inline-block;margin-top:24px;background:#0b0b0c;color:#fff;text-decoration:none;padding:14px 22px;font-weight:bold;font-size:13px;letter-spacing:1px">ABRIR A FICHA NO PAINEL</a>
    </div>
  </div></body></html>`;

  const para = (Deno.env.get("AVISO_PARA") ?? "ricardothailanss@outlook.com").split(",").map((s) => s.trim()).filter(Boolean);
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: Deno.env.get("AVISO_DE") ?? "Treinador Thailan <onboarding@resend.dev>",
      to: para,
      subject: `Nova anamnese: ${a.nome}${a.alerta_saude ? " (atenção à saúde)" : ""}`,
      html,
    }),
  });
  return new Response(await res.text(), { status: 200 });
});
