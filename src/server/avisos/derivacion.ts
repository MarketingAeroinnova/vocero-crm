import { and, desc, eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import nodemailer from "nodemailer";
import { HANDOFF_LABELS } from "@/lib/eventos-hilo";

/**
 * Aviso por correo cuando una conversación pasa a un humano.
 *
 * Sin esto, una derivación del agente solo se ve con la Bandeja abierta: el
 * bot le dice al cliente «un asesor le escribirá pronto», pausa la IA… y nadie
 * se entera. Pasadas 24 h ya no se le puede escribir sin plantilla.
 *
 * Conector OPCIONAL (constitución II): apagado salvo que estén las variables
 * `AVISO_DERIVACION_CORREO` (destinatarios), `SMTP_HOST` y un remitente
 * (`SMTP_FROM` o `SMTP_USER`). Sin `SMTP_PASS` se envía sin autenticar, como pide un relay que autoriza por IP
 * (p. ej. `smtp-relay.gmail.com` de Google Workspace). Su fallo jamás bloquea el traspaso: se llama sin esperar y
 * todo error queda en un log sin secretos. Las conversaciones del Laboratorio
 * (`is_test`) nunca avisan.
 */

export interface ConfigAviso {
  destinatarios: string[];
  host: string;
  port: number;
  secure: boolean;
  /** `null` = relay sin autenticación (autorizado por IP). */
  auth: { user: string; pass: string } | null;
  from: string;
  /** Nombre para el EHLO: el dominio del remitente (los relays rechazan `localhost`). */
  helo: string | undefined;
  baseUrl: string;
}

/** Dominio de un remitente, con o sin nombre visible: `"X <a@b.cl>"` → `b.cl`. */
function dominioDe(from: string): string | undefined {
  const m = /@([^\s@<>"]+)\s*>?\s*$/.exec(from.trim());
  return m?.[1]?.toLowerCase();
}

const CORREO_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

/** Lee la configuración del entorno; `null` = aviso apagado. */
export function leerConfigAviso(env: Record<string, string | undefined>): ConfigAviso | null {
  const destinatarios = (env.AVISO_DERIVACION_CORREO ?? "")
    .split(/[,;\s]+/)
    .map((d) => d.trim())
    .filter((d) => CORREO_RE.test(d));
  const host = env.SMTP_HOST?.trim();
  const user = env.SMTP_USER?.trim();
  const pass = env.SMTP_PASS;
  if (destinatarios.length === 0 || !host) return null;
  // Clave sin usuario es una configuración a medias: apagado. Usuario sin
  // clave sí vale: se envía sin autenticar (relay por IP) y el usuario solo
  // sirve de remitente si no hay SMTP_FROM.
  if (pass && !user) return null;
  const from = env.SMTP_FROM?.trim() || user;
  if (!from || !dominioDe(from)) return null;
  const port = Number.parseInt(env.SMTP_PORT ?? "", 10);
  const puerto = Number.isFinite(port) && port > 0 ? port : 465;
  return {
    destinatarios,
    host,
    port: puerto,
    // 465 = TLS directo; 587/25 = STARTTLS (nodemailer lo negocia solo).
    secure: puerto === 465,
    auth: user && pass ? { user, pass } : null,
    from,
    helo: env.SMTP_HELO?.trim() || dominioDe(from),
    baseUrl: (env.APP_BASE_URL ?? "").replace(/\/+$/, ""),
  };
}

export interface DatosDerivacion {
  conversationId: string;
  nombre: string;
  telefono: string | null;
  canal: string;
  motivo: string | null;
  ficha: Record<string, unknown> | null;
  /** Del más antiguo al más reciente. */
  ultimos: { direction: "in" | "out"; text: string }[];
}

const CANALES: Record<string, string> = {
  whatsapp: "WhatsApp",
  instagram: "Instagram",
  messenger: "Messenger",
  tiktok: "TikTok",
};

function escapar(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function valorFicha(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

export function componerCorreoDerivacion(
  d: DatosDerivacion,
  baseUrl: string
): { subject: string; text: string; html: string } {
  const canal = CANALES[d.canal] ?? d.canal;
  const motivo = (d.motivo && HANDOFF_LABELS[d.motivo]) || "El agente pasó la conversación a una persona";
  const enlace = `${baseUrl}/inbox?conversation=${encodeURIComponent(d.conversationId)}`;
  const ficha = Object.entries(d.ficha ?? {})
    .map(([k, v]) => [k, valorFicha(v)] as const)
    .filter(([, v]) => v.trim() !== "");

  const subject = `Atender: ${d.nombre} (${canal}) necesita un asesor`;

  const lineasTexto = [
    `${d.nombre} necesita que lo atienda una persona.`,
    "",
    `Motivo: ${motivo}`,
    `Canal: ${canal}`,
    d.telefono ? `Teléfono: ${d.telefono}` : null,
    "",
    ...(ficha.length ? ["Ficha:", ...ficha.map(([k, v]) => `- ${k}: ${v}`), ""] : []),
    ...(d.ultimos.length
      ? [
          "Últimos mensajes:",
          ...d.ultimos.map((m) => `${m.direction === "in" ? d.nombre : "Bot"}: ${m.text}`),
          "",
        ]
      : []),
    "La IA quedó en pausa en esta conversación. Respóndale desde la Bandeja:",
    enlace,
    "",
    "Ojo: en WhatsApp hay 24 horas desde el último mensaje del cliente para escribirle libremente; después solo con plantilla.",
  ].filter((l): l is string => l !== null);

  const filaFicha = ficha
    .map(
      ([k, v]) =>
        `<tr><td style="padding:2px 12px 2px 0;color:#555">${escapar(k)}</td><td>${escapar(v)}</td></tr>`
    )
    .join("");
  const burbujas = d.ultimos
    .map((m) => {
      const quien = m.direction === "in" ? escapar(d.nombre) : "Bot";
      const fondo = m.direction === "in" ? "#eef3ff" : "#f3f3f3";
      return `<div style="margin:4px 0;padding:6px 10px;border-radius:8px;background:${fondo}"><strong>${quien}:</strong> ${escapar(m.text)}</div>`;
    })
    .join("");

  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#111;max-width:600px">
<p><strong>${escapar(d.nombre)}</strong> necesita que lo atienda una persona.</p>
<table style="border-collapse:collapse;margin-bottom:12px">
<tr><td style="padding:2px 12px 2px 0;color:#555">Motivo</td><td>${escapar(motivo)}</td></tr>
<tr><td style="padding:2px 12px 2px 0;color:#555">Canal</td><td>${escapar(canal)}</td></tr>
${d.telefono ? `<tr><td style="padding:2px 12px 2px 0;color:#555">Teléfono</td><td>${escapar(d.telefono)}</td></tr>` : ""}
${filaFicha}
</table>
${burbujas ? `<p style="margin-bottom:4px"><strong>Últimos mensajes</strong></p>${burbujas}` : ""}
<p style="margin:16px 0"><a href="${escapar(enlace)}" style="background:#0d5bff;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">Abrir la conversación</a></p>
<p style="color:#666;font-size:12px">La IA quedó en pausa en esta conversación. En WhatsApp hay 24 horas desde el último mensaje del cliente para escribirle libremente; después solo con plantilla.</p>
</body></html>`;

  return { subject, text: lineasTexto.join("\n"), html };
}

async function cargarDatos(
  organizationId: string,
  conversationId: string
): Promise<DatosDerivacion | null> {
  const db = getDb();
  const filas = await db
    .select({
      isTest: schema.conversation.isTest,
      channel: schema.conversation.channel,
      handoffReason: schema.conversation.handoffReason,
      nombre: schema.contact.name,
      telefono: schema.contact.phone,
      ficha: schema.contact.ficha,
    })
    .from(schema.conversation)
    .innerJoin(schema.contact, eq(schema.contact.id, schema.conversation.contactId))
    .where(
      and(
        eq(schema.conversation.organizationId, organizationId),
        eq(schema.conversation.id, conversationId)
      )
    )
    .limit(1);
  const c = filas[0];
  if (!c || c.isTest) return null;

  const mensajes = await db
    .select({ direction: schema.message.direction, text: schema.message.text })
    .from(schema.message)
    .where(
      and(
        eq(schema.message.organizationId, organizationId),
        eq(schema.message.conversationId, conversationId)
      )
    )
    .orderBy(desc(schema.message.createdAt))
    .limit(6);

  return {
    conversationId,
    nombre: c.nombre,
    telefono: c.telefono,
    canal: c.channel,
    motivo: c.handoffReason,
    ficha: c.ficha ?? null,
    ultimos: mensajes
      .filter((m): m is { direction: "in" | "out"; text: string } => !!m.text?.trim())
      .map((m) => ({ direction: m.direction, text: m.text.slice(0, 500) }))
      .reverse(),
  };
}

/**
 * Manda el aviso. Nunca lanza: se llama con `void` justo después de escribir
 * el traspaso, y un SMTP caído no puede tumbar la respuesta al cerebro.
 */
export async function avisarDerivacion(
  organizationId: string,
  conversationId: string
): Promise<void> {
  try {
    const config = leerConfigAviso(process.env);
    if (!config) return;
    const datos = await cargarDatos(organizationId, conversationId);
    if (!datos) return;
    const correo = componerCorreoDerivacion(datos, config.baseUrl);
    const transporte = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      ...(config.auth ? { auth: config.auth } : {}),
      ...(config.helo ? { name: config.helo } : {}),
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });
    await transporte.sendMail({
      from: config.from,
      to: config.destinatarios,
      subject: correo.subject,
      text: correo.text,
      html: correo.html,
    });
  } catch (err) {
    const detalle = err instanceof Error ? err.message : String(err);
    console.error(`[aviso-derivacion] no se pudo enviar (${conversationId}): ${detalle.slice(0, 200)}`);
  }
}
