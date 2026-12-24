export async function onRequest(context) {
  const userAgent = context.request.headers.get("user-agent") || "Desconocido";
  // 1. CONFIGURACIÓN DE ORÍGENES
  const origenes = [
    { nombre: "Videos", url: "https://videos.videomusica.es/Control/Control?js" },
    { nombre: "Simplyred", url: "https://www.simplyred.es/Control/Controlx?js" },
    { nombre: "Steviewonder", url: "https://www.steviewonder.es/Control/Control?js" }
  ];
  const textoEsperado = "Monitor";

    export async function onRequest(context) {
  // Registro visible en Real-time Logs de Cloudflare
  const userAgent = context.request.headers.get("user-agent") || "Desconocido";
  console.log("Consulta recibida en /monitor desde:", userAgent);

  // 1. CONFIGURACIÓN DE ORÍGENES (Sustituye por tus URLs reales)
  const origenes = [
    { nombre: "Servidor Principal", url: "https://tudominio.com" },
    { nombre: "Servidor Secundario", url: "https://tudominio.com" },
    { nombre: "Base de Datos / API", url: "https://tudominio.com" }
  ];
  const textoEsperado = "Monitor control";

  // 2. VARIABLES DE ENTORNO Y KV DESDE CLOUDFLARE PAGES
  const TELEGRAM_BOT_TOKEN = context.env.TELEGRAM_BOT_TOKEN;
  const TELEGRAM_CHAT_ID = context.env.TELEGRAM_CHAT_ID;
  const kv = context.env.MONITOR_KV;

  // Comprobación simultánea de todos los orígenes
  const resultados = await Promise.all(
    origenes.map(async (item) => {
      const inicio = Date.now();
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 8000);

        const respuesta = await fetch(item.url, {
          method: "GET",
          signal: controller.signal,
          headers: {
            "User-Agent": "Monitor-Cloudflare-Pages",
            "Cache-Control": "no-cache"
          }
        });
        clearTimeout(timeout);

        const latencia = Date.now() - inicio;
        const contenido = await respuesta.text();
        const tieneTexto = contenido.includes(textoEsperado);
        const todoCorrecto = respuesta.ok && tieneTexto;

        return {
          nombre: item.nombre,
          url: item.url,
          ok: todoCorrecto,
          status: respuesta.status,
          textoEncontrado: tieneTexto,
          latencia
        };
      } catch (error) {
        return {
          nombre: item.nombre,
          url: item.url,
          ok: false,
          status: error.name === "AbortError" ? "Timeout (>8s)" : "Error de red",
          textoEncontrado: false,
          latencia: Date.now() - inicio
        };
      }
    })
  );

  const fallos = resultados.filter((r) => !r.ok);
  const hayCaida = fallos.length > 0;

  // 3. GESTIÓN DE ESTADOS EN KV Y NOTIFICACIONES A TELEGRAM (SIN SPAM)
  if (TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID) {
    const nuevasCaidas = [];
    const recuperados = [];

    for (const r of resultados) {
      const claveKV = `estado:${r.url}`;
      const estabaCaido = kv ? await kv.get(claveKV) : null;

      if (!r.ok && !estabaCaido) {
        nuevasCaidas.push(r);
        if (kv) await kv.put(claveKV, "caido");
      } else if (r.ok && estabaCaido) {
        recuperados.push(r);
        if (kv) await kv.delete(claveKV);
      }
    }

    const dominioTelegram = "api" + ".telegram.org";
    const telegramApiUrl = "https://" + dominioTelegram + "/bot" + TELEGRAM_BOT_TOKEN.trim() + "/sendMessage";

    if (nuevasCaidas.length > 0) {
      const listaFallos = nuevasCaidas
        .map((f) => `• <b>${f.nombre}</b> (${f.url})\n   Motivo: <code>${f.status}</code> | Texto OK: ${f.textoEncontrado ? "Sí" : "No"}`)
        .join("\n\n");

      const mensajeCaida = `🚨 <b>NUEVA CAÍDA DETECTADA</b> 🚨\n\n${listaFallos}`;

      await fetch(telegramApiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: TELEGRAM_CHAT_ID.toString().trim(),
          text: mensajeCaida,
          parse_mode: "HTML",
          disable_web_page_preview: true
        })
      }).catch((err) => console.error("Error enviando caída a Telegram:", err));
    }

    if (recuperados.length > 0) {
      const listaRecuperados = recuperados
        .map((rec) => `• <b>${rec.nombre}</b> (${rec.latencia} ms)`)
        .join("\n");

      const mensajeOk = `✅ <b>SERVICIO RECUPERADO</b> ✅\n\n${listaRecuperados}`;

      await fetch(telegramApiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: TELEGRAM_CHAT_ID.toString().trim(),
          text: mensajeOk,
          parse_mode: "HTML",
          disable_web_page_preview: true
        })
      }).catch((err) => console.error("Error enviando recuperación a Telegram:", err));
    }
  }

  // 4. INTERFAZ VISUAL HTML
  const fechaHora = new Date().toLocaleString("es-ES", { timeZone: "Europe/Madrid" });
  const estadoGlobalTexto = hayCaida ? "CAIDO" : "OK";

  const tarjetasHTML = resultados
    .map(
      (r) => `
      <div class="card ${r.ok ? "ok" : "down"}">
        <div class="card-header">
          <span class="title">${r.nombre}</span>
          <span class="badge">${r.ok ? "ONLINE" : "CAÍDO"}</span>
        </div>
        <div class="url"><a href="${r.url}" target="_blank">${r.url}</a></div>
        <div class="meta">
          <span>HTTP: <strong>${r.status}</strong></span>
          <span>Texto: <strong>${r.textoEncontrado ? "✓ Correcto" : "✗ No encontrado"}</strong></span>
          <span>Tiempo: <strong>${r.latencia} ms</strong></span>
        </div>
      </div>`
    )
    .join("");

  const html = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="refresh" content="60">
  <title>Monitor de Estado - ${estadoGlobalTexto}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #f8fafc; margin: 0; padding: 2rem; }
    .container { max-width: 800px; margin: 0 auto; }
    header { display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #334155; padding-bottom: 1rem; margin-bottom: 1.5rem; flex-wrap: wrap; gap: 1rem; }
    h1 { margin: 0; font-size: 1.5rem; }
    .global-status { padding: 0.4rem 0.9rem; border-radius: 999px; font-weight: bold; font-size: 0.9rem; }
    .global-ok { background: #065f46; color: #34d399; border: 1px solid #10b981; }
    .global-down { background: #7f1d1d; color: #fca5a5; border: 1px solid #ef4444; }
    .grid { display: grid; gap: 1rem; }
    .card { background: #1e293b; border-radius: 10px; padding: 1.2rem; border-left: 6px solid; }
    .card.ok { border-color: #10b981; }
    .card.down { border-color: #ef4444; background: #2a161d; }
    .card-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.4rem; }
    .title { font-weight: 700; font-size: 1.1rem; }
    .badge { font-size: 0.75rem; font-weight: 800; padding: 0.2rem 0.6rem; border-radius: 4px; }
    .ok .badge { background: rgba(16, 185, 129, 0.2); color: #34d399; }
    .down .badge { background: rgba(239, 68, 68, 0.2); color: #f87171; }
    .url a { color: #94a3b8; font-size: 0.85rem; text-decoration: none; word-break: break-all; }
    .url a:hover { text-decoration: underline; }
    .meta { display: flex; gap: 1.5rem; margin-top: 0.8rem; font-size: 0.85rem; color: #cbd5e1; flex-wrap: wrap; }
    footer { margin-top: 2rem; text-align: center; font-size: 0.8rem; color: #64748b; }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <h1>Estado de Servicios</h1>
      <span class="global-status ${hayCaida ? "global-down" : "global-ok"}">
        ESTADO_GLOBAL: ${estadoGlobalTexto}
      </span>
    </header>
    <div class="grid">
      ${tarjetasHTML}
    </div>
    // Sustituye la línea <footer> en tu monitor.js por esta:
<footer>
  Última comprobación: ${fechaHora} · KV: <strong>${kv ? "CONECTADO ✓" : "VACÍO ✗"}</strong>
</footer>
  </div>
</body>
</html>`;

  return new Response(html, {
    status: hayCaida ? 503 : 200,
    headers: {
      "Content-Type": "text/html;charset=UTF-8",
      "Cache-Control": "no-store"
    }
  });
}