export async function onRequest(context) {
  const urlActual = new URL(context.request.url);
  const esMonitorExterno = urlActual.searchParams.get("alerta") === "1";

  // 1. PUENTES GLOBALES (Construidos sin recortes)
  const domSW = ["www", "steviewonder", "es"].join(".");
  const domSR = ["www", "simplyred", "es"].join(".");
  const domVM = ["videos", "videomusica", "es"].join(".");
  const rutaH = ["health"].join("");

  const origenes = [
    { nombre: "Stevie Wonder (Principales)", url: `https://${domSW}/${rutaH}` },
    { nombre: "Simply Red (Principales)", url: `https://${domSR}/${rutaH}` },
    { nombre: "VideoMúsica (Principales)", url: `https://${domVM}/${rutaH}` }
  ];
  const textoEsperado = "OK";

   // 1B. LISTA ÚNICA DE ORÍGENES (Sin repetir proveedores)
  const gruposOrigenes = [
    {
      grupo: "Dominios Principales (/health)",
      lista: [
        "www.steviewonder.es",
        "www.simplyred.es",
        "videos.videomusica.es"
      ]
    },
    {
      grupo: "Plataformas y Orígenes",
      lista: [
        "videosvideomusica1.firebaseapp.com",
        "simplyred.pages.dev",
        "steviewonder-j8gm.onrender.com",
        "videosvideomusica.vercel.app",
        "simplyred.netlify.app",
        "fresh-fox.cloudvent.net",
        "izugarri.github.io/steviewonder2",
        "izugarri0.gitlab.io/steviewonder",
        "always.simplyred.es",
        "50w.simplyred.es"
      ]
    }
  ];

  // 2. VARIABLES DE ENTORNO Y KV
  const TELEGRAM_BOT_TOKEN = context.env.TELEGRAM_BOT_TOKEN;
  const TELEGRAM_CHAT_ID = context.env.TELEGRAM_CHAT_ID;
  const kv = context.env.MONITOR_KV;

  // --- MODO VISUALIZACIÓN (Sin ?alerta=1) ---
  if (!esMonitorExterno) {
    let historial = [];
    if (kv) {
      try {
        const raw = await kv.get("historial_24h_origenes");
        if (raw) historial = JSON.parse(raw);
      } catch (e) {}
    }

    return new Response(generarHTML24h(gruposOrigenes, historial), {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store"
      }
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

  const bloqueTurno = Math.floor(ahoraMs / 120000) % 3;
  const grupoActual = gruposOrigenes[bloqueTurno];

  const [resultados, medicionesGrupo] = await Promise.all([
    Promise.all(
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
            status: todoCorrecto
              ? respuesta.status
              : `${respuesta.status} (${contenido.slice(0, 80)})`,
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

        Promise.all(
      gruposOrigenes[1].lista.map(async (host) => {
        const inicio = Date.now();
        try {
          const res = await fetch(`https://${host}/${rutaControl}`, {
            method: "GET",
            signal: AbortSignal.timeout(4500),
            headers: {
              "User-Agent": "Cloudflare-Health-Bridge/1.0",
              "Cache-Control": "no-cache"
            }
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
  // Guardar historial 24h en KV (1 vez cada 6 min -> 240 puntos = 24h)(if (kv && minutoActual % 6 < 2)- if (kv && minutoActual % 4 === 1) cada 4 minutos en impares)
    const minutoActual = new Date().getMinutes();
  if (kv && minutoActual % 4 === 1) {
    try {
      const raw = await kv.get("historial_24h_origenes");
      const historial = raw ? JSON.parse(raw) : [];
      
      // Evita guardar dos veces en el mismo minuto si hay múltiples peticiones
      const ultimoPunto = historial[historial.length - 1];
      if (!ultimoPunto || ultimoPunto.t !== ahoraTexto) {
        const mapaTiempos = Object.fromEntries(medicionesGrupo);

        // Añade los tiempos de los 3 Dominios Principales (/health)
        for (const r of resultados) {
          const host = new URL(r.url).hostname;
          mapaTiempos[host] = r.ok ? r.latencia : null;
        }

        historial.push({ t: ahoraTexto, d: mapaTiempos });
        if (historial.length > 360) historial.shift();

        context.waitUntil(
          kv.put("historial_24h_origenes", JSON.stringify(historial))
        );
      }
    } catch (e) {}
  }

  const fallos = resultados.filter((r) => !r.ok);
  const hayCaida = fallos.length > 0;

  // 3. NOTIFICACIONES A TELEGRAM
  const escaparHTML = (texto) =>
    String(texto ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");

  if (TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID) {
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

    const domTg = ["api", "telegram", "org"].join(".");
    const urlTg = `https://${domTg}/bot${TELEGRAM_BOT_TOKEN.trim()}/sendMessage`;

    const enviarMensajeTelegram = async (textoHTML) => {
      try {
        const res = await fetch(urlTg, {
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
        return Boolean(data?.ok);
      } catch {
        return false;
      }
    };

    if (nuevasCaidas.length > 0) {
      const listaFallos = nuevasCaidas
        .map(
          (f) =>
            `• <b>${escaparHTML(f.nombre)}</b> (${escaparHTML(f.url)})\n` +
            `   Motivo: <code>${escaparHTML(f.status)}</code> | ` +
            `Texto OK: ${f.textoEncontrado ? "Sí" : "No"}`
        )
        .join("\n\n");

      const msgCaida = `🚨 <b>NUEVA CAÍDA DETECTADA JS(webs)</b> 🚨\n\n${listaFallos}`;
      const enviadoOk = await enviarMensajeTelegram(msgCaida);

            if (enviadoOk && kv) {
        await Promise.all(
          nuevasCaidas.map((f) =>
            kv.put(`estado:${f.url}`, "caido", { expirationTtl: 3600 })
          )
        );
      }
      }

    if (recuperados.length > 0) {
      const listaRec = recuperados
        .map((rec) => `• <b>${escaparHTML(rec.nombre)}</b> (${rec.latencia} ms)`)
        .join("\n");

      const msgOk = `✅ <b>SERVICIO RECUPERADO JS(webs)</b> ✅\n\n${listaRec}`;
      const enviadoOk = await enviarMensajeTelegram(msgOk);

      if (enviadoOk && kv) {
        await Promise.all(
          recuperados.map((rec) => kv.delete(`estado:${rec.url}`))
        );
      }
    }
  }

    // 4. RESPUESTA FINAL OBLIGATORIA
  const cabeceraGlobal = hayCaida ? "ESTADO_GLOBAL: FALLO" : "ESTADO_GLOBAL: OK";
  const resumen = resultados
    .map((r) => `${r.ok ? "OK" : "FALLO"} - ${r.nombre} (${r.latencia}ms)`)
    .join(" | ");

  return new Response(`${cabeceraGlobal} | ${resumen} | Plataformas medidas`, {
    status: hayCaida ? 500 : 200,
    headers: { "Cache-Control": "no-store" }
  });

}
function generarHTML24h(gruposOrigenes, historial) {
  const hostCdn = ["cdn", "jsdelivr", "net"].join(".");
  const pathCdn = ["npm", "chart.js"].join("/");
  const cdnChart = `https://${hostCdn}/${pathCdn}`;
  const etiquetas = JSON.stringify(historial.map((h) => h.t));

  const seccionesHTML = gruposOrigenes
    .map((g, gIdx) => {
      const tarjetas = g.lista
        .map((host, idx) => {
          const canvasId = `c_${gIdx}_${idx}`;
          const serie = historial.map((h) =>
            h.d && host in h.d ? h.d[host] : undefined
          );
          const validos = serie.filter((v) => typeof v === "number");
          const ultimo = validos.length ? validos[validos.length - 1] : null;
          const media = validos.length
            ? Math.round(validos.reduce((a, b) => a + b, 0) / validos.length)
            : null;

          const estadoBadge =
            ultimo !== null
              ? `<span class="ok">${ultimo} ms <small>(media ${media} ms)</small></span>`
              : `<span class="err">Sin datos / Caído</span>`;

          const serieChart = JSON.stringify(
            serie.map((v) => (v === undefined ? null : v))
          );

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
                      spanGaps: false,
                      fill: true,
                      tension: 0.25
                    }]
                  },
                  options: {
                    animation: false,
                    plugins: { legend: { display: false } },
                    scales: {
                      x: {
                        ticks: { color: '#64748b', maxTicksLimit: 6, font: { size: 10 } },
                        grid: { display: false }
                      },
                      y: {
                        beginAtZero: true,
                        suggestedMax: 1000,
                        ticks: { color: '#64748b', font: { size: 10 } },
                        grid: { color: '#1e293b' }
                      }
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
      body {
        font-family: system-ui, sans-serif;
        background: #090d16;
        color: #f1f5f9;
        margin: 0;
        padding: 18px;
      }
      h1 { font-size: 1.25rem; margin: 0 0 6px; }
      .sub { color: #94a3b8; font-size: 0.85rem; margin-bottom: 20px; }
      h2 {
        font-size: 1.05rem;
        color: #38bdf8;
        margin: 24px 0 12px;
        border-bottom: 1px solid #1e293b;
        padding-bottom: 6px;
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(380px, 1fr));
        gap: 14px;
      }
      .card {
        background: #111827;
        border-radius: 10px;
        padding: 12px;
        border: 1px solid #1f2937;
      }
      .top {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
        margin-bottom: 8px;
        font-size: 0.85rem;
      }
      .host {
        font-weight: 600;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .ok { color: #4ade80; font-weight: 600; white-space: nowrap; }
      .ok small { color: #94a3b8; font-weight: 400; }
      .err { color: #f87171; font-weight: 600; white-space: nowrap; }
    </style>
  </head>
  <body>
    <h1>⏱️ Latencia por origen (Últimas 24 horas)</h1>
    <div class="sub">
      Muestreo cada 4 min por servidor · Puntos guardados: ${historial.length}360
    </div>
    ${seccionesHTML}
  </body>
  </html>`;
}
