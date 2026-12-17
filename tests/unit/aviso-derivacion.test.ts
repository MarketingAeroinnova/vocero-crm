import { describe, expect, it } from "vitest";
import { componerCorreoDerivacion, leerConfigAviso } from "@/server/avisos/derivacion";

/**
 * Aviso por correo al derivar. Lo que importa: apagado por defecto (conector
 * opcional) y que el correo lleve lo necesario para atender sin abrir el CRM.
 */

const SMTP = {
  SMTP_HOST: "smtp.gmail.com",
  SMTP_USER: "marketing@negocio.com",
  SMTP_PASS: "secreto",
  APP_BASE_URL: "https://crm.negocio.com/",
};

describe("leerConfigAviso", () => {
  it("sin variables, el aviso no existe", () => {
    expect(leerConfigAviso({})).toBeNull();
  });

  it("sin destinatarios válidos queda apagado aunque haya SMTP", () => {
    expect(leerConfigAviso({ ...SMTP })).toBeNull();
    expect(leerConfigAviso({ ...SMTP, AVISO_DERIVACION_CORREO: "no-es-correo" })).toBeNull();
  });

  it("sin SMTP completo queda apagado aunque haya destinatarios", () => {
    expect(
      leerConfigAviso({ AVISO_DERIVACION_CORREO: "a@b.cl", SMTP_HOST: "smtp.gmail.com" })
    ).toBeNull();
  });

  it("con todo, separa destinatarios y usa 465 con TLS por defecto", () => {
    const c = leerConfigAviso({
      ...SMTP,
      AVISO_DERIVACION_CORREO: " jaime@negocio.com, cristobal@gmail.com ;x ",
    });
    expect(c).not.toBeNull();
    expect(c?.destinatarios).toEqual(["jaime@negocio.com", "cristobal@gmail.com"]);
    expect(c?.port).toBe(465);
    expect(c?.secure).toBe(true);
    expect(c?.from).toBe("marketing@negocio.com");
    expect(c?.auth).toEqual({ user: "marketing@negocio.com", pass: "secreto" });
    expect(c?.helo).toBe("negocio.com");
    expect(c?.baseUrl).toBe("https://crm.negocio.com");
  });

  it("relay sin autenticación: basta host y remitente del dominio", () => {
    const c = leerConfigAviso({
      AVISO_DERIVACION_CORREO: "a@b.cl",
      SMTP_HOST: "smtp-relay.gmail.com",
      SMTP_PORT: "587",
      SMTP_FROM: "Aeroinnova CRM <marketing@aeroinnova.com> ",
    });
    expect(c).not.toBeNull();
    expect(c?.auth).toBeNull();
    expect(c?.helo).toBe("aeroinnova.com");
    expect(c?.secure).toBe(false);
  });

  it("usuario sin clave: relay sin autenticar, el usuario de remitente", () => {
    const c = leerConfigAviso({ AVISO_DERIVACION_CORREO: "a@b.cl", SMTP_HOST: "smtp-relay.gmail.com", SMTP_USER: "x@b.cl" });
    expect(c?.auth).toBeNull();
    expect(c?.from).toBe("x@b.cl");
  });

  it("clave sin usuario (o sin remitente) queda apagado", () => {
    const base = { AVISO_DERIVACION_CORREO: "a@b.cl", SMTP_HOST: "smtp.gmail.com" };
    expect(leerConfigAviso({ ...base, SMTP_PASS: "s", SMTP_FROM: "x@b.cl" })).toBeNull();
    expect(leerConfigAviso({ ...base })).toBeNull();
  });

  it("587 usa STARTTLS", () => {
    const c = leerConfigAviso({ ...SMTP, SMTP_PORT: "587", AVISO_DERIVACION_CORREO: "a@b.cl" });
    expect(c?.port).toBe(587);
    expect(c?.secure).toBe(false);
  });
});

describe("componerCorreoDerivacion", () => {
  const correo = componerCorreoDerivacion(
    {
      conversationId: "cv_123",
      nombre: "Adder <script>",
      telefono: "+56912345678",
      canal: "whatsapp",
      motivo: "modelo",
      ficha: { Geo: "Recoleta", Notas: "200 horas de vuelo", vacio: "" },
      ultimos: [
        { direction: "in", text: "Ya tengo 200 hrs" },
        { direction: "out", text: "Le pasamos su caso a un asesor" },
      ],
    },
    "https://crm.negocio.com"
  );

  it("el asunto dice a quién atender y por dónde", () => {
    expect(correo.subject).toContain("Adder");
    expect(correo.subject).toContain("WhatsApp");
  });

  it("lleva motivo, teléfono, ficha, mensajes y enlace a la conversación", () => {
    expect(correo.text).toContain("El agente decidió escalar");
    expect(correo.text).toContain("+56912345678");
    expect(correo.text).toContain("Geo: Recoleta");
    expect(correo.text).not.toContain("vacio");
    expect(correo.text).toContain("Ya tengo 200 hrs");
    expect(correo.text).toContain("https://crm.negocio.com/inbox?conversation=cv_123");
  });

  it("escapa el HTML de lo que escribió el cliente", () => {
    expect(correo.html).not.toContain("<script>");
    expect(correo.html).toContain("Adder &lt;script&gt;");
  });
});
