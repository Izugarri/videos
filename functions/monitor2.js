export async function onRequest(context) {
  const urlActual = new URL(context.request.url);
  const esMonitorExterno = urlActual.searchParams.get("alerta") === "1";
  const minutoActual = new Date().getMinutes();

  // En minutos PARES (0, 2, 4...), sale al instante sin llamar a los Workers (turno de UptimeFlare). Este bloque es si ponemos uptimedoctor que monitorice cada minuto
  /*
     if (esMonitorExterno && minutoActual % 2 === 0) {
     return new Response("Minuto par: turno de UptimeFlare", {
     status: 200,
     headers: { "Cache-Control": "no-store" }
    });
  } 
  */
  // En minutos IMPARES (1, 3, 5...) o si abres tú el panel sin ?alerta=1, ejecuta la comprobación normal...

  // 1. CONFIGURACIÓN DE ORÍGENES (Apuntando a los 3 puentes /health)
  const origenes = [
    { nombre: "Stevie Wonder (Principales)", url: "https://www.steviewonder.es/health" },
    { nombre: "Simply Red (Principales)",    url: "https://www.simplyred.es/health" },
    { nombre: "VideoMúsica (Principales)",   url: "https://videos.videomusica.es/health" }
  ];
  const textoEsperado = "OK";

  // 2. VARIABLES DE ENTORNO Y KV
  const TELEGRAM_BOT_TOKEN = context.env.TELEGRAM_BOT_TOKEN;
  const TELEGRAM_CHAT_ID = context.env.TELEGRAM_CHAT_ID;
  const kv = context.env.MONITOR_KV;


  // Comprobación simultánea
  const resultados = await Promise.all(
    origenes.map(async (item) => {
      const inicio = Date.now();
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);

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
          status: todoCorrecto ? respuesta.status : `${respuesta.status} (${contenido.slice(0, 80)})`,
          textoEncontrado: tieneTexto,
          latencia
        };
      } catch (error) {
        return {
          nombre: item.nombre,
          url: item.url,
          ok: false,
          status: error.name === "AbortError" ? "Timeout (>5s)" : "Error de red",
          textoEncontrado: false,
          latencia: Date.now() - inicio
        };
      }
    })
  );

  const fallos = resultados.filter((r) => !r.ok);
  const hayCaida = fallos.length > 0;

    // 3. NOTIFICACIONES A TELEGRAM (SOLO CUANDO SE LLAMA CON ?alerta=1)
  const escaparHTML = (texto) =>
    String(texto ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");

  if (TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID && esMonitorExterno) {
    const nuevasCaidas = [];
    const recuperados = [];

    for (const r of resultados) {
      const claveKV = `estado:${r.url}`;
      const estabaCaido = kv ? await kv.get(claveKV) : null;

      if (!r.ok && !estabaCaido) {
        nuevasCaidas.push(r);
      } else if (r.ok && estabaCaido) {
        recuperados.push(r);
      }
    }

    const dominioTelegram = "api" + ".telegram.org";
    const telegramApiUrl = "https://" + dominioTelegram + "/bot" + TELEGRAM_BOT_TOKEN.trim() + "/sendMessage";

    const enviarMensajeTelegram = async (textoHTML) => {
      try {
        const res = await fetch(telegramApiUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: TELEGRAM_CHAT_ID.toString().trim(),
            text: textoHTML,
            parse_mode: "HTML",
            disable_web_page_preview: true
          })
        });
        const data = await res.json();
        if (!data?.ok) {
          console.error("Error API Telegram en Monitor.js:", JSON.stringify(data));
          return false;
        }
        return true;
      } catch (err) {
        console.error("Fallo de red Telegram en Monitor.js:", err.message);
        return false;
      }
    };

    if (nuevasCaidas.length > 0) {
      const listaFallos = nuevasCaidas
        .map(
          (f) =>
            `• <b>${escaparHTML(f.nombre)}</b> (${escaparHTML(f.url)})\n   Motivo: <code>${escaparHTML(f.status)}</code> | Texto OK: ${f.textoEncontrado ? "Sí" : "No"}`
        )
        .join("\n\n");

      const mensajeCaida = `🚨 <b>NUEVA CAÍDA DETECTADA JS(webs)</b> 🚨\n\n${listaFallos}`;
      const enviadoOk = await enviarMensajeTelegram(mensajeCaida);

      if (enviadoOk && kv) {
        await Promise.all(nuevasCaidas.map((f) => kv.put(`estado:${f.url}`, "caido")));
      }
    }

    if (recuperados.length > 0) {
      const listaRecuperados = recuperados
        .map((rec) => `• <b>${escaparHTML(rec.nombre)}</b> (${rec.latencia} ms)`)
        .join("\n");

      const mensajeOk = `✅ <b>SERVICIO RECUPERADO JS(webs)</b> ✅\n\n${listaRecuperados}`;
      const enviadoOk = await enviarMensajeTelegram(mensajeOk);

      if (enviadoOk && kv) {
        await Promise.all(recuperados.map((rec) => kv.delete(`estado:${rec.url}`)));
      }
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
          <span class="title">${escaparHTML(r.nombre)}</span>
          <span class="badge">${r.ok ? "ONLINE" : "CAÍDO"}</span>
        </div>
        <div class="url"><a href="${r.url}" target="_blank">${r.url}</a></div>
        <div class="meta">
          <span>HTTP: <strong>${escaparHTML(r.status)}</strong></span>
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
  <meta name="robots" content="noindex, nofollow" />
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
    footer { margin-top: 2rem; text-align: center; font-size: 0.8rem; color: #64748b; line-height: 1.6; }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <h1>Estado de Servicios sitios Web</h1>
      <span class="global-status ${hayCaida ? "global-down" : "global-ok"}">
        ESTADO_GLOBAL: ${estadoGlobalTexto}
      </span>
    </header>
    <div class="grid">
      ${tarjetasHTML}
    </div>
    <footer>
      Última comprobación: ${fechaHora} · KV: <strong>${kv ? "CONECTADO ✓" : "VACÍO ✗"}</strong><br>
    </footer>
  </div>
</body>
</html>`;

  return new Response(html, {
    status: hayCaida ? 503 : 200,
    headers: {
      "Content-Type": "text/html;charset=UTF-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow"
    }
  });
}