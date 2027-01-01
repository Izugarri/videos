export async function onRequest(context) {
  const urlActual = new URL(context.request.url);
  const esMonitorExterno = urlActual.searchParams.get("alerta") === "1";

  // 1. PUENTES GLOBALES (Alertas reales a Telegram)
  const origenes = [
    { nombre: "Stevie Wonder (Principales)", url: "https://www.steviewonder.es" },
    { nombre: "Simply Red (Principales)",    url: "https://www.simplyred.es" },
    { nombre: "VideoMúsica (Principales)",   url: "https://videos.videomusica.es" }
  ];
  const textoEsperado = "OK";

  // 1B. LISTA COMPLETA DE LOS 31 ORÍGENES POR GRUPO
  const gruposOrigenes = [
    {
      grupo: "Stevie Wonder",
      lista: [
        "steviewonderweb.firebaseapp.com",
        "steviewonder.pages.dev",
        "steviewonder-j8gm.onrender.com",
        "steviewonder.vercel.app",
        "steviewonder.netlify.app",
        "fresh-fox.cloudvent.net",
        "izugarri.github.io/steviewonder2",
        "origen.steviewonder.es",
        "always.steviewonder.es",
        "50w.steviewonder.es",
        "izugarri0.gitlab.io/steviewonder"
      ]
    },
    {
      grupo: "Simply Red",
      lista: [
        "simplyredweb.firebaseapp.com",
        "izugarri.gitlab.io/simplyred",
        "simplyred.pages.dev",
        "simplyred.onrender.com",
        "simplyred.vercel.app",
        "simplyred.netlify.app",
        "tropical-bowl.cloudvent.net",
        "always.simplyred.es",
        "50w.simplyred.es",
        "origen.simplyred.es"
      ]
    },
    {
      grupo: "VideoMúsica",
      lista: [
        "videosvideomusica1.firebaseapp.com",
        "izugarri.gitlab.io/videos",
        "videos-1vy.pages.dev",
        "videosvideomusica.onrender.com",
        "videosvideomusica.vercel.app",
        "videosvideomusica.netlify.app",
        "seemly-reindeer.cloudvent.net",
        "always.videomusica.es",
        "50w.videomusica.es",
        "origen.videomusica.es"
      ]
    }
  ];

  const kv = context.env.MONITOR_KV;

  // --- MODO VISUALIZACIÓN (Cuando entras desde el navegador sin ?alerta=1) ---
  if (!esMonitorExterno) {
    const raw = kv ? await kv.get("historial_24h_origenes") : null;
    const historial = raw ? JSON.parse(raw) : [];

    return new Response(generarHTML24h(gruposOrigenes, historial), {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }
    });
  }

  // --- MODO MONITORIZACIÓN (?alerta=1) ---
  const rutaControl = ["Control", "Control?flare"].join("/");
  const ahoraMs = Date.now();
  const ahoraTexto = new Date(ahoraMs).toLocaleTimeString("es-ES", {
    timeZone: "Europe/Madrid",
    hour: "2-digit",
    minute: "2-digit"
  });

  // Rotación inteligente por grupo (1 grupo cada 2 min -> todos medidos cada 6 min)
  const bloqueTurno = Math.floor(ahoraMs / 120000) % 3;
  const grupoActual = gruposOrigenes[bloqueTurno];

  const [resultados, medicionesGrupo] = await Promise.all([
    // A) Tus 3 puentes /health actuales
    Promise.all(
      origenes.map(async (item) => {
        const inicio = Date.now();
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 5000);
          const respuesta = await fetch(item.url, {
            method: "GET",
            signal: controller.signal,
            headers: { "User-Agent": "Monitor-Cloudflare-Pages", "Cache-Control": "no-cache" }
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
    ),

    // B) Medición de los 10-11 orígenes del grupo de este turno
    Promise.all(
      grupoActual.lista.map(async (host) => {
        const inicio = Date.now();
        try {
          const res = await fetch(`https://${host}/${rutaControl}`, {
            method: "GET",
            signal: AbortSignal.timeout(4500),
            headers: { "User-Agent": "Cloudflare-Health-Bridge/1.0", "Cache-Control": "no-cache" }
          });
          const html = res.ok ? await res.text() : "";
          const ms = res.ok && html.includes("Monitor") ? Date.now() - inicio : null;
          return [host, ms];
        } catch {
          return [host, null];
        }
      })
    )
  ]);

  // Guardar en KV manteniendo las últimas 24 horas (720 entradas de 2 min)
  if (kv) {
    const raw = await kv.get("historial_24h_origenes");
    const historial = raw ? JSON.parse(raw) : [];
    const mapaTiempos = Object.fromEntries(medicionesGrupo);

    historial.push({ t: ahoraTexto, d: mapaTiempos });
    if (historial.length > 720) historial.shift();

    context.waitUntil(kv.put("historial_24h_origenes", JSON.stringify(historial)));
  }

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
function generarHTML24h(gruposOrigenes, historial) {
  const cdnChart = ["https://jsdelivr.net", "npm", "chart.js"].join("/");
  const etiquetas = JSON.stringify(historial.map((h) => h.t));

  const seccionesHTML = gruposOrigenes
    .map((g, gIdx) => {
      const tarjetas = g.lista
        .map((host, idx) => {
          const canvasId = `c_${gIdx}_${idx}`;
          const serie = historial.map((h) => (host in h.d ? h.d[host] : undefined));
          const valoresValidos = serie.filter((v) => typeof v === "number");
          const ultimo = valoresValidos.length ? valoresValidos[valoresValidos.length - 1] : null;
          const media = valoresValidos.length
            ? Math.round(valoresValidos.reduce((a, b) => a + b, 0) / valoresValidos.length)
            : null;

          const estadoBadge =
            ultimo !== null
              ? `<span class="ok">${ultimo} ms <small>(media ${media} ms)</small></span>`
              : `<span class="err">Sin datos / Caído</span>`;

          // Sustituye undefined por null solo para Chart.js con spanGaps
          const serieChart = JSON.stringify(serie.map((v) => (v === undefined ? null : v)));

          return `
            <div class="card">
              <div class="top">
                <span class="host" title="${host}">${host}</span>
                ${estadoBadge}
              </div>
              <canvas id="${canvasId}" height="85"></canvas>
              <script>
                new Chart(document.getElementById('${canvasId}'), {
                  type: 'line',
                  data: {
                    labels: ${etiquetas},
                    datasets: [{
                      data: ${serieChart},
                      borderColor: '#38bdf8',
                      backgroundColor: 'rgba(56, 189, 248, 0.12)',
                      borderWidth: 1.8,
                      pointRadius: 0,
                      pointHitRadius: 6,
                      spanGaps: true,
                      fill: true,
                      tension: 0.25
                    }]
                  },
                  options: {
                    animation: false,
                    plugins: { legend: { display: false } },
                    scales: {
                      x: { ticks: { color: '#64748b', maxTicksLimit: 6, font: { size: 10 } }, grid: { display: false } },
                      y: { beginAtZero: true, ticks: { color: '#64748b', font: { size: 10 } }, grid: { color: '#1e293b' } }
                    }
                  }
                });
              </script>
            </div>`;
        })
        .join("");

      return `<h2>${g.grupo} (${g.lista.length})</h2><div class="grid">${tarjetas}</div>`;
    })
    .join("");

  return `<!DOCTYPE html>
  <html lang="es">
  <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Tiempos por Origen (24h)</title>
    <script src="${cdnChart}"></script>
    <style>
      body { font-family: system-ui, sans-serif; background: #090d16; color: #f1f5f9; margin: 0; padding: 18px; }
      h1 { font-size: 1.25rem; margin: 0 0 6px; }
      .sub { color: #94a3b8; font-size: 0.85rem; margin-bottom: 20px; }
      h2 { font-size: 1.05rem; color: #38bdf8; margin: 24px 0 12px; border-bottom: 1px solid #1e293b; padding-bottom: 6px; }
      .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(310px, 1fr)); gap: 14px; }
      .card { background: #111827; border-radius: 10px; padding: 12px; border: 1px solid #1f2937; }
      .top { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 8px; font-size: 0.85rem; }
      .host { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .ok { color: #4ade80; font-weight: 600; white-space: nowrap; }
      .ok small { color: #94a3b8; font-weight: 400; }
      .err { color: #f87171; font-weight: 600; white-space: nowrap; }
    </style>
  </head>
  <body>
    <h1>⏱️ Latencia por origen (Últimas 24 horas)</h1>
    <div class="sub">Muestreo rotativo cada 6 min por servidor · Puntos guardados: ${historial.length}/720</div>
    ${seccionesHTML}
  </body>
  </html>`;
}
