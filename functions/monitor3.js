export async function onRequest(context) {
    const urlActual = new URL(context.request.url);
  const esMonitorExterno = urlActual.searchParams.get("alerta") === "1";
  const esModoTest = urlActual.searchParams.get("alarma2") === "1";
  
    // 1. CONFIGURACIÓN DE ORÍGENES
  const origenes = [
    { nombre: "Firebase", url: "https://www.5oils.com/robots.txt?alerta=1" },
    { nombre: "Vercel",    url: "https://www.barryridlingpainting.com/robots.txt?alerta=1" },
    { nombre: "Render",   url: "https://abvstudios.com/robots.txt?alerta=1" }, 
    { nombre: "Github",   url: "https://onmedic.com/robots.txt?alerta=1" },
    { nombre: "Netlify",   url: "https://site-builder.netlify.app/robots.txt?alerta=1" }, 
    { nombre: "Always",   url: "https://bigornprod.com/robots.txt?alerta=1" } 
  ];
  const textoEsperado = "User-";

  // 2. VARIABLES DE ENTORNO Y KV
  const TELEGRAM_BOT_TOKEN2 = context.env.TELEGRAM_BOT_TOKEN2;
  const TELEGRAM_CHAT_ID2 = context.env.TELEGRAM_CHAT_ID2;
  const kv = context.env.MONITOR_KV;
  const claveHistorial = "historial_24h_externos";

  // --- MODO VISUALIZACIÓN (Solo si no lleva ni ?alerta=1 ni ?alarma2=1) ---
  if (!esMonitorExterno && !esModoTest) {
    // ... aquí sigue tu código que lee KV y devuelve generarHTML24h ...
    let historial = [];
    if (kv) {
      try {
        const raw = await kv.get(claveHistorial);
        if (raw) historial = JSON.parse(raw);
      } catch (e) {}
    }

    return new Response(generarHTMLExternos(origenes, historial), {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store"
      }
    });
  }

  // --- MODO MONITORIZACIÓN (?alerta=1) ---
  const resultados = await Promise.all(
    origenes.map(async (item) => {
      const inicio = Date.now();
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 7000);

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
          status: error.name === "AbortError" ? "Timeout (>4s)" : "Error de red",
          textoEncontrado: false,
          latencia: Date.now() - inicio
        };
      }
    })
  );

  // Guardar punto en historial_24h_externos (1 vez cada 6 min -> 240 puntos = 24h)
  const minutoActual = new Date().getMinutes();
  if (kv && minutoActual % 6 < 2) {
    try {
      const ahoraTexto = new Date().toLocaleTimeString("es-ES", {
        timeZone: "Europe/Madrid",
        hour: "2-digit",
        minute: "2-digit"
      });
      const raw = await kv.get(claveHistorial);
      const historial = raw ? JSON.parse(raw) : [];
      const mapaTiempos = {};

      for (const r of resultados) {
        mapaTiempos[r.nombre] = r.ok ? r.latencia : null;
      }

      historial.push({ t: ahoraTexto, d: mapaTiempos });
      if (historial.length > 240) historial.shift();

      context.waitUntil(kv.put(claveHistorial, JSON.stringify(historial)));
    } catch (e) {}
  }

  const fallos = resultados.filter((r) => !r.ok);
  const hayCaida = fallos.length > 0;

  // 3. NOTIFICACIONES A TELEGRAM (Con enfriamiento de 30 min para evitar ping-pong)
  if (TELEGRAM_BOT_TOKEN2 && TELEGRAM_CHAT_ID2 && esMonitorExterno) {
    const nuevasCaidas = [];
    const recuperados = [];
    const COOLDOWN_MS = 30 * 60 * 1000; // 30 minutos mínimo entre avisos del mismo sitio
    const ahora = Date.now();

    for (const r of resultados) {
      const claveKV = `estado:${r.url}`;
      let rawEstado = null;
      try {
        if (kv) rawEstado = await kv.get(claveKV);
      } catch (e) {}

      const [estadoPrevio, tsStr] = rawEstado ? rawEstado.split(":") : ["ok", "0"];
      const ultimoAviso = parseInt(tsStr || "0", 10);
      const enEnfriamiento = (ahora - ultimoAviso) < COOLDOWN_MS;

      if (!r.ok && estadoPrevio !== "caido" && !enEnfriamiento) {
        nuevasCaidas.push(r);
        try {
          if (kv) await kv.put(claveKV, `caido:${ahora}`);
        } catch (e) {}
      } else if (r.ok && estadoPrevio === "caido" && !enEnfriamiento) {
        recuperados.push(r);
        try {
          if (kv) await kv.put(claveKV, `ok:${ahora}`, { expirationTtl: 3600 });
        } catch (e) {}
      }
    }


    const domTg = ["api", "telegram", "org"].join(".");
    const urlTg = `https://${domTg}/bot${TELEGRAM_BOT_TOKEN2.trim()}/sendMessage`;

    if (nuevasCaidas.length > 0) {
      const listaFallos = nuevasCaidas
        .map(
          (f) =>
            `• <b>${f.nombre}</b> (${f.url})\n   Motivo: <code>${f.status}</code> | ` +
            `Texto OK: ${f.textoEncontrado ? "Sí" : "No"}`
        )
        .join("\n\n");

      const msgCaida = `🚨 <b>EXTERNOS CAÍDA DETECTADA </b> 🚨\n\n${listaFallos}`;

      await fetch(urlTg, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: TELEGRAM_CHAT_ID2.toString().trim(),
          text: msgCaida,
          parse_mode: "HTML",
          disable_web_page_preview: true
        })
      }).catch(() => {});
    }

    if (recuperados.length > 0) {
      const listaRec = recuperados
        .map((rec) => `• <b>${rec.nombre}</b> (${rec.latencia} ms)`)
        .join("\n");

      const msgOk = `✅ <b>EXTERNOS SERVICIO RECUPERADO</b> ✅\n\n${listaRec}`;

      await fetch(urlTg, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: TELEGRAM_CHAT_ID2.toString().trim(),
          text: msgOk,
          parse_mode: "HTML",
          disable_web_page_preview: true
        })
      }).catch(() => {});
    }
  }

  // 4. RESPUESTA FINAL PARA EL MONITOR EXTERNO
  const cabecera = hayCaida ? "ESTADO_GLOBAL: FALLO" : "ESTADO_GLOBAL: OK";
  const resumen = resultados
    .map((r) => `${r.ok ? "OK" : "FALLO"} - ${r.nombre} (${r.latencia}ms)`)
    .join(" | ");

  return new Response(`${cabecera} | ${resumen}`, {
    status: hayCaida ? 500 : 200,
    headers: { "Cache-Control": "no-store" }
  });
}
function generarHTMLExternos(origenes, historial) {
  const hostCdn = ["cdn", "jsdelivr", "net"].join(".");
  const pathCdn = ["npm", "chart.js"].join("/");
  const cdnChart = `https://${hostCdn}/${pathCdn}`;
  const etiquetas = JSON.stringify(historial.map((h) => h.t));

  const tarjetas = origenes
    .map((item, idx) => {
      const canvasId = `ext_${idx}`;
      const dominioLimpio = new URL(item.url).hostname;
      const serie = historial.map((h) =>
        h.d && item.nombre in h.d ? h.d[item.nombre] : undefined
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
            <span class="host">${item.nombre} <small class="dom">(${dominioLimpio})</small></span>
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

  return `<!DOCTYPE html>
  <html lang="es">
  <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Proveedores Externos (24h)</title>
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
      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(400px, 1fr));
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
      .host { font-weight: 600; }
      .dom { color: #94a3b8; font-weight: 400; font-size: 0.78rem; }
      .ok { color: #4ade80; font-weight: 600; white-space: nowrap; }
      .ok small { color: #94a3b8; font-weight: 400; }
      .err { color: #f87171; font-weight: 600; white-space: nowrap; }
    </style>
  </head>
  <body>
    <h1>🌐 Latencia de Proveedores Externos (Últimas 24 horas)</h1>
    <div class="sub">
      Muestreo cada 6 min · Puntos guardados: ${historial.length}/240
    </div>
    <div class="grid">${tarjetas}</div>
  </body>
  </html>`;
}
